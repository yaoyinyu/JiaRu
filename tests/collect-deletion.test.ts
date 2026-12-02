import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  beginCollectDeletion, cancelCollectDeletion, clearCollects, deleteCollect, deleteCollects,
  getCollectStore, listCollects, resumeCollectDeletions, setCollectStoreForTests,
  type GalleryCollectRecord,
} from "../src/lib/gallery-collection.ts";
import { CollectDeletionPendingError } from "../src/lib/collect-deletion.ts";
import { deletedWork, notifyGalleryChange, setCollectDeletionJournalForTests, subscribeGalleryChanges } from "../src/lib/gallery-deletion-state.ts";
import { loadCollectReference } from "../src/lib/gallery-bridge.ts";
import { loadWorkItemReference } from "../src/lib/work-bridge.ts";
import {
  createWorkItem, getWorkItem, listWorkItems, migrateCollectsToWorkItems, saveWorkItem,
  setWorkItemStoreForTests, type WorkItem,
} from "../src/lib/work-items.ts";
import { memoryCollects, memoryJournal, memoryWorks } from "./helpers/collect-stores.ts";

afterEach(() => {
  setCollectStoreForTests(null);
  setWorkItemStoreForTests(null);
  setCollectDeletionJournalForTests(null);
});

function setup() {
  const collects = memoryCollects();
  const works = memoryWorks();
  const journal = memoryJournal();
  const options = { works: works.store, journal: journal.journal };
  const record: GalleryCollectRecord = {
    id: "collect-1", createdAt: 100, blob: new Blob(["actual-image"], { type: "image/png" }),
    source: { engine: "agnes", prompt: "淡粉色" },
  };
  collects.items.set(record.id, record);
  const linked = createWorkItem({
    id: "linked-work", type: "ai-result", title: "关联 AI", previewBlob: record.blob,
    source: { ...record.source, collectId: record.id },
  });
  works.items.set(linked.id, linked);
  return { collects, works, journal, options, record, linked };
}

function cloneWork(base: WorkItem, id: string, input: Partial<WorkItem> = {}): WorkItem {
  return { ...base, id, source: { ...base.source }, metadata: { ...base.metadata }, ...input };
}

test("双库删除关联 AI 与迁移副本，保留独立编辑作品、AR配置和其他AI结果", async () => {
  const s = setup();
  const migrated = cloneWork(s.linked, s.record.id, { source: {}, metadata: { migratedFrom: "jiaru-gallery/collects" } });
  const editor = cloneWork(s.linked, "editor", { type: "editor-result" });
  const ar = cloneWork(s.linked, "ar", { type: "ar-config" });
  const other = cloneWork(s.linked, "other", { source: { collectId: "different" } });
  for (const item of [migrated, editor, ar, other]) s.works.items.set(item.id, item);
  assert.deepEqual(await deleteCollect(s.record.id, s.collects.store, s.options), { retainedLegacyCopies: 0 });
  assert.equal(s.collects.items.size, 0);
  assert.deepEqual([...s.works.items.keys()].sort(), ["ar", "editor", "other"]);
  assert.equal(s.journal.items.get(s.record.id)?.complete, true);
  assert.equal(deletedWork(editor, await s.journal.journal.getAll()), false);
});

test("历史无关联副本经图片类型、字节和元数据双向唯一匹配后清理", async () => {
  const s = setup();
  s.works.items.clear();
  const legacy = cloneWork(s.linked, "legacy", { source: { ...s.record.source } });
  const differentBytes = cloneWork(legacy, "different-bytes", { previewBlob: new Blob(["other-image!"], { type: "image/png" }) });
  const differentPrompt = cloneWork(legacy, "different-prompt", { source: { ...s.record.source, prompt: "其他" } });
  const differentType = cloneWork(legacy, "different-type", { previewBlob: new Blob(["actual-image"], { type: "image/jpeg" }) });
  for (const item of [legacy, differentBytes, differentPrompt, differentType]) s.works.items.set(item.id, item);
  const result = await deleteCollect(s.record.id, s.collects.store, s.options);
  assert.equal(result.retainedLegacyCopies, 0);
  assert.equal(s.works.items.has(legacy.id), false);
  assert.equal(s.works.items.size, 3);
  assert.ok(s.journal.items.get(s.record.id)?.workIds.includes(legacy.id));
});

