import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { pngBuffer } from "./helpers";

type Backend = "ark" | "cloud-matte" | "local";
interface CapturedWrite {
  pathname: string;
  method: string;
  contentType: string;
  body: unknown;
}

const ENDPOINTS: Record<Backend, string> = {
  ark: "/api/nail-detect-ark",
  "cloud-matte": "/api/nail-matte-cloud",
  local: "/api/nail-matte",
};
const CLOUD_CONSENT = "jiaru.nail-detect-cloud-consent.v1";
const LOCAL_CONSENT = "jiaru.nail-matte.notice.v1";

// 拦截覆盖整个上下文，阻止识别、改进收集及其他写请求落到真实服务。
test.use({ serviceWorkers: "block" });

async function preparePrivacyContract(
  context: BrowserContext,
  page: Page,
  baseURL: string | undefined,
  backend: Backend
) {
  if (!baseURL) throw new Error("隐私网络验收需要配置本地 baseURL");
  const origin = new URL(baseURL).origin;
  const writes: CapturedWrite[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(String(error)));
  await context.addInitScript(({ origin, cloudKey, localKey }) => {
    // pngBuffer 的 about:blank 辅助页没有可用的 localStorage。
    if (location.origin !== origin) return;
    localStorage.setItem("jiaru-improvement-program", "off");
    localStorage.removeItem(cloudKey);
    localStorage.removeItem(localKey);
  }, { origin, cloudKey: CLOUD_CONSENT, localKey: LOCAL_CONSENT });

  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!/^https?:$/.test(url.protocol)) return route.continue();
    const method = request.method();
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
      let body: unknown;
      try { body = request.postDataJSON(); } catch { body = request.postData(); }
      writes.push({
        pathname: url.origin === origin ? url.pathname : url.origin + url.pathname,
        method,
        contentType: request.headers()["content-type"] ?? "",
        body,
      });
      const expected = url.origin === origin && url.pathname === ENDPOINTS[backend];
      return route.fulfill({
        status: expected ? 200 : 503,
        contentType: "application/json",
        body: JSON.stringify(expected
          ? backend === "ark"
            ? { boxes: [], model: "privacy-mock", elapsedMs: 1 }
            : { width: 1600, height: 800, instances: [], omittedInstances: 0, model: "privacy-mock", quant: "none", elapsedMs: 1 }
          : { error: "隐私验收已拦截未约定的写请求" }),
      });
    }
    // 禁止访问外部资源和供应商；本地识别仍可走现有降级或用户跳过。
    if (url.origin !== origin) return route.abort("blockedbyclient");
    if (Object.values(ENDPOINTS).includes(url.pathname)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(url.pathname === ENDPOINTS.local
          ? { enabled: true, ready: true, busy: false, backend: "candidate" }
          : { enabled: url.pathname === ENDPOINTS[backend] }),
      });
    }
    if (url.pathname === "/api/me") {
      return route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"未登录"}' });
    }
    return route.continue();
  });

  await page.goto("/privacy");
  await expect(page.getByRole("checkbox", { name: "用户改进计划" })).not.toBeChecked();
  return { writes, pageErrors };
}

async function uploadAndSettle(page: Page, buffer: Buffer, name: string, height: number) {
  await page.setInputFiles('input[type="file"]', { name, mimeType: "image/png", buffer });
  await expect(page.locator("canvas")).toHaveJSProperty("width", 400);
  await expect(page.locator("canvas")).toHaveJSProperty("height", height);
  const skip = page.getByRole("button", { name: "跳过", exact: true });
  if (await skip.isVisible()) await skip.click();
  await expect(page.getByText("正在识别甲面…", { exact: true })).toBeHidden({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "识别甲面", exact: true })).toBeEnabled();
}

async function useCurrentPhoto(context: BrowserContext, page: Page) {
  const oldPhoto = await pngBuffer(context, 640, 480, "#d24c63");
  const currentPhoto = await pngBuffer(context, 2000, 1000, "#3d86c9");
  await page.goto("/editor");
  await uploadAndSettle(page, oldPhoto, "old-red-photo.png", 300);
  await page.getByRole("button", { name: "更换照片", exact: true }).click();
  const confirmChange = page.getByRole("button", { name: /^确认更换（/ });
  if (await confirmChange.isVisible()) await confirmChange.click();
  await uploadAndSettle(page, currentPhoto, "current-blue-photo.png", 200);
}

