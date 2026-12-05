"use client";

import { parseThemePreference, resolveTheme, THEME_STORAGE_KEY, type ThemePreference } from "./theme";

let preference: ThemePreference | undefined;
const listeners = new Set<() => void>();
let transitionFrame = 0;

export function getThemeSnapshot(): ThemePreference {
  if (preference === undefined) {
    try {
      preference = parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
    } catch {
      preference = "system";
    }
  }
  return preference;
}

export function getServerThemeSnapshot(): ThemePreference {
  return "system";
}

function applyTheme(): void {
  const dark = typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = resolveTheme(getThemeSnapshot(), dark);
  const root = document.documentElement;
  if (root.dataset.theme !== resolved) {
    // 换色时暂停已有控件过渡，避免浅色阴影在深色背景上短暂发亮。
    root.setAttribute("data-theme-switching", "");
    window.cancelAnimationFrame(transitionFrame);
    transitionFrame = window.requestAnimationFrame(() => {
      transitionFrame = window.requestAnimationFrame(() => {
        root.removeAttribute("data-theme-switching");
        transitionFrame = 0;
      });
    });
  }
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
    meta.content = resolved === "dark" ? "#1a1917" : "#f7f4ee";
  });
}

function publish(): void {
  applyTheme();
  listeners.forEach((listener) => listener());
}

export function setThemePreference(next: ThemePreference): void {
  preference = next;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // 存储受限时，当前标签页仍立即应用所选外观。
  }
  publish();
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const onSystemChange = () => {
    if (getThemeSnapshot() === "system") applyTheme();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
    if (event.storageArea !== null && event.storageArea !== window.localStorage) return;
    preference = parseThemePreference(event.newValue);
    publish();
  };
  applyTheme();
  media?.addEventListener("change", onSystemChange);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    media?.removeEventListener("change", onSystemChange);
    window.removeEventListener("storage", onStorage);
  };
}