test("多个历史候选或多个同图收录保留歧义副本，并跨失败重试保存提示", async () => {
  const s = setup();
  s.works.items.clear();
  const legacy = cloneWork(s.linked, "legacy", { source: { ...s.record.source } });
  s.works.items.set(legacy.id, legacy);
  s.collects.items.set("same-image", { ...s.record, id: "same-image" });
  const originalComplete = s.journal.journal.complete;
  s.journal.journal.complete = async () => { throw new Error("complete failed"); };
  await assert.rejects(deleteCollect(s.record.id, s.collects.store, s.options), CollectDeletionPendingError);
  assert.equal(s.collects.items.has(s.record.id), false);
  assert.equal(s.works.items.has(legacy.id), true);
  s.journal.journal.complete = originalComplete;
  assert.deepEqual(await resumeCollectDeletions(s.collects.store, s.options), { pending: 0, retainedLegacyCopies: 1 });
  assert.equal(s.works.items.has(legacy.id), true);
  const another = setup();
  another.works.items.clear();
  for (const id of ["legacy-1", "legacy-2"]) another.works.items.set(id, cloneWork(another.linked, id, { source: { ...another.record.source } }));
  assert.equal((await deleteCollect(another.record.id, another.collects.store, another.options)).retainedLegacyCopies, 2);
  assert.equal(another.works.items.size, 2);
});

test("删除账本写入失败时，两库图片保持原样", async () => {
  const s = setup();
  s.journal.journal.mark = async () => { throw new Error("journal unavailable"); };
  await assert.rejects(deleteCollect(s.record.id, s.collects.store, s.options), /journal unavailable/);
  assert.equal(s.collects.items.size, 1);
  assert.equal(s.works.items.size, 1);
});

for (const fault of ["work-delete", "collect-delete", "work-readback", "collect-readback"] as const) {
  test(`${fault} 失败后保持隐藏，旧链接和作品链接均失效，重开恢复完成`, async () => {
    const s = setup();
    setCollectStoreForTests(s.collects.store);
    setWorkItemStoreForTests(s.works.store);
    setCollectDeletionJournalForTests(s.journal.journal);
    const originalWorkDelete = s.works.store.delete;
    const originalCollectDelete = s.collects.store.delete;
    if (fault === "work-delete") s.works.store.delete = async () => { throw new Error("disk failure"); };
    if (fault === "collect-delete") s.collects.store.delete = async () => { throw new Error("disk failure"); };
    if (fault === "work-readback") s.works.store.delete = async () => {};
    if (fault === "collect-readback") s.collects.store.delete = async () => {};
    await assert.rejects(deleteCollect(s.record.id), CollectDeletionPendingError);
    assert.deepEqual(await listCollects(), []);
    assert.deepEqual(await listWorkItems(), []);
    assert.equal(await getCollectStore().get(s.record.id), null);
    assert.equal(await loadCollectReference(s.record.id), null);
    assert.equal(await loadWorkItemReference(s.linked.id), null);
    assert.equal(s.journal.items.get(s.record.id)?.complete, false);
    s.works.store.delete = originalWorkDelete;
    s.collects.store.delete = originalCollectDelete;
    assert.deepEqual(await resumeCollectDeletions(s.collects.store, s.options), { pending: 0, retainedLegacyCopies: 0 });
    assert.equal(s.collects.items.size, 0);
    assert.equal(s.works.items.size, 0);
    assert.equal(s.journal.items.get(s.record.id)?.complete, true);
  });
}

test("删除返回后重放旧快照迁移及重复删除，均保持已删除状态", async () => {
  const s = setup();
  const stale = [...s.collects.items.values()];
  await deleteCollect(s.record.id, s.collects.store, s.options);
  assert.equal(await migrateCollectsToWorkItems(stale, s.works.store, s.journal.journal), 0);
  await deleteCollect(s.record.id, s.collects.store, s.options);
  assert.equal(s.collects.items.size, 0);
  assert.equal(s.works.items.size, 0);
});