async function expectCurrentPhotoPayload(page: Page, write: CapturedWrite, backend: Backend) {
  expect(write.pathname).toBe(ENDPOINTS[backend]);
  expect(write.method).toBe("POST");
  expect(write.contentType).toMatch(/^application\/json(?:;|$)/);
  expect(write.body).toBeTruthy();
  const body = write.body as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(backend === "ark"
    ? ["height", "image", "width"]
    : ["image", "query", "task"]);
  if (backend === "ark") {
    expect(body.width).toBe(1600);
    expect(body.height).toBe(800);
  } else {
    expect(body.task).toBe("matting");
    expect(body.query).toBe("nails");
  }
  expect(body.image).toEqual(expect.any(String));
  expect(body.image).toMatch(/^data:image\/jpeg;base64,/);
  const image = await page.evaluate(async dataUrl => {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("测试图片解码缺少2D上下文");
    ctx.drawImage(img, 0, 0);
    return {
      width: img.naturalWidth, height: img.naturalHeight,
      rgba: Array.from(ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data),
    };
  }, body.image as string);
  expect([image.width, image.height]).toEqual([1600, 800]);
  // JPEG 有量化误差；蓝色像素及新尺寸共同排除旧红图或其他页面图片。
  for (const [index, channel] of [61, 134, 201].entries()) {
    expect(Math.abs(image.rgba[index] - channel)).toBeLessThanOrEqual(4);
  }
  expect(image.rgba[3]).toBe(255);
  expect(await page.evaluate(() => localStorage.getItem("jiaru-improvement-program"))).toBe("off");
}

for (const backend of ["ark", "cloud-matte"] as const) {
  test(`隐私网络合同：${backend}未确认及取消0上传，确认后只发送当前图和约定参数`, async ({ page, context, baseURL }) => {
    const { writes, pageErrors } = await preparePrivacyContract(context, page, baseURL, backend);
    await useCurrentPhoto(context, page);
    expect(writes).toEqual([]);
    const modes = page.getByRole("group", { name: "识别模式", exact: true });
    await expect(modes.getByRole("button", { name: "本地", exact: true })).toHaveAttribute("aria-pressed", "true");
    await modes.getByRole("button", { name: "云端", exact: true }).click();
    const notice = page.getByRole("dialog", { name: "云端识别隐私说明", exact: true });
    await expect(notice).toBeVisible();
    expect(writes).toEqual([]);
    await notice.getByRole("button", { name: "取消", exact: true }).click();
    await expect(notice).toBeHidden();
    expect(writes).toEqual([]);
    expect(await page.evaluate(key => localStorage.getItem(key), CLOUD_CONSENT)).toBeNull();
    await modes.getByRole("button", { name: "云端", exact: true }).click();
    await notice.getByRole("button", { name: "同意并使用云端识别", exact: true }).click();
    await expect(page.getByText("云端未识别到甲面，已保留当前结果；可切换本地或手动添加。", { exact: true })).toBeVisible();
    await expect(modes.getByRole("button", { name: "云端", exact: true })).toBeEnabled();
    expect(writes).toHaveLength(1);
    await expectCurrentPhotoPayload(page, writes[0], backend);
    expect(await page.evaluate(key => localStorage.getItem(key), CLOUD_CONSENT)).toBe("1");
    expect(await page.evaluate(key => localStorage.getItem(key), LOCAL_CONSENT)).toBeNull();
    expect(writes).toHaveLength(1);
    expect(pageErrors).toEqual([]);
  });
}

test("隐私网络合同：本机抠图未确认及取消0上传，确认后只发送当前图和约定参数", async ({ page, context, baseURL }) => {
  const { writes, pageErrors } = await preparePrivacyContract(context, page, baseURL, "local");
  await useCurrentPhoto(context, page);
  expect(writes).toEqual([]);
  const panel = page.getByRole("button", { name: /精细抠图（本机）/ }).locator("..");
  const identify = panel.getByRole("button", { name: "识别甲面", exact: true });
  await identify.click();
  await expect(panel.getByText("图片会发送到本机抠图服务处理，仅用于本次轮廓提取，不转发第三方、不写入训练数据。")).toBeVisible();
  expect(writes).toEqual([]);
  await panel.getByRole("button", { name: "取消", exact: true }).click();
  await expect(panel.getByRole("button", { name: "同意并识别", exact: true })).toBeHidden();
  expect(writes).toEqual([]);
  expect(await page.evaluate(key => localStorage.getItem(key), LOCAL_CONSENT)).toBeNull();
  await identify.click();
  await panel.getByRole("button", { name: "同意并识别", exact: true }).click();
  await expect(panel.getByText("未返回可用甲面，已保留当前结果。", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  await expectCurrentPhotoPayload(page, writes[0], "local");
  expect(await page.evaluate(key => localStorage.getItem(key), LOCAL_CONSENT)).toBe("1");
  expect(await page.evaluate(key => localStorage.getItem(key), CLOUD_CONSENT)).toBeNull();
  expect(writes).toHaveLength(1);
  expect(pageErrors).toEqual([]);
});
