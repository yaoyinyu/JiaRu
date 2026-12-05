import { ThemeOptions } from "./ThemeOptions";
import styles from "./ThemeSettings.module.css";

export function ThemeSettings() {
  return (
    <section className={styles.section} aria-labelledby="theme-settings-title">
      <div className={styles.heading}>
        <h2 id="theme-settings-title">外观模式</h2>
        <p>跟随设备设置，或为甲如单独选择浅色、深色外观。</p>
      </div>
      <ThemeOptions idPrefix="account-theme" />
    </section>
  );
}