test("迁移 put 与删除交错时执行写后清理，失败状态可续做", async () => {
  const s = setup();
  s.works.items.clear();
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const ready = new Promise<void>((resolve) => { started = resolve; });
  const originalPut = s.works.store.put;
  s.works.store.put = async (item) => { started(); await gate; await originalPut(item); };
  const migration = migrateCollectsToWorkItems([s.record], s.works.store, s.journal.journal);
  await ready;
  await deleteCollect(s.record.id, s.collects.store, s.options);
  release();
  assert.equal(await migration, 0);
  assert.equal(s.works.items.size, 0);
  await resumeCollectDeletions(s.collects.store, s.options);
  assert.equal(s.journal.items.get(s.record.id)?.complete, true);
});

test("AI写后清理失败持久标记待处理，下一次打开图库继续删除", async () => {
  const s = setup();
  s.works.items.clear();
  const originalPut = s.works.store.put;
  s.works.store.put = async (item) => {
    const intentId = await s.journal.journal.mark(s.record.id);
    await s.journal.journal.complete(s.record.id, intentId);
    await originalPut(item);
  };
  const originalDelete = s.works.store.delete;
  s.works.store.delete = async () => { throw new Error("write cleanup failed"); };
  await assert.rejects(saveWorkItem(s.linked, s.works.store, s.journal.journal), /write cleanup failed/);
  assert.equal(s.journal.items.get(s.record.id)?.complete, false);
  assert.equal(await getWorkItem(s.linked.id, s.works.store, s.journal.journal), null);
  s.works.store.delete = originalDelete;
  await resumeCollectDeletions(s.collects.store, s.options);
  assert.equal(s.works.items.size, 0);
});

test("已完成凭据也清理迟到写入，避免写后读取故障遗留图片", async () => {
  const s = setup();
  await deleteCollect(s.record.id, s.collects.store, s.options);
  s.works.items.set(s.linked.id, s.linked);
  assert.equal(await getWorkItem(s.linked.id, s.works.store, s.journal.journal), null);
  await resumeCollectDeletions(s.collects.store, s.options);
  assert.equal(s.works.items.size, 0);
});

test("固定清空快照：清理期间新增的收录与作品保留", async () => {
  const s = setup();
  const originalMark = s.journal.journal.mark;
  s.journal.journal.mark = async (id) => {
    const intentId = await originalMark(id);
    s.collects.items.set("new-collect", { ...s.record, id: "new-collect" });
    s.works.items.set("new-work", cloneWork(s.linked, "new-work", { source: { collectId: "new-collect" } }));
    return intentId;
  };
  await clearCollects(s.collects.store, s.options);
  assert.deepEqual([...s.collects.items.keys()], ["new-collect"]);
  assert.deepEqual([...s.works.items.keys()], ["new-work"]);
});

test("批量删除部分失败仍清理其他条目，再次执行保持幂等", async () => {
  const s = setup();
  const second = { ...s.record, id: "collect-2" };
  s.collects.items.set(second.id, second);
  const originalDelete = s.works.store.delete;
  s.works.store.delete = async (id) => { if (id === s.linked.id) throw new Error("failed"); await originalDelete(id); };
  await assert.rejects(deleteCollects([s.record.id, second.id], s.collects.store, s.options), CollectDeletionPendingError);
  assert.equal(s.collects.items.has(second.id), false);
  assert.equal(s.collects.items.has(s.record.id), true);
  assert.deepEqual(await listCollects(s.collects.store, s.journal.journal), []);
  s.works.store.delete = originalDelete;
  await deleteCollects([s.record.id, second.id], s.collects.store, s.options);
  assert.equal(s.collects.items.size, 0);
});

