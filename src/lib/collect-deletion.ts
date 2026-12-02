import type { GalleryCollectRecord, GalleryCollectStore } from "./gallery-collection.ts";
import type { WorkItem, WorkItemStore } from "./work-items.ts";
import { collectDeletionIntentId, deletedWork, notifyGalleryChange, type CollectDeletionJournal } from "./gallery-deletion-state.ts";

export type CollectDeletionResult = { retainedLegacyCopies: number };

export class CollectDeletionPendingError extends Error {
  constructor(message = "删除尚未完成，已标记的记录已隐藏；请点击重试继续清理") {
    super(message);
    this.name = "CollectDeletionPendingError";
  }
}

async function sameImage(a: Blob, b: Blob): Promise<boolean> {
  if (a.size !== b.size || a.type !== b.type) return false;
  // 分段精确比较，避免为了认领历史副本额外分配两张完整图片的内存。
  const chunkSize = 64 * 1024;
  for (let offset = 0; offset < a.size; offset += chunkSize) {
    const [left, right] = await Promise.all([
      a.slice(offset, offset + chunkSize).arrayBuffer(),
      b.slice(offset, offset + chunkSize).arrayBuffer(),
    ]);
    const bytes = new Uint8Array(left);
    const other = new Uint8Array(right);
    if (!bytes.every((value, index) => value === other[index])) return false;
  }
  return true;
}

/** 旧版本未写 collectId 的 AI 副本，只在图片及元数据双向唯一时认领。 */
async function legacyCopies(record: GalleryCollectRecord, collects: GalleryCollectRecord[], works: WorkItem[]) {
  const candidates: WorkItem[] = [];
  for (const item of works) {
    if (item.type === "ai-result" && !item.source.collectId
      && item.source.engine === record.source.engine && item.source.prompt === record.source.prompt
      && await sameImage(record.blob, item.previewBlob)) candidates.push(item);
  }
  if (candidates.length !== 1) return { ids: [] as string[], retained: candidates.length };
  let matchingCollects = 0;
  for (const candidate of collects) {
    if (candidate.source.engine === record.source.engine && candidate.source.prompt === record.source.prompt
      && await sameImage(record.blob, candidate.blob)) matchingCollects += 1;
  }
  return matchingCollects === 1
    ? { ids: [candidates[0].id], retained: 0 }
    : { ids: [] as string[], retained: 1 };
}

/** 先持久标记，再跨库幂等清理；任何中断均可从相同标记继续。 */
export async function deleteCollectedCopies(
  id: string,
  collects: GalleryCollectStore,
  works: WorkItemStore,
  journal: CollectDeletionJournal,
  intentId: string
): Promise<CollectDeletionResult> {
  notifyGalleryChange();
  try {
    const [record, allCollects, allWorks, receipts] = await Promise.all([
      collects.get(id), collects.getAll(), works.getAll(), journal.getAll(),
    ]);
    const ownReceipt = receipts.find((receipt) => receipt.id === id);
    if (!ownReceipt || collectDeletionIntentId(ownReceipt) !== intentId || ownReceipt.undoUntil !== undefined) {
      return { retainedLegacyCopies: 0 };
    }
    const linked = allWorks.filter((item) => deletedWork(item, [ownReceipt])).map((item) => item.id);
    const legacy = record ? await legacyCopies(record, allCollects, allWorks) : { ids: [], retained: 0 };
    if (!await journal.addWorkIds(id, intentId, [...linked, ...legacy.ids], legacy.retained)) {
      return { retainedLegacyCopies: 0 };
    }
    const saved = (await journal.getAll()).find((receipt) => receipt.id === id);
    if (!saved || collectDeletionIntentId(saved) !== intentId || saved.undoUntil !== undefined) {
      return { retainedLegacyCopies: 0 };
    }
    // 缺失的旧收录也应继续清理已记下编号的副本。
    for (const workId of saved.workIds) {
      const item = await works.get(workId);
      if (item?.type === "ai-result") {
        await works.delete(workId);
        if (await works.get(workId)) throw new Error("作品删除验证失败");
      }
    }
    await collects.delete(id);
    if (await collects.get(id)) throw new Error("收录删除验证失败");
    // 已在执行中的迁移也会做写后复查；保留精简凭据以屏蔽陈旧快照。
    const remaining = await works.getAll();
    for (const item of remaining.filter((value) => deletedWork(value, [saved]))) {
      await works.delete(item.id);
      if (await works.get(item.id)) throw new Error("作品删除验证失败");
    }
    if (!await journal.complete(id, intentId)) throw new Error("删除轮次已变化，请重试");
    notifyGalleryChange();
    return { retainedLegacyCopies: saved.retainedLegacyCopies ?? legacy.retained };
  } catch {
    notifyGalleryChange();
    throw new CollectDeletionPendingError();
  }
}
