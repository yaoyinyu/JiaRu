"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { ThemePreference } from "@/lib/theme";
import { getServerThemeSnapshot, getThemeSnapshot, setThemePreference, subscribeTheme } from "@/lib/theme-client";

type ThemeContextValue = {
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const preference = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getServerThemeSnapshot);

  return (
    <ThemeContext.Provider value={{ preference, setPreference: setThemePreference }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const value = useContext(ThemeContext);
  if (!value) throw new Error("useTheme 必须在 ThemeProvider 内使用");
  return value;
}