test("持久撤销期内只隐藏，撤销后恢复两库；过期意图由重开清理", async () => {
  const s = setup();
  const deadline = Date.now() + 60_000;
  const intentId = await beginCollectDeletion(s.record.id, deadline, s.journal.journal);
  assert.deepEqual(await listCollects(s.collects.store, s.journal.journal), []);
  assert.equal(s.collects.items.size, 1);
  assert.equal(s.works.items.size, 1);
  const scheduled = await resumeCollectDeletions(s.collects.store, s.options);
  assert.equal(scheduled.nextAttemptAt, deadline);
  assert.equal(s.collects.items.size, 1);
  assert.equal(await cancelCollectDeletion(s.record.id, intentId, Date.now(), s.journal.journal), true);
  assert.equal((await listCollects(s.collects.store, s.journal.journal)).length, 1);
  assert.ok(await getWorkItem(s.linked.id, s.works.store, s.journal.journal));
  const expiredIntentId = await beginCollectDeletion(s.record.id, Date.now() - 1, s.journal.journal);
  assert.equal(await cancelCollectDeletion(s.record.id, expiredIntentId, Date.now(), s.journal.journal), false);
  await resumeCollectDeletions(s.collects.store, s.options);
  assert.equal(s.collects.items.size, 0);
  assert.equal(s.works.items.size, 0);
});

test("已开始删除的意图无法撤销，独立作品在账本故障时照常保存加载", async () => {
  const s = setup();
  const intentId = await beginCollectDeletion(s.record.id, Date.now() + 60_000, s.journal.journal);
  await s.journal.journal.mark(s.record.id);
  assert.equal(await cancelCollectDeletion(s.record.id, intentId, Date.now(), s.journal.journal), false);
  s.journal.journal.getAll = async () => { throw new Error("journal unavailable"); };
  for (const type of ["editor-result", "ar-config"] as const) {
    const item = cloneWork(s.linked, type, { type });
    await saveWorkItem(item, s.works.store, s.journal.journal);
    assert.ok(await getWorkItem(item.id, s.works.store, s.journal.journal));
  }
  s.works.items.delete(s.linked.id);
  assert.equal((await listWorkItems(s.works.store, s.journal.journal)).length, 2);
});

test("恢复器的陈旧撤销期快照不会在成功撤销后重新发起删除", async () => {
  const s = setup();
  const deadline = Date.now() - 1;
  const intentId = await beginCollectDeletion(s.record.id, deadline, s.journal.journal);
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const ready = new Promise<void>((resolve) => { started = resolve; });
  const originalGetAll = s.works.store.getAll;
  s.works.store.getAll = async () => { started(); await gate; return originalGetAll(); };
  const recovery = resumeCollectDeletions(s.collects.store, s.options);
  await ready;
  assert.equal(await cancelCollectDeletion(s.record.id, intentId, deadline - 1, s.journal.journal), true);
  release();
  await recovery;
  assert.equal(s.collects.items.size, 1);
  assert.equal(s.works.items.size, 1);
  assert.equal(s.journal.items.size, 0);
  await deleteCollect(s.record.id, s.collects.store, { ...s.options, requireIntent: true, intentId });
  assert.equal(s.collects.items.size, 1);
});

test("迁移写后遇到未来撤销期限时保留两库，用户撤销后作品仍可加载", async () => {
  const s = setup();
  s.works.items.clear();
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const ready = new Promise<void>((resolve) => { started = resolve; });
  const originalPut = s.works.store.put;
  s.works.store.put = async (item) => { started(); await gate; await originalPut(item); };
  const migration = migrateCollectsToWorkItems([s.record], s.works.store, s.journal.journal);
  await ready;
  const deadline = Date.now() + 60_000;
  const intentId = await beginCollectDeletion(s.record.id, deadline, s.journal.journal);
  release();
  assert.equal(await migration, 0);
  assert.equal(s.journal.items.get(s.record.id)?.undoUntil, deadline);
  assert.equal(s.works.items.has(s.record.id), true);
  assert.equal(await getWorkItem(s.record.id, s.works.store, s.journal.journal), null);
  await deleteCollect(s.record.id, s.collects.store, { ...s.options, requireIntent: true, intentId });
  assert.equal(s.collects.items.size, 1);
  assert.equal(s.works.items.size, 1);
  assert.equal(await cancelCollectDeletion(s.record.id, intentId, Date.now(), s.journal.journal), true);
  assert.ok(await getWorkItem(s.record.id, s.works.store, s.journal.journal));
  assert.equal((await listCollects(s.collects.store, s.journal.journal)).length, 1);
});

