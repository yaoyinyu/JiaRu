"use client";

import { useSyncExternalStore } from "react";

import { NeuToggle } from "@/components/NeuToggle";

const STORAGE_KEY = "jiaru-improvement-program";
const CHANGE_EVENT = "jiaru-improvement-change";

function readStoredValue(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "on";
  } catch {
    // localStorage 不可用时保持默认开启
    return "on";
  }
}

/** 服务器快照：默认开启，与客户端首帧一致，避免 hydration 闪烁。 */
function getServerSnapshot(): string {
  return "on";
}

function subscribe(callback: () => void): () => void {
  window.addEventListener("storage", callback);
  window.addEventListener(CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(CHANGE_EVENT, callback);
  };
}

/**
 * 用户改进计划开关（客户端组件）。
 * 默认开启：参与改进计划，允许将手部照片等数据用于产品改进。
 * 用户可随时关闭：关闭后停止为产品改进收集数据，主动网络功能另行说明。
 * 状态持久化到 localStorage（key: jiaru-improvement-program，值 on/off）。
 */
export function ImprovementProgramToggle() {
  const stored = useSyncExternalStore(subscribe, readStoredValue, getServerSnapshot);
  const enabled = stored !== "off";

  const handleToggle = () => {
    const next = !enabled;
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? "on" : "off");
    } catch {
      // 忽略存储失败
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  };

  return (
    <div className="rounded-[26px] border border-pink-100/70 bg-[var(--surface)] p-6 shadow-[var(--neu-out-md)] ">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--coral-soft)] text-[var(--coral-text)] shadow-[var(--icon-inset-shadow)]">
            <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </span>
          <div>
            <h2 className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-lg font-semibold text-[var(--ink)]">
              用户改进计划
              {/* 两态徽标同格叠加并常驻 DOM：容器宽度按较宽一侧预留，避免窄屏下换行行数随状态变化导致标题高度突变 */}
              <span className="grid">
                <span
                  aria-hidden={!enabled}
                  className={`col-start-1 row-start-1 rounded-full border border-pink-200/60 bg-pink-50/80 px-2.5 py-0.5 text-[12px] font-semibold tracking-wide text-[var(--coral-text)] transition-opacity duration-300 motion-reduce:transition-none ${
                    enabled ? "opacity-100" : "invisible opacity-0"
                  }`}
                >
                  已开启（默认）
                </span>
                <span
                  aria-hidden={enabled}
                  className={`col-start-1 row-start-1 rounded-full border border-pink-200/60 bg-pink-50/80 px-2.5 py-0.5 text-[12px] font-semibold tracking-wide text-[var(--coral-text)] transition-opacity duration-300 motion-reduce:transition-none ${
                    enabled ? "invisible opacity-0" : "opacity-100"
                  }`}
                >
                  已关闭
                </span>
              </span>
            </h2>
            {/* 两态说明文案常驻叠加：grid-rows 0fr/1fr 平滑过渡（同 NailAnalysisForm 提示条），消除换行行数差造成的卡片高度突变 */}
            <div className="mt-1">
              <div
                aria-hidden={!enabled}
                className={`grid transition-[grid-template-rows,opacity,visibility] duration-300 ease-[cubic-bezier(.4,0,.2,1)] motion-reduce:transition-none ${
                  enabled ? "grid-rows-[1fr] visible opacity-100" : "grid-rows-[0fr] invisible opacity-0"
                }`}
              >
                <div className="overflow-hidden">
                  <p className="text-xs leading-5 text-[var(--muted)]">
                    开启时，手部照片等数据可能被上传，用于改进识别与生成效果。你随时可以关闭。
                  </p>
                </div>
              </div>
              <div
                aria-hidden={enabled}
                className={`grid transition-[grid-template-rows,opacity,visibility] duration-300 ease-[cubic-bezier(.4,0,.2,1)] motion-reduce:transition-none ${
                  enabled ? "grid-rows-[0fr] invisible opacity-0" : "grid-rows-[1fr] visible opacity-100"
                }`}
              >
                <div className="overflow-hidden">
                  <p className="text-xs leading-5 text-[var(--muted)]">
                    已关闭：停止为产品改进收集数据。你主动使用 AI 生图或云端识别时，仍会按功能提示发送必要内容。
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
        <NeuToggle checked={enabled} onChange={handleToggle}>
          <span className="sr-only">用户改进计划</span>
        </NeuToggle>
      </div>
    </div>
  );
}
