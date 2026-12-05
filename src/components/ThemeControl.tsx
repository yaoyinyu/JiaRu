"use client";

import { THEME_OPTIONS } from "@/lib/theme";
import { useState } from "react";
import { Icon } from "./Icon";
import { useTheme } from "./ThemeProvider";
import { ThemeOptions } from "./ThemeOptions";
import { AppDialog } from "./ui/AppDialog";
import styles from "./ThemeControl.module.css";

export function ThemeControl() {
  const [open, setOpen] = useState(false);
  const { preference } = useTheme();
  const currentLabel = THEME_OPTIONS.find((option) => option.value === preference)?.label ?? "跟随系统";
  const icon = preference === "system" ? "monitor" : preference === "dark" ? "moon" : "sun";

  return (
    <div className={styles.control}>
      <button type="button" className={styles.trigger} aria-haspopup="dialog" aria-expanded={open} aria-label={`外观设置，当前为${currentLabel}`} onClick={() => setOpen(true)}>
        <Icon name={icon} />
      </button>
      <AppDialog
        open={open}
        onClose={() => setOpen(false)}
        title="外观设置"
        initialFocus="confirm"
        description="选择适合此刻的外观。跟随系统会自动适配设备的深浅模式。"
        footer={<button type="button" className={styles.done} onClick={() => setOpen(false)}>完成</button>}
      >
        <ThemeOptions idPrefix="header-theme" />
      </AppDialog>
    </div>
  );
}
