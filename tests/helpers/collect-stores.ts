import type { GalleryCollectRecord, GalleryCollectStore } from "../../src/lib/gallery-collection.ts";
import { collectDeletionIntentId, type CollectDeletionJournal, type CollectDeletionReceipt } from "../../src/lib/gallery-deletion-state.ts";
import type { WorkItem, WorkItemStore } from "../../src/lib/work-items.ts";

export function memoryCollects() {
  const items = new Map<string, GalleryCollectRecord>();
  const store: GalleryCollectStore = {
    put: async (record) => { items.set(record.id, record); },
    get: async (id) => items.get(id) ?? null,
    getAll: async () => [...items.values()],
    delete: async (id) => { items.delete(id); },
    clear: async () => { items.clear(); },
  };
  return { items, store };
}

export function memoryWorks() {
  const items = new Map<string, WorkItem>();
  const store: WorkItemStore = {
    put: async (item) => { items.set(item.id, item); },
    get: async (id) => items.get(id) ?? null,
    getAll: async () => [...items.values()],
    delete: async (id) => { items.delete(id); },
  };
  return { items, store };
}

export function memoryJournal() {
  const items = new Map<string, CollectDeletionReceipt>();
  let generation = 0;
  const initial = (id: string): CollectDeletionReceipt => ({ id, intentId: `intent-${++generation}`, workIds: [], startedAt: Date.now(), complete: false });
  const journal: CollectDeletionJournal = {
    getAll: async () => [...items.values()].map((receipt) => ({ ...receipt, workIds: [...receipt.workIds] })),
    mark: async (id) => {
      const next = { ...items.get(id), ...initial(id), workIds: items.get(id)?.workIds ?? [], undoUntil: undefined };
      items.set(id, next);
      return next.intentId!;
    },
    schedule: async (id, undoUntil) => {
      if (items.has(id)) return null;
      const next = { ...initial(id), undoUntil };
      items.set(id, next);
      return next.intentId!;
    },
    cancel: async (id, intentId, requestedAt) => {
      const receipt = items.get(id);
      if (!receipt?.undoUntil || collectDeletionIntentId(receipt) !== intentId || requestedAt >= receipt.undoUntil) return false;
      items.delete(id);
      return true;
    },
    claim: async (id, intentId, requestedAt) => {
      const receipt = items.get(id);
      if (!receipt || collectDeletionIntentId(receipt) !== intentId || (receipt.undoUntil ?? 0) > requestedAt) return false;
      items.set(id, { ...receipt, complete: false, undoUntil: undefined });
      return true;
    },
    addWorkIds: async (id, intentId, ids, retainedLegacyCopies = 0) => {
      const receipt = items.get(id);
      if (!receipt || collectDeletionIntentId(receipt) !== intentId || receipt.undoUntil !== undefined) return false;
      items.set(id, {
        ...receipt, workIds: [...new Set([...receipt.workIds, ...ids])],
        retainedLegacyCopies: Math.max(receipt.retainedLegacyCopies ?? 0, retainedLegacyCopies),
      });
      return true;
    },
    complete: async (id, intentId) => {
      const receipt = items.get(id);
      if (!receipt || collectDeletionIntentId(receipt) !== intentId || receipt.undoUntil !== undefined) return false;
      items.set(id, { ...receipt, complete: true });
      return true;
    },
  };
  return { items, journal };
}
