"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { GALLERY_IMAGES } from "@/lib/utils";
import Link from "next/link";
import Image from "next/image";
import { Icon } from "@/components/Icon";
import { AppDialog } from "@/components/ui/AppDialog";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { StatusRegion } from "@/components/ui/StatusRegion";
import {
  beginCollectDeletion,
  cancelCollectDeletion,
  collectErrorToMessage,
  deleteCollect,
  deleteCollects,
  listCollects,
  probeCollectStorage,
  resumeCollectDeletions,
} from "@/lib/gallery-collection";
import type { GalleryCollectRecord } from "@/lib/gallery-collection";
import { migrateCollectsToWorkItems } from "@/lib/work-items";
import { subscribeGalleryChanges } from "@/lib/gallery-deletion-state";

/** 收录卡片的视图状态：blob 的 objectURL 与记录绑定，便于释放。 */
type CollectView = { record: GalleryCollectRecord; url: string };

/** 「我的收录」区块状态模型（方案 §4.3）：各状态可区分、可读屏感知。 */
type CollectSectionState =
  | "checking"
  | "available"
  | "empty"
  | "load_error"
  | "unavailable";

/** 单条删除的 5 秒撤销窗口；窗口结束后才真正写库删除。 */
const DELETE_UNDO_MS = 5000;

/** 收录时间格式化（仅客户端渲染，无水合风险）。 */
function formatCollectTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function GalleryGrid() {
  // 点心仪款式后先选择试戴方式（2026-11-03 用户指示）：静态试色（上传手部
  // 照片自动贴合）或 AR 实时预览；底部出口按钮保持直达。
  const [chooser, setChooser] = useState<{ id: string; name: string } | null>(null);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-3 wl:grid-cols-4">
        {GALLERY_IMAGES.map((item, index) => (
          <div
            key={item.id}
            className="group overflow-hidden rounded-[20px] bg-[var(--surface)] shadow-[var(--neu-out-sm)] transition duration-300 hover:shadow-[var(--neu-out-hover)]"
          >
            <button
              type="button"
              onClick={() => setChooser({ id: String(item.id), name: item.name })}
              aria-label={`选择「${item.name}」的试戴方式（静态试色或 AR 实时预览）`}
              className="relative block aspect-square overflow-hidden bg-[var(--sage)]"
            >
              <Image src={item.src} alt={item.name} width={360} height={360} className="h-full w-full object-cover transition duration-500 group-hover:opacity-90" />
              <span className="absolute left-2.5 top-2.5 rounded-full bg-[var(--surface)] px-2.5 py-1 font-[var(--serif)] text-[12px] tracking-[.16em] text-[var(--muted)] shadow-[var(--neu-out-sm)]">LOOK {String(index + 1).padStart(2, "0")}</span>
            </button>
            <div className="p-3 sm:p-4">
              <button
                type="button"
                onClick={() => setChooser({ id: String(item.id), name: item.name })}
                className="block w-full truncate text-left font-[var(--serif)] text-[14.5px] font-medium text-[var(--ink)] transition-colors hover:text-[var(--coral-deep)]"
              >
                {item.name}
              </button>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <Link href={`/editor?gallery=${item.id}`} aria-label={`为「${item.name}」试色`} className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--coral-soft)] px-3 text-xs font-medium text-[var(--coral-deep)] transition hover:shadow-[var(--neu-out-sm)]">
                  <Icon name="palette" className="h-4 w-4" />
                  试色
                </Link>
                <Link href={`/ai-generate?gallery=${item.id}`} aria-label={`为「${item.name}」生成 AI 相似款`} className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--sage)] px-3 text-xs font-medium text-[var(--sage-text)] transition hover:shadow-[var(--neu-out-sm)]">
                  <Icon name="sparkles" className="h-4 w-4" />
                  AI 相似款
                </Link>
                <Link href={`/ar-tryon?gallery=${item.id}`} aria-label={`AR 试戴「${item.name}」（需要摄像头权限）`} title="AR 试戴需要摄像头权限" className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--surface)] px-3 text-xs font-medium text-[var(--muted)] shadow-[var(--neu-out-sm)] transition hover:text-[var(--coral-deep)] hover:shadow-[var(--neu-out-hover)]">
                  <Icon name="camera" className="h-4 w-4" />
                  AR 试戴
                </Link>
              </div>
            </div>
          </div>
        ))}
      </div>
      <AppDialog
        open={chooser !== null}
        onClose={() => setChooser(null)}
        title={chooser ? `选择「${chooser.name}」的试戴方式` : "选择试戴方式"}
        description="两种效果都基于这张灵感款式。"
      >
        <div className="grid gap-2.5">
          <Link
            href={chooser ? `/editor?gallery=${chooser.id}` : "#"}
            className="flex min-h-11 flex-col justify-center rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3.5 transition hover:border-pink-200 hover:shadow-[var(--neu-out-sm)]"
          >
            <span className="text-sm font-medium text-[var(--ink)]">上传手部照片 · 静态试色</span>
            <span className="mt-0.5 text-xs leading-5 text-[var(--muted)]">自动定位甲面并贴合相近纹理套装，可逐指调整</span>
          </Link>
          <Link
            href={chooser ? `/ar-tryon?gallery=${chooser.id}` : "#"}
            className="flex min-h-11 flex-col justify-center rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3.5 transition hover:border-pink-200 hover:shadow-[var(--neu-out-sm)]"
          >
            <span className="text-sm font-medium text-[var(--ink)]">开启摄像头 · AR 实时预览</span>
            <span className="mt-0.5 text-xs leading-5 text-[var(--muted)]">提取该款纹理实时试戴（需摄像头权限）</span>
          </Link>
        </div>
      </AppDialog>
      <CollectsSection />
    </>
  );
}

