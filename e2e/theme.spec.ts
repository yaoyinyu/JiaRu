import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

test.use({ channel: process.env.JIARU_E2E_CHANNEL || undefined });

async function selectTheme(page: Page, value: "浅色" | "深色" | "跟随系统") {
  await page.getByRole("button", { name: /^外观设置，/ }).click();
  await page.getByRole("dialog", { name: "外观设置" }).getByRole("radio", { name: new RegExp(`^${value}`) }).check();
  await page.keyboard.press("Escape");
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`默认随系统 ${colorScheme}，慢脚本下首个可见帧颜色正确`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.route("**/_next/static/**", async (route) => {
      if (route.request().resourceType() === "script") await new Promise((resolve) => setTimeout(resolve, 400));
      await route.continue();
    });
    await page.addInitScript(() => {
      const probe = () => {
        if (document.querySelector("main")) {
          (window as Window & { firstThemeFrame?: object }).firstThemeFrame = {
            theme: document.documentElement.dataset.theme,
            background: getComputedStyle(document.body).backgroundColor,
          };
        } else requestAnimationFrame(probe);
      };
      requestAnimationFrame(probe);
    });
    await page.goto("/");
    await expect.poll(() => page.evaluate(() => (window as Window & { firstThemeFrame?: object }).firstThemeFrame)).toEqual({
      theme: colorScheme,
      background: colorScheme === "dark" ? "rgb(26, 25, 23)" : "rgb(247, 244, 238)",
    });
  });
}

