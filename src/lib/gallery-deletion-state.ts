/** 删除凭据只保存随机编号，防止跨库失败或陈旧迁移让已删除图片重新出现。 */
export type CollectDeletionReceipt = {
  id: string;
  workIds: string[];
  startedAt: number;
  complete: boolean;
  intentId?: string;
  undoUntil?: number;
  retainedLegacyCopies?: number;
};

export interface CollectDeletionJournal {
  getAll(): Promise<CollectDeletionReceipt[]>;
  mark(id: string): Promise<string>;
  schedule(id: string, undoUntil: number): Promise<string | null>;
  cancel(id: string, intentId: string, requestedAt: number): Promise<boolean>;
  claim(id: string, intentId: string, requestedAt: number): Promise<boolean>;
  addWorkIds(id: string, intentId: string, ids: readonly string[], retainedLegacyCopies?: number): Promise<boolean>;
  complete(id: string, intentId: string): Promise<boolean>;
}

/** 旧账本沿用稳定键；新轮次使用随机编号，避免旧页面影响再次删除。 */
export function collectDeletionIntentId(receipt: CollectDeletionReceipt): string {
  return receipt.intentId ?? `legacy:${receipt.id}:${receipt.startedAt}`;
}

function createIntentId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `delete-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const DB_NAME = "jiaru-collect-deletions";
const STORE_NAME = "deletions";
const CHANGE_EVENT = "jiaru-gallery-change";

export function createIndexedDbDeletionJournal(
  factory: IDBFactory | undefined = typeof indexedDB === "undefined" ? undefined : indexedDB
): CollectDeletionJournal | null {
  if (!factory) return null;
  const idbFactory = factory;
  async function open() {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const request = idbFactory.open(DB_NAME, 1);
      let blocked = false;
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        if (blocked) request.result.close();
        else resolve(request.result);
      };
      request.onerror = () => reject(request.error ?? new Error("删除记录暂时无法打开"));
      request.onblocked = () => {
        blocked = true;
        reject(new Error("删除记录被其他页面占用，请重试"));
      };
    });
  }
  async function update(id: string, change: (value: CollectDeletionReceipt | undefined) => CollectDeletionReceipt | null) {
    const db = await open();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const read = store.get(id);
        read.onsuccess = () => {
          try {
            const value = read.result as CollectDeletionReceipt | undefined;
            const next = change(value);
            if (next) store.put(next);
            else store.delete(id);
          } catch (error) {
            reject(error);
            try { tx.abort(); } catch { /* 事务可能已被存储故障中止。 */ }
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("删除记录保存失败，请重试"));
        tx.onabort = () => reject(tx.error ?? new Error("删除记录保存中断，请重试"));
      });
    } finally {
      db.close();
    }
  }
  return {
    async getAll() {
      const db = await open();
      try {
        return await new Promise<CollectDeletionReceipt[]>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, "readonly");
          const request = tx.objectStore(STORE_NAME).getAll();
          tx.oncomplete = () => resolve(request.result as CollectDeletionReceipt[]);
          tx.onerror = () => reject(tx.error ?? new Error("删除记录读取失败"));
          tx.onabort = () => reject(tx.error ?? new Error("删除记录读取中断"));
        });
      } finally {
        db.close();
      }
    },
    async mark(id) {
      const intentId = createIntentId();
      await update(id, (value) => ({
        id, workIds: [], ...value, intentId, startedAt: Date.now(), complete: false, undoUntil: undefined,
      }));
      return intentId;
    },
    async schedule(id, undoUntil) {
      const intentId = createIntentId();
      let scheduled = false;
      await update(id, (value) => {
        if (value) return value;
        scheduled = true;
        return { id, intentId, workIds: [], startedAt: Date.now(), complete: false, undoUntil };
      });
      return scheduled ? intentId : null;
    },
    async cancel(id, intentId, requestedAt) {
      let cancelled = false;
      await update(id, (value) => {
        if (value?.undoUntil && collectDeletionIntentId(value) === intentId && requestedAt < value.undoUntil) {
          cancelled = true;
          return null;
        }
        return value ?? null;
      });
      return cancelled;
    },
    async claim(id, intentId, requestedAt) {
      let claimed = false;
      await update(id, (value) => {
        if (!value || collectDeletionIntentId(value) !== intentId || (value.undoUntil ?? 0) > requestedAt) return value ?? null;
        claimed = true;
        return { ...value, complete: false, undoUntil: undefined };
      });
      return claimed;
    },
    async addWorkIds(id, intentId, ids, retainedLegacyCopies = 0) {
      let added = false;
      await update(id, (value) => {
        if (!value || collectDeletionIntentId(value) !== intentId || value.undoUntil !== undefined) return value ?? null;
        added = true;
        return {
          ...value, workIds: [...new Set([...value.workIds, ...ids])],
          retainedLegacyCopies: Math.max(value.retainedLegacyCopies ?? 0, retainedLegacyCopies),
        };
      });
      return added;
    },
    async complete(id, intentId) {
      let completed = false;
      await update(id, (value) => {
        if (!value || collectDeletionIntentId(value) !== intentId || value.undoUntil !== undefined) return value ?? null;
        completed = true;
        return { ...value, complete: true };
      });
      return completed;
    },
  };
}

let override: CollectDeletionJournal | null = null;

/** 测试使用可故障注入的持久化替身；生产写入始终要求 IndexedDB。 */
export function setCollectDeletionJournalForTests(journal: CollectDeletionJournal | null): void {
  override = journal;
}

export function getCollectDeletionJournal(): CollectDeletionJournal | null {
  return override ?? createIndexedDbDeletionJournal();
}

export async function readCollectDeletions(
  journal: CollectDeletionJournal | null = getCollectDeletionJournal()
): Promise<CollectDeletionReceipt[]> {
  return journal ? journal.getAll() : [];
}

export function deletedWork(
  item: { id: string; type: string; source: { collectId?: string }; metadata: Record<string, unknown> },
  receipts: readonly CollectDeletionReceipt[]
): boolean {
  if (item.type !== "ai-result") return false;
  return receipts.some((receipt) => receipt.workIds.includes(item.id)
    || item.source.collectId === receipt.id
    || (item.id === receipt.id && item.metadata.migratedFrom === "jiaru-gallery/collects"));
}

export function notifyGalleryChange(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CHANGE_EVENT));
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(CHANGE_EVENT);
      try { channel.postMessage("changed"); } finally { channel.close(); }
    } catch {
      // 通知失败不改变已经完成的存储操作；其他页面回到前台时会重读。
    }
  }
}

export function subscribeGalleryChanges(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== "undefined") channel = new BroadcastChannel(CHANGE_EVENT);
  } catch {
    // 浏览器可单独禁用跨页通知，保留当前页事件和前台重读。
  }
  if (channel) channel.onmessage = listener;
  window.addEventListener(CHANGE_EVENT, listener);
  return () => {
    channel?.close();
    window.removeEventListener(CHANGE_EVENT, listener);
  };
}
