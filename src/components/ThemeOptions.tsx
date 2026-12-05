"use client";

import { THEME_OPTIONS } from "@/lib/theme";
import { useTheme } from "./ThemeProvider";
import styles from "./ThemeOptions.module.css";

export function ThemeOptions({ idPrefix }: { idPrefix: string }) {
  const { preference, setPreference } = useTheme();

  return (
    <fieldset className={styles.options}>
      <legend className={styles.legend}>外观模式</legend>
      {THEME_OPTIONS.map((option) => {
        const id = `${idPrefix}-${option.value}`;
        return (
          <label key={option.value} className={styles.option} htmlFor={id}>
            <input
              id={id}
              className={styles.radio}
              type="radio"
              name={idPrefix}
              value={option.value}
              checked={preference === option.value}
              data-autofocus={preference === option.value ? "confirm" : undefined}
              onChange={() => setPreference(option.value)}
            />
            <span className={styles.preview} data-preview={option.value} aria-hidden="true">
              {(["light", "dark"] as const).map((mode) => (
                <span key={mode} className={styles.sample} data-mode={mode}>
                  <span className={styles.sampleHeader}><span /><span /></span>
                  <span className={styles.sampleMain}><span /><span /></span>
                </span>
              ))}
            </span>
            <span className={styles.copy}>
              <span className={styles.label}>{option.label}</span>
              <span className={styles.description}>{option.description}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