/** 「我的收录」区块：状态模型驱动，空态/加载态/失败态/不可用均可区分。 */
function CollectsSection() {
  const [collects, setCollects] = useState<CollectView[]>([]);
  const [sectionState, setSectionState] = useState<CollectSectionState>("checking");
  const [confirmClearIds, setConfirmClearIds] = useState<string[] | null>(null);
  const [feedback, setFeedback] = useState<{ status: "success" | "error"; message: string; warning?: boolean; cleanup?: boolean } | null>(null);
  const [undoableDelete, setUndoableDelete] = useState<CollectView | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsRetry, setNeedsRetry] = useState(false);
  const pendingRef = useRef<{ token: number; view: CollectView; timer: ReturnType<typeof setTimeout>; saved: Promise<string> } | null>(null);
  const deleteTokenRef = useRef(0);
  const viewsRef = useRef(new Map<string, CollectView>());
  const mountedRef = useRef(false);
  const refreshVersionRef = useRef(0);
  const recoveryRunningRef = useRef(false);
  const undoRestoredRef = useRef(false);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busyRef = useRef(false);
  // WorkItem 迁移每次会话只尝试一次（迁移本身幂等，避免每次刷新重复写）。
  const migratedOnceRef = useRef(false);

  const refresh = useCallback(async () => {
    const version = ++refreshVersionRef.current;
    const current = () => mountedRef.current && version === refreshVersionRef.current;
    try {
      const storage = await probeCollectStorage();
      if (!current()) return;
      if (storage === "unavailable") {
        setSectionState("unavailable");
        return;
      }
      // checking 标记放在首个 await 之后：effect 挂载路径不得同步 setState。
      setSectionState("checking");
      const records = await listCollects();
      if (!current()) return;
      // 旧收录一次性迁移为 WorkItem（方案 §9.3）：幂等、不删除旧库；
      // 失败静默不阻塞图库展示，下次挂载自动重试。
      if (!migratedOnceRef.current) {
        migratedOnceRef.current = true;
        try {
          await migrateCollectsToWorkItems(records);
        } catch {
          // 迁移失败保持旧收录可用；WorkItem 可在后续访问补建。
        }
      }
      if (!current()) return;
      const pendingId = pendingRef.current?.view.record.id;
      const views = records.filter((record) => record.id !== pendingId).map((record) => {
        const cached = viewsRef.current.get(record.id);
        const view = cached ?? { record, url: URL.createObjectURL(record.blob) };
        viewsRef.current.set(record.id, view);
        return view;
      });
      const keep = new Set(views.map((view) => view.record.id));
      if (pendingId) keep.add(pendingId);
      for (const [id, view] of viewsRef.current) {
        if (!keep.has(id)) {
          URL.revokeObjectURL(view.url);
          viewsRef.current.delete(id);
        }
      }
      setCollects(views);
      setSectionState(views.length > 0 ? "available" : "empty");
    } catch {
      if (!current()) return;
      setCollects([]);
      setSectionState("load_error");
    }
  }, []);

  // 失败后按持久标记刷新：已隐藏的记录继续清理，未标记的记录可重新操作。
  const finalizeDelete = useCallback(
    async (view: CollectView, saved: Promise<string>) => {
      try {
        const intentId = await saved;
        const result = await deleteCollect(view.record.id, undefined, { requireIntent: true, intentId });
        if (mountedRef.current && result.retainedLegacyCopies) setFeedback({
          status: "success", warning: true,
          message: "收录已删除；存在归属待确认的历史 AI 副本，已保留。",
        });
      } catch (err) {
        if (mountedRef.current) {
          setNeedsRetry(true);
          setFeedback({ status: "error", message: collectErrorToMessage(err), cleanup: true });
        }
      } finally {
        if (mountedRef.current) await refresh();
      }
    },
    [refresh]
  );

  const retryCleanup = useCallback(async function recover() {
    if (recoveryRunningRef.current || !mountedRef.current) return;
    recoveryRunningRef.current = true;
    if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
    try {
      // 自动恢复只认领账本中的当前轮次，旧页面的失败编号不重新发起删除。
      const result = await resumeCollectDeletions();
      if (!mountedRef.current) return;
      if (!undoRestoredRef.current) {
        undoRestoredRef.current = true;
        // 刷新后恢复最新一条仍有效的撤销窗口，继续使用原截止时间。
        if (result.undoable && !pendingRef.current) {
          const { record, undoUntil, intentId } = result.undoable;
          const view = { record, url: URL.createObjectURL(record.blob) };
          viewsRef.current.set(record.id, view);
          const token = ++deleteTokenRef.current;
          const saved = Promise.resolve(intentId);
          const timer = setTimeout(() => {
            if (pendingRef.current?.token !== token) return;
            pendingRef.current = null;
            setUndoableDelete(null);
            void finalizeDelete(view, saved);
          }, Math.max(0, undoUntil - Date.now()));
          pendingRef.current = { token, view, timer, saved };
          setUndoableDelete(view);
        }
      }
      setNeedsRetry(result.pending > 0);
      if (result.pending) setFeedback({ status: "error", message: "部分收录仍待清理，请点击重试。", cleanup: true });
      else if (result.retainedLegacyCopies) setFeedback({
        status: "success", warning: true,
        message: "收录已删除；存在归属待确认的历史 AI 副本，已保留。",
      });
      else setFeedback((current) => current?.cleanup ? null : current);
      if (result.nextAttemptAt) {
        recoveryTimerRef.current = setTimeout(() => void recover(), Math.max(0, result.nextAttemptAt - Date.now()) + 20);
      }
    } catch (err) {
      if (mountedRef.current) {
        setNeedsRetry(true);
        setFeedback({ status: "error", message: collectErrorToMessage(err), cleanup: true });
      }
    } finally {
      recoveryRunningRef.current = false;
      if (mountedRef.current) await refresh();
    }
  }, [refresh, finalizeDelete]);

  useEffect(() => {
    mountedRef.current = true;
    const views = viewsRef.current;
    queueMicrotask(() => void retryCleanup());
    const unsubscribe = subscribeGalleryChanges(() => void retryCleanup());
    const onFocus = () => void retryCleanup();
    const onVisible = () => { if (document.visibilityState === "visible") void retryCleanup(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mountedRef.current = false;
      refreshVersionRef.current += 1;
      unsubscribe();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending) {
        clearTimeout(pending.timer);
      }
      for (const view of views.values()) URL.revokeObjectURL(view.url);
      views.clear();
    };
  }, [retryCleanup]);

  const handleDelete = (id: string) => {
    if (busyRef.current) return;
    const view = collects.find((item) => item.record.id === id);
    if (!view) return;
    // 同时只展示最新撤销入口；此前意图仍按原期限由恢复器清理。
    const previous = pendingRef.current;
    if (previous) {
      clearTimeout(previous.timer);
    }
    setCollects((current) => current.filter((item) => item.record.id !== id));
    const token = ++deleteTokenRef.current;
    const saved = beginCollectDeletion(id, Date.now() + DELETE_UNDO_MS);
    const timer = setTimeout(() => {
      if (pendingRef.current?.token !== token) return;
      pendingRef.current = null;
      setUndoableDelete(null);
      void finalizeDelete(view, saved);
    }, DELETE_UNDO_MS);
    pendingRef.current = { token, view, timer, saved };
    setUndoableDelete(view);
    setFeedback(null);
    void saved.catch((err) => {
      if (!mountedRef.current || pendingRef.current?.token !== token) return;
      clearTimeout(timer);
      pendingRef.current = null;
      setUndoableDelete(null);
      setFeedback({ status: "error", message: collectErrorToMessage(err) });
      void refresh();
    });
  };

  const undoDelete = async () => {
    const pending = pendingRef.current;
    if (!pending) return;
    const requestedAt = Date.now();
    clearTimeout(pending.timer);
    pendingRef.current = null;
    setUndoableDelete(null);
    try {
      const intentId = await pending.saved;
      if (!await cancelCollectDeletion(pending.view.record.id, intentId, requestedAt)) throw new Error("删除状态已变化，请重新查看图库。");
      if (mountedRef.current) setFeedback({ status: "success", message: "已撤销删除。" });
    } catch (err) {
      if (mountedRef.current) setFeedback({ status: "error", message: err instanceof Error ? err.message : collectErrorToMessage(err) });
    } finally {
      if (mountedRef.current) await refresh();
    }
  };

  const handleConfirmClearAll = async () => {
    if (busyRef.current || !confirmClearIds) return;
    const ids = confirmClearIds;
    setConfirmClearIds(null);
    busyRef.current = true;
    setBusy(true);
    // 清空会移除所有卡片：先落定待撤销删除，避免撤销恢复出已清空的记录。
    const pending = pendingRef.current;
    if (pending) {
      clearTimeout(pending.timer);
      pendingRef.current = null;
      setUndoableDelete(null);
    }
    try {
      // 与进行中的意图写入串行，避免清空后又留下撤销期标记。
      if (pending) await pending.saved.catch(() => {});
      const result = await deleteCollects(ids);
      if (mountedRef.current) setFeedback({
        status: "success", warning: result.retainedLegacyCopies > 0,
        message: result.retainedLegacyCopies
          ? "所选收录已清空；存在归属待确认的历史 AI 副本，已保留。"
          : "已清空确认时的收录及关联 AI 副本。",
      });
    } catch (err) {
      if (mountedRef.current) {
        setNeedsRetry(true);
        setFeedback({ status: "error", message: collectErrorToMessage(err) });
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setBusy(false);
        await refresh();
      }
    }
  };

  const sectionHeader = (
    <div className="mb-4 flex items-center justify-between">
      <p className="flex items-center gap-2 font-[var(--serif)] text-[14.5px] font-medium text-[var(--ink)]">
        <Icon name="sparkles" className="h-4 w-4 text-[var(--coral)]" />
        我的收录
        {sectionState === "available" && (
          <span className="rounded-full bg-[var(--coral-soft)] px-2 py-0.5 text-[12px] font-medium text-[var(--coral-deep)]">{collects.length}</span>
        )}
      </p>
      {sectionState === "available" && collects.length > 0 && (
        <button disabled={busy} onClick={() => setConfirmClearIds([...new Set([
          ...collects.map((view) => view.record.id),
          ...(pendingRef.current ? [pendingRef.current.view.record.id] : []),
        ])])} className="min-h-11 px-1 text-[11px] text-[var(--muted)] transition hover:text-[var(--coral-deep)] disabled:opacity-55">
          清空全部
        </button>
      )}
    </div>
  );

  const stateMessage: Partial<Record<CollectSectionState, string>> = {
    checking: "正在读取本机收录…",
    empty: "还没有收录。生成结果可一键收录到这里。",
    load_error: "本机收录暂时无法读取。",
    unavailable: "当前浏览器不支持本地收录",
  };

  return (
    <div className="mt-8 border-t border-[var(--line)] pt-6">
      {sectionHeader}

      {sectionState === "available" ? (
        <div className="grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-3 wl:grid-cols-4">
          {collects.map(({ record, url }) => (
            <div
              key={record.id}
              className="group overflow-hidden rounded-[20px] bg-[var(--surface)] shadow-[var(--neu-out-sm)] transition duration-300 hover:shadow-[var(--neu-out-hover)]"
            >
              <div className="relative aspect-square overflow-hidden bg-[var(--sage)]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={url} alt="我的收录" className="h-full w-full object-cover transition duration-500 group-hover:opacity-90" />
                <span className="absolute left-2.5 top-2.5 rounded-full bg-[var(--surface)] px-2.5 py-1 text-[12px] tracking-[.1em] text-[var(--muted)] shadow-[var(--neu-out-sm)]">我的收录</span>
              </div>
              <div className="p-3 sm:p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-[11px] text-[var(--muted)]">
                    {formatCollectTime(record.createdAt)}
                    {record.source.engine ? ` · ${record.source.engine}` : ""}
                  </p>
                  <button
                    onClick={() => handleDelete(record.id)}
                    disabled={busy}
                    aria-label="删除这条收录（5 秒内可撤销）"
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-[var(--muted)] transition hover:bg-[var(--coral-soft)] hover:text-[var(--coral-deep)]"
                  >
                    <Icon name="trash" className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <Link href={`/ai-generate?collect=${record.id}`} aria-label="为这条收录生成 AI 相似款" className="grid h-11 place-items-center rounded-full bg-[var(--sage)] text-[var(--sage-text)] transition hover:shadow-[var(--neu-out-sm)]">
                    <Icon name="sparkles" className="h-[18px] w-[18px]" />
                  </Link>
                  <Link href={`/ar-tryon?collect=${record.id}`} aria-label="AR 试戴这条收录（需要摄像头权限）" className="grid h-11 place-items-center rounded-full bg-[var(--surface)] text-[var(--muted)] shadow-[var(--neu-out-sm)] transition hover:text-[var(--coral-deep)] hover:shadow-[var(--neu-out-hover)]">
                    <Icon name="camera" className="h-[18px] w-[18px]" />
                  </Link>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs leading-5 text-[var(--muted)]" role="status">
            {stateMessage[sectionState]}
          </p>
          {sectionState === "load_error" && (
            <button
              type="button"
              onClick={() => void refresh()}
              className="min-h-11 rounded-full bg-[var(--coral-soft)] px-4 text-xs font-medium text-[var(--coral-deep)] transition hover:shadow-[var(--neu-out-sm)]"
            >
              重试
            </button>
          )}
        </div>
      )}

      {/* 单条删除撤销条：5 秒窗口内可撤销，超时自动落定 */}
      {undoableDelete && (
        <div className="mt-3 flex items-center gap-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-2.5">
          <p role="status" className="flex-1 text-xs text-[var(--muted)]">已删除 1 条收录。</p>
          <button
            type="button"
            onClick={() => void undoDelete()}
            className="min-h-11 rounded-full bg-[var(--coral-soft)] px-4 text-xs font-medium text-[var(--coral-deep)] transition hover:shadow-[var(--neu-out-sm)]"
          >
            撤销
          </button>
        </div>
      )}

      {feedback && (
        <div className="mt-3">
          <StatusRegion status={feedback.status} severity={feedback.warning ? "warning" : feedback.status} message={feedback.message} />
        </div>
      )}
      {needsRetry && (
        <button type="button" onClick={() => void retryCleanup()} className="mt-3 min-h-11 rounded-full bg-[var(--coral-soft)] px-4 text-xs font-medium text-[var(--coral-deep)]">
          重试清理
        </button>
      )}

      <ConfirmDialog
        open={confirmClearIds !== null}
        title="清空全部收录？"
        description={`将删除本浏览器中已选的 ${confirmClearIds?.length ?? 0} 条收录及可确认关联的 AI 副本。独立编辑作品和 AR 配置保留。`}
        confirmLabel="清空"
        destructive
        onConfirm={() => void handleConfirmClearAll()}
        onCancel={() => setConfirmClearIds(null)}
      />
    </div>
  );
}
