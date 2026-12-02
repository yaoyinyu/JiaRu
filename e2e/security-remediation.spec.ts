import { expect, test, type BrowserContext } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pngBuffer, TINY_PNG_DATA_URL } from "./helpers";

// 与 playwright.config.ts 的隔离服务器和种子密钥保持一致。
const ORIGIN = "http://127.0.0.1:3399";
const TMP_DIR = path.join(process.cwd(), ".playwright-tmp");
const SEED_JWT_SECRET = "e2e-playwright-jwt-secret-0123456789";
const JSON_HEADERS = { Origin: ORIGIN, "Content-Type": "application/json" };

async function seedExpiredAccess(context: BrowserContext): Promise<string> {
  mkdirSync(TMP_DIR, { recursive: true });
  const outPath = path.join(TMP_DIR, "security-session.json");
  execFileSync(process.execPath, [
    "--no-warnings", "--experimental-strip-types",
    path.join(process.cwd(), "e2e", "seed-auth.ts"),
    path.join(TMP_DIR, "e2e-user.db"), SEED_JWT_SECRET, outPath,
  ], { stdio: "ignore" });
  const session = JSON.parse(readFileSync(outPath, "utf8")) as {
    refreshToken: string; expiredAccess: string;
  };
  await context.addCookies([
    { name: "jiaru_access", value: session.expiredAccess, url: ORIGIN },
    { name: "jiaru_refresh", value: session.refreshToken, url: ORIGIN },
  ]);
  return session.expiredAccess;
}

test("写API接受同源与本机别名，跨源及缺少Origin明确拒绝", async ({ request }) => {
  for (const origin of [ORIGIN, "http://localhost:3399"]) {
    const response = await request.post("/api/auth/verify-code", { headers: { Origin: origin }, data: {} });
    expect(response.status()).toBe(400);
    expect(await response.json()).toEqual({ error: "缺少手机号或验证码" });
  }
  const rejectedHeaders: Array<Record<string, string>> = [{ Origin: "https://outside.example.com" }, {}];
  for (const headers of rejectedHeaders) {
    const response = await request.post("/api/auth/verify-code", { headers, data: {} });
    expect(response.status()).toBe(403);
    expect((await response.json()).error).toMatch(/Origin|来源/);
  }
});

test("真实路由对超限正文、错误类型和非法JSON保留JSON错误", async ({ request }) => {
  const tooLarge = await request.post("/api/auth/verify-code", {
    headers: JSON_HEADERS, data: Buffer.from(JSON.stringify({ padding: "x".repeat(17 * 1024) })),
  });
  expect(tooLarge.status()).toBe(413);
  expect((await tooLarge.json()).error).toContain("请求体过大");
  const unsupported = await request.post("/api/auth/verify-code", {
    headers: { Origin: ORIGIN, "Content-Type": "text/plain" }, data: "{}",
  });
  expect(unsupported.status()).toBe(415);
  const malformed = await request.post("/api/auth/verify-code", { headers: JSON_HEADERS, data: Buffer.from("{") });
  expect(malformed.status()).toBe(400);
  expect((await malformed.json()).error).toContain("合法 JSON");
});

test("未配置短信时HTTP返回503且没有开发验证码", async ({ request }) => {
  // 运行本组时显式清空 SMS_PROVIDER，覆盖 Next 自动加载的本地环境文件。
  // 无效 captcha 是额外保险：即使运行配置错误，也会在发短信前被拒绝。
  const response = await request.post("/api/auth/request-code", {
    headers: JSON_HEADERS,
    data: { phone: "13800138000", captchaId: "security-e2e-invalid", captchaAnswer: "invalid" },
  });
  expect(response.status(), "运行本组前需显式设置 SMS_PROVIDER 为空").toBe(503);
  const body = await response.json();
  expect(body).toEqual({ error: "短信服务暂不可用，请稍后重试" });
  expect(body).not.toHaveProperty("devCode");
  expect(JSON.stringify(body)).not.toMatch(/\b\d{6}\b/);
});