test("旧撤销条与清理回执只作用于原轮次，同ID再次删除保留新期限", async () => {
  const s = setup();
  const now = Date.now();
  const oldIntentId = await beginCollectDeletion(s.record.id, now + 30_000, s.journal.journal);
  assert.equal(await cancelCollectDeletion(s.record.id, oldIntentId, now, s.journal.journal), true);
  const deadline = now + 60_000;
  const newIntentId = await beginCollectDeletion(s.record.id, deadline, s.journal.journal);
  assert.notEqual(newIntentId, oldIntentId);
  assert.equal(await cancelCollectDeletion(s.record.id, oldIntentId, now + 1, s.journal.journal), false);
  assert.equal(await s.journal.journal.claim(s.record.id, oldIntentId, deadline + 1), false);
  assert.equal(await s.journal.journal.addWorkIds(s.record.id, oldIntentId, ["stale-work"]), false);
  assert.equal(await s.journal.journal.complete(s.record.id, oldIntentId), false);
  await deleteCollect(s.record.id, s.collects.store, { ...s.options, requireIntent: true, intentId: oldIntentId });
  assert.equal(s.journal.items.get(s.record.id)?.intentId, newIntentId);
  assert.equal(s.journal.items.get(s.record.id)?.undoUntil, deadline);
  assert.equal(s.collects.items.size, 1);
  assert.equal(s.works.items.size, 1);
  assert.equal(await cancelCollectDeletion(s.record.id, newIntentId, now + 2, s.journal.journal), true);
});

test("旧恢复快照及自动重试保留新轮次撤销窗口，且不重建失败标记", async () => {
  const s = setup();
  const expired = Date.now() - 1;
  const oldIntentId = await beginCollectDeletion(s.record.id, expired, s.journal.journal);
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const ready = new Promise<void>((resolve) => { started = resolve; });
  const originalGetAll = s.works.store.getAll;
  s.works.store.getAll = async () => { started(); await gate; return originalGetAll(); };
  const recovery = resumeCollectDeletions(s.collects.store, s.options);
  await ready;
  assert.equal(await cancelCollectDeletion(s.record.id, oldIntentId, expired - 1, s.journal.journal), true);
  const deadline = Date.now() + 60_000;
  const newIntentId = await beginCollectDeletion(s.record.id, deadline, s.journal.journal);
  s.journal.journal.mark = async () => { throw new Error("恢复路径意外重建了删除轮次"); };
  release();
  await recovery;
  await resumeCollectDeletions(s.collects.store, s.options);
  assert.equal(s.journal.items.get(s.record.id)?.intentId, newIntentId);
  assert.equal(s.journal.items.get(s.record.id)?.undoUntil, deadline);
  assert.equal(s.collects.items.size, 1);
  assert.equal(s.works.items.size, 1);
  assert.equal(await cancelCollectDeletion(s.record.id, newIntentId, Date.now(), s.journal.journal), true);
  assert.deepEqual(await resumeCollectDeletions(s.collects.store, s.options), { pending: 0, retainedLegacyCopies: 0 });
  assert.equal(s.journal.items.size, 0);
});

test("跨标签通知被浏览器禁用时，当前页存储流程与事件通知照常工作", () => {
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const channelDescriptor = Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel");
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
  Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: class { constructor() { throw new Error("blocked"); } } });
  try {
    let changes = 0;
    const unsubscribe = subscribeGalleryChanges(() => { changes += 1; });
    assert.doesNotThrow(() => notifyGalleryChange());
    assert.equal(changes, 1);
    unsubscribe();
    notifyGalleryChange();
    assert.equal(changes, 1);
  } finally {
    if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
    else Reflect.deleteProperty(globalThis, "window");
    if (channelDescriptor) Object.defineProperty(globalThis, "BroadcastChannel", channelDescriptor);
    else Reflect.deleteProperty(globalThis, "BroadcastChannel");
  }
});