test("手动优先、刷新保留、恢复系统跟随与弹窗焦点", async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const trigger = page.getByRole("button", { name: /^外观设置，/ });
  await selectTheme(page, "浅色");
  await expect(trigger).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(trigger).toHaveAccessibleName("外观设置，当前为浅色");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "外观设置" });
  await expect(dialog.getByRole("radio", { name: /^浅色/ })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: /^浅色/ })).toBeFocused();
  await page.keyboard.press("Tab");
  const firstOption = dialog.getByRole("radio", { name: /^跟随系统/ });
  await firstOption.focus();
  expect(await firstOption.evaluate((input) => {
    const option = input.closest("label")!;
    const box = option.getBoundingClientRect();
    const group = option.closest("fieldset")!.getBoundingClientRect();
    const style = getComputedStyle(option);
    const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    return box.left - ring >= group.left && box.top - ring >= group.top && box.right + ring <= group.right;
  })).toBe(true);
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  await expect(trigger).toBeFocused();
  if (process.env.JIARU_THEME_SCREENSHOTS === "1") {
    await trigger.click();
    await page.screenshot({ path: info.outputPath("theme-dialog-light.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
  }
  await selectTheme(page, "跟随系统");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await trigger.click();
  const immediateShadow = await dialog.getByRole("radio", { name: /^深色/ }).evaluate((input) => {
    (input as HTMLInputElement).click();
    return getComputedStyle(document.querySelector('[aria-label^="外观设置，"]')!).boxShadow;
  });
  expect(immediateShadow).toContain("rgb(14, 13, 12)");
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme-switching", "");
  await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute("content", "#1a1917");
  if (process.env.JIARU_THEME_SCREENSHOTS === "1") {
    await trigger.click();
    await page.screenshot({ path: info.outputPath("theme-dialog-dark.png"), animations: "disabled" });
    await dialog.getByRole("button", { name: "完成", exact: true }).click();
    await expect(trigger).toBeFocused();
  }
  await page.goto("/privacy");
  const toggle = page.getByRole("checkbox", { name: "用户改进计划" });
  await toggle.focus();
  await expect(toggle).toBeFocused();
  const outline = await toggle.evaluate((input) => {
    const style = getComputedStyle(input.nextElementSibling!);
    return { width: style.outlineWidth, offset: style.outlineOffset, color: style.outlineColor };
  });
  expect(outline).toEqual({ width: "2px", offset: "3px", color: "rgb(217, 138, 125)" });
});

test("同源标签页同步及清除存储恢复系统", async ({ page, context }) => {
  await context.addInitScript(() => localStorage.setItem("jiaru-theme", "dark"));
  await page.goto("/");
  const second = await context.newPage();
  await second.emulateMedia({ colorScheme: "light" });
  await second.goto("/privacy");
  await selectTheme(page, "浅色");
  await expect(second.locator("html")).toHaveAttribute("data-theme", "light");
  await selectTheme(page, "深色");
  await expect(second.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.evaluate(() => localStorage.removeItem("jiaru-theme"));
  await expect(second.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(second.getByRole("button", { name: /^外观设置，/ })).toHaveAccessibleName("外观设置，当前为跟随系统");
});

test("存储不可用时仍默认跟随设备，当前页面可手动切换", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", { get() { throw new DOMException("disabled", "SecurityError"); } }));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await selectTheme(page, "浅色");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("手机未登录账户也可触控选择外观，短横屏和字号放大保持可用", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches && matchMedia("(hover: none)").matches && navigator.maxTouchPoints > 0)).toBe(true);
  await page.route("**/api/me", (route) => route.fulfill({ status: 401, json: { error: "未登录" } }));
  await page.goto("/account");
  const setting = page.getByRole("region", { name: "外观模式" });
  await expect(setting).toBeVisible();
  await setting.getByText("深色", { exact: true }).tap();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.setViewportSize({ width: 844, height: 390 });
  await selectTheme(page, "浅色");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await selectTheme(page, "深色");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await context.close();
});

test("合成编辑夹具在双主题下画布及实际PNG导出逐字节一致", async ({ page }, info) => {
  await page.addInitScript(() => {
    const photo = document.createElement("canvas");
    photo.width = photo.height = 384;
    const photoContext = photo.getContext("2d")!;
    photoContext.fillStyle = "#d6b8a4";
    photoContext.fillRect(0, 0, 384, 384);
    photoContext.fillStyle = "#47627a";
    photoContext.fillRect(10, 10, 80, 80);
    const texture = document.createElement("canvas");
    texture.width = 40;
    texture.height = 80;
    const textureContext = texture.getContext("2d")!;
    textureContext.fillStyle = "#ad3562";
    textureContext.fillRect(0, 0, 40, 80);
    textureContext.fillStyle = "#dfb760";
    textureContext.fillRect(15, 0, 10, 80);
    sessionStorage.setItem("theme-export-photo", photo.toDataURL("image/png"));
    sessionStorage.setItem("jiaru-editor-draft-v1", JSON.stringify({
      frames: [{ id: "theme-fixture-frame", cx: 192, cy: 192, angle: .12, nl: 80, nw: 40, assignedFinger: 0 }],
      placements: [{ id: "theme-fixture-placement", frameId: "theme-fixture-frame", textureKey: "theme-fixture/0", textureSrc: texture.toDataURL("image/png"), aspect: 2, angle: .12, baseCx: 192, baseCy: 192, baseLength: 80, baseWidth: 40, cx: 192, cy: 192, length: 80, width: 40, adjust: { lengthScale: 1, widthScale: 1, rootOffset: 0 } }],
      activeSetId: null, pinnedTextureKey: null, imageWidth: 384, imageHeight: 384, savedAt: Date.now(),
    }));
  });
  const modelRequests: string[] = [];
  page.on("request", (request) => { if (/\.onnx(?:\?|$)/.test(request.url())) modelRequests.push(request.url()); });
  await page.goto("/editor");
  await expect(page.getByText("上次编辑未保存，重新上传原图可恢复。")).toBeVisible();
  const png = await page.evaluate(() => sessionStorage.getItem("theme-export-photo")!.split(",")[1]);
  await page.locator('input[type="file"]').first().setInputFiles({ name: "theme-fixture.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await expect(page.getByText("已恢复上次编辑：1 个甲面框、1 处贴合。")).toBeVisible();
  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible();
  const exports: Buffer[] = [];
  const previews: string[] = [];
  for (const label of ["浅色", "深色"] as const) {
    await selectTheme(page, label);
    previews.push(await canvas.evaluate((element) => (element as HTMLCanvasElement).toDataURL("image/png")));
    const pendingDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    const download = await pendingDownload;
    exports.push(await readFile((await download.path())!));
    await page.screenshot({ path: info.outputPath(`editor-content-${label}.png`), fullPage: true });
    expect(await canvas.evaluate((element) => getComputedStyle(element).filter)).toBe("none");
  }
  expect(previews[0]).toBe(previews[1]);
  expect(exports[0].equals(exports[1])).toBe(true);
  expect(exports[0].length).toBeGreaterThan(500);
  expect(modelRequests).toEqual([]);
});

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [1440, 390]) {
    test(`${colorScheme} ${width}px 正式页面资源与布局`, async ({ page }, info) => {
      const failures: string[] = [];
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("response", (response) => {
        if (response.status() >= 400 && /\.(?:css|js|png|jpg|jpeg|webp|woff2)(?:\?|$)/i.test(response.url())) failures.push(`${response.status()} ${response.url()}`);
      });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      await page.route("**/api/me", (route) => route.fulfill({ status: 401, json: { error: "未登录" } }));
      for (const route of ["/", "/gallery", "/editor", "/ai-generate", "/ar-tryon", "/nail-analysis", "/login", "/account", "/privacy", "/device-benchmark"]) {
        await page.goto(route);
        await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
        await expect(page.locator("main")).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), route).toBe(true);
        expect(await page.locator("img").evaluateAll((nodes) => nodes
          .filter((node): node is HTMLImageElement => node instanceof HTMLImageElement)
          .filter((img) => img.complete && img.naturalWidth === 0).map((img) => img.src)), route).toEqual([]);
        if (process.env.JIARU_THEME_SCREENSHOTS === "1") await page.screenshot({ path: info.outputPath(`${route.slice(1) || "home"}.png`), fullPage: true });
      }
      expect(failures).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}