for (const scenario of [
  { name: "资料非法JSON", url: "/api/me", method: "PATCH", data: "{", status: 400 },
  { name: "资料超限", url: "/api/me", method: "PATCH", data: JSON.stringify({ bio: "x".repeat(512 * 1024) }), status: 413 },
  { name: "改进偏好字段错误", url: "/api/me/improvement", method: "PATCH", data: JSON.stringify({ enabled: "yes" }), status: 400 },
  { name: "补绑参数缺失", url: "/api/auth/bind-phone", method: "POST", data: "{}", status: 400 },
]) {
  test("错误响应仍保留登录续期Cookie：" + scenario.name, async ({ context }) => {
    const expiredAccess = await seedExpiredAccess(context);
    const response = await context.request.fetch(scenario.url, {
      method: scenario.method, headers: JSON_HEADERS, data: Buffer.from(scenario.data),
    });
    expect(response.status()).toBe(scenario.status);
    expect((await response.json()).error).toEqual(expect.any(String));
    const cookies = response.headersArray().filter(header => header.name.toLowerCase() === "set-cookie").map(header => header.value);
    for (const name of ["jiaru_access", "jiaru_refresh"]) {
      const cookie = cookies.find(value => value.startsWith(name + "="));
      expect(cookie).toBeDefined();
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
    }
    const stored = await context.cookies(ORIGIN);
    expect(stored.find(cookie => cookie.name === "jiaru_access")?.value).not.toBe(expiredAccess);
    const me = await context.request.get("/api/me");
    expect(me.status()).toBe(200);
    expect((await me.json()).user).toBeTruthy();
  });
}

test("CSP采用报告模式并保留WASM、Worker和图片所需来源", async ({ request }) => {
  const response = await request.get("/privacy");
  expect(response.ok()).toBeTruthy();
  const headers = response.headers();
  expect(headers["content-security-policy"]).toBeUndefined();
  const csp = headers["content-security-policy-report-only"];
  expect(csp).toContain("'wasm-unsafe-eval'");
  expect(csp).toContain("worker-src 'self' blob:");
  expect(csp).toContain("img-src 'self' data: blob: https:");
  expect(headers["x-content-type-options"]).toBe("nosniff");
});

test("隐私页说明主动生成和云端识别的数据去向", async ({ page }) => {
  await page.goto("/privacy");
  const ai = page.getByRole("heading", { name: /^AI 生图/ }).locator("..");
  await expect(ai).toContainText("点击「生成」后");
  await expect(ai).toContainText("Agnes AI 或火山方舟 Seedream");
  await expect(ai).toContainText("关闭产品改进计划后");
  const cloud = page.getByRole("heading", { name: /^自动识别与图库/ }).locator("..");
  await expect(cloud).toContainText("切换到「云端」并确认提示后");
  await expect(cloud).toContainText("当前图片及尺寸");
  await expect(page.getByRole("heading", { name: /^个性化分析推荐/ }).locator("..")).toContainText("默认不上传");
});

test("关闭改进计划后参考图先本地预览，点击生成才提交当前请求", async ({ page, context }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(String(error)));
  await context.addInitScript(expectedOrigin => {
    if (location.origin === expectedOrigin) {
      localStorage.setItem("jiaru-improvement-program", "off");
    }
  }, ORIGIN);
  const submitted: Array<{ prompt?: unknown; image?: unknown }> = [];
  // 两种引擎均在浏览器拦截，整个用例不执行真实服务商任务。
  await context.route("**/api/generate-*", async route => {
    submitted.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ imageUrl: TINY_PNG_DATA_URL }) });
  });
  await page.goto("/privacy");
  await expect(page.getByRole("checkbox", { name: "用户改进计划" })).not.toBeChecked();
  await expect(page.getByText("已关闭：停止为产品改进收集数据。", { exact: false })).toBeVisible();
  await page.goto("/ai-generate");
  await expect(page.getByText("选择图片后先在本地预览；", { exact: false })).toBeVisible();
  const reference = await pngBuffer(context, 640, 640, "#b05a7e");
  await page.setInputFiles('input[type="file"]', { name: "security-reference.png", mimeType: "image/png", buffer: reference });
  await expect(page.getByText("已添加参考图")).toBeVisible();
  await expect(page.getByAltText("手部参考图")).toHaveAttribute("src", /^data:image\//);
  expect(submitted).toHaveLength(0);
  await page.getByRole("textbox", { name: "设计描述" }).fill("安全回归用例的奶咖色美甲");
  const response = page.waitForResponse("**/api/generate-*");
  await page.getByRole("button", { name: /生成我的美甲设计/ }).click();
  await response;
  expect(submitted).toHaveLength(1);
  expect(submitted[0].prompt).toBe("安全回归用例的奶咖色美甲");
  expect(submitted[0].image).toMatch(/^data:image\//);
  expect(await page.evaluate(() => localStorage.getItem("jiaru-improvement-program"))).toBe("off");
  expect(pageErrors).toEqual([]);
});
