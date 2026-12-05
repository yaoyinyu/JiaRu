import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { parseThemePreference, resolveTheme, THEME_OPTIONS, THEME_INIT_SCRIPT } from "../src/lib/theme.ts";

test("theme preference accepts the three supported settings and falls back safely", () => {
  assert.deepEqual(THEME_OPTIONS.map((option) => option.value), ["system", "light", "dark"]);
  assert.equal(parseThemePreference("light"), "light");
  assert.equal(parseThemePreference("dark"), "dark");
  assert.equal(parseThemePreference("system"), "system");
  assert.equal(parseThemePreference("unknown"), "system");
  assert.equal(parseThemePreference(null), "system");
});

test("system preference resolves from the device while explicit settings take priority", () => {
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
});

test("首帧脚本解析系统、显式偏好、非法偏好和受限存储，并同步地址栏颜色", () => {
  for (const scenario of [
    { stored: null, system: true, expected: "dark" },
    { stored: null, system: false, expected: "light" },
    { stored: "light", system: true, expected: "light" },
    { stored: "dark", system: false, expected: "dark" },
    { stored: "invalid", system: true, expected: "dark" },
    { stored: "throws", system: true, expected: "dark" },
  ]) {
    const root = { dataset: { theme: "" }, style: { colorScheme: "" } };
    const metas = [{ content: "" }, { content: "" }];
    runInNewContext(THEME_INIT_SCRIPT, {
      localStorage: { getItem() { if (scenario.stored === "throws") throw new Error("disabled"); return scenario.stored; } },
      matchMedia: () => ({ matches: scenario.system }),
      document: { documentElement: root, querySelectorAll: () => metas },
    });
    assert.equal(root.dataset.theme, scenario.expected);
    assert.equal(root.style.colorScheme, scenario.expected);
    assert.ok(metas.every((meta) => meta.content === (scenario.expected === "dark" ? "#1a1917" : "#f7f4ee")));
  }
});

test("深浅两套关键文字、状态和控件边框对比度达标", () => {
  const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  const palette = (selector: string) => {
    const block = css.slice(css.indexOf(selector)).split("}")[0];
    return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6});/gi)].map((match) => [match[1], match[2]]));
  };
  const luminance = (hex: string) => hex.slice(1).match(/../g)!.map((channel) => parseInt(channel, 16) / 255)
    .map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
  const ratio = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
  for (const selector of [":root {", ':root[data-theme="dark"] {']) {
    const p = palette(selector);
    for (const bg of ["paper", "surface", "surface-raised"]) {
      for (const fg of ["ink", "muted", "coral-text"]) assert.ok(ratio(p[fg], p[bg]) >= 4.5, `${selector} ${fg}/${bg}`);
      assert.ok(ratio(p["line-strong"], p[bg]) >= 3, `${selector} line-strong/${bg}`);
    }
    for (const status of ["success", "warning", "danger"]) assert.ok(ratio(p[`${status}-text`], p[`${status}-soft`]) >= 4.5, `${selector} ${status}`);
    assert.ok(ratio(p["button-text"], p.coral) >= 4.5, `${selector} button/coral`);
    assert.ok(ratio(p["sage-action-text"], p["sage-action"]) >= 4.5, `${selector} sage action`);
    for (const fg of ["coral-text", "coral-deep"]) assert.ok(ratio(p[fg], p["coral-soft"]) >= 4.5, `${selector} selected ${fg}`);
    assert.ok(ratio(p.coral, p["coral-soft"]) >= 3, `${selector} selected border`);
  }
});
