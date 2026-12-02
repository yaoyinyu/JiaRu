import { expect, test, type Page } from "@playwright/test";

const RATE_LIMIT = "操作过于频繁，请稍后重试";
// 真实Nginx容量与认证限流响应；SHA-256 413d294fad14524bf94e764b33ff0f327682549408545171fcf9240189c154ae
const HTML = "<html>\r\n<head><title>429 Too Many Requests</title></head>\r\n<body>\r\n<center><h1>429 Too Many Requests</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n";
const CAPTCHA = { id: "synthetic-captcha", dataUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='48'%3E%3C/svg%3E" };
const account = () => ({
  user: { id: "synthetic-user", nickname: "测试账号", phone: null as string | null, email: null, avatar: null, bio: "", contact: "", contactType: "wechat", ageGroup: null, status: "active", createdAt: 1700000000000 },
  identities: [{ provider: "wechat", identifier: "synthetic-wechat", lastUsedAt: 1700000000000 }, { provider: "email", identifier: "synthetic@example.invalid", lastUsedAt: 1700000000000 }],
  consent: { improvementEnabled: false, agreementVersion: null },
});
type Reply = { status: number; body: unknown; contentType?: string; headers?: Record<string, string> };

async function mockAuth(page: Page) {
  const replies = new Map<string, Reply>();
  const calls: Array<{ path: string; navigation: boolean; body: unknown }> = [];
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(String(error)));
  await page.context().route("**/*", async route => {
    const url = new URL(route.request().url());
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    calls.push({ path: url.pathname, navigation: route.request().isNavigationRequest(), body: route.request().postDataJSON() });
    const reply = replies.get(url.pathname) ?? (url.pathname === "/api/me" ? { status: 200, body: { user: account() } }
      : url.pathname.endsWith("/status") ? { status: 200, body: { configured: true } }
        : url.pathname === "/api/auth/captcha" ? { status: 200, body: CAPTCHA } : { status: 200, body: { sent: true } });
    await route.fulfill({ status: reply.status, contentType: reply.contentType ?? "application/json", body: typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body), headers: reply.headers });
  });
  return { replies, calls, errors };
}

async function openLogin(page: Page) {
  await page.goto("/login");
  await page.getByLabel("手机号", { exact: true }).fill("13800138000");
  await page.getByLabel("验证码", { exact: true }).fill("123456");
}

async function readyCaptcha(page: Page) {
  await page.getByRole("button", { name: "获取验证码", exact: true }).click();
  await expect(page.getByAltText("人机验证码")).toBeVisible();
  await page.getByPlaceholder("输入字符").fill("ABCD");
}

async function safeNotice(page: Page, message: string) {
  await test.info().attach("visible-page-text", { body: await page.locator("body").innerText(), contentType: "text/plain" });
  await expect(page.getByText(message, { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("429 Too Many Requests");
  await expect(page.locator("body")).not.toContainText("Unexpected token");
}

test("登录验码HTML429显示清晰提示并保留重试输入", async ({ page }) => {
  const mock = await mockAuth(page);
  mock.replies.set("/api/auth/verify-code", { status: 429, contentType: "text/html", body: HTML });
  await openLogin(page);
  await page.getByRole("button", { name: "手机号登录 / 注册", exact: true }).click();
  await safeNotice(page, RATE_LIMIT);
  await expect(page.getByLabel("手机号", { exact: true })).toHaveValue("13800138000");
  await expect(page.getByLabel("验证码", { exact: true })).toHaveValue("123456");
  await expect(page.getByRole("button", { name: "手机号登录 / 注册", exact: true })).toBeEnabled();
  expect(mock.errors).toEqual([]);
});

test("原JSON错误保留服务端字段提示", async ({ page }) => {
  const mock = await mockAuth(page);
  mock.replies.set("/api/auth/verify-code", { status: 400, body: { error: "验证码错误，请重新输入" } });
  await openLogin(page);
  await page.getByRole("button", { name: "手机号登录 / 注册", exact: true }).click();
  await safeNotice(page, "验证码错误，请重新输入");
  expect(mock.errors).toEqual([]);
});

test("登录图形验证码HTML503后可重试正常加载", async ({ page }) => {
  const mock = await mockAuth(page);
  mock.replies.set("/api/auth/captcha", { status: 503, contentType: "text/html", body: HTML });
  await openLogin(page);
  await page.getByRole("button", { name: "获取验证码", exact: true }).click();
  await safeNotice(page, "服务暂时不可用，请稍后重试（503）");
  mock.replies.delete("/api/auth/captcha");
  await readyCaptcha(page);
  expect(mock.errors).toEqual([]);
});

test("登录发码429保留图形输入，JSON人机验证错误刷新，成功后冷却", async ({ page }) => {
  const mock = await mockAuth(page);
  await openLogin(page); await readyCaptcha(page);
  const button = page.getByRole("button", { name: "获取验证码", exact: true });
  mock.replies.set("/api/auth/request-code", { status: 429, contentType: "text/html", body: HTML });
  await button.click(); await safeNotice(page, RATE_LIMIT);
  await expect(page.getByPlaceholder("输入字符")).toHaveValue("ABCD");
  await expect(button).toBeEnabled();
  mock.replies.set("/api/auth/request-code", { status: 400, body: { error: "人机验证失败，请重试" } });
  await button.click(); await safeNotice(page, "人机验证失败，请重试");
  await expect(page.getByPlaceholder("输入字符")).toHaveValue("");
  expect(mock.calls.filter(call => call.path === "/api/auth/captcha")).toHaveLength(2);
  mock.replies.set("/api/auth/request-code", { status: 200, body: { sent: true } });
  await page.getByPlaceholder("输入字符").fill("EFGH"); await button.click();
  await expect(page.getByRole("button", { name: /^[0-9]+s$/ })).toBeDisabled();
  await expect(page.getByAltText("人机验证码")).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

test("登录成功保留Cookie处理和账号跳转", async ({ page, context }) => {
  const mock = await mockAuth(page);
  await context.addCookies([{ name: "jiaru_refresh", value: "synthetic-refresh", url: test.info().project.use.baseURL as string, httpOnly: true, sameSite: "Lax" }]);
  mock.replies.set("/api/auth/verify-code", { status: 200, body: { user: account(), isNewUser: false }, headers: { "Set-Cookie": "jiaru_access=synthetic-access; Path=/; HttpOnly; SameSite=Lax" } });
  await openLogin(page); await page.getByRole("button", { name: "手机号登录 / 注册", exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === "/account");
  await expect(page.getByRole("heading", { name: "账号中心", exact: true })).toBeVisible();
  const cookies = await context.cookies();
  expect(cookies.find(cookie => cookie.name === "jiaru_access")).toMatchObject({ value: "synthetic-access", httpOnly: true, sameSite: "Lax" });
  expect(cookies.find(cookie => cookie.name === "jiaru_refresh")?.value).toBe("synthetic-refresh");
  expect(mock.errors).toEqual([]);
});

test("微信状态HTML429安全禁用，正常配置仍整页OAuth跳转", async ({ page }) => {
  const mock = await mockAuth(page);
  mock.replies.set("/api/auth/oauth/wechat/status", { status: 429, contentType: "text/html", body: HTML });
  await openLogin(page); await expect(page.getByRole("button", { name: "微信登录（未配置）" })).toBeDisabled();
  mock.replies.delete("/api/auth/oauth/wechat/status");
  mock.replies.set("/api/auth/oauth/wechat", { status: 302, body: "", headers: { Location: "/login?error=wechat_canceled" } });
  await page.reload(); await page.getByRole("button", { name: "微信扫码登录", exact: true }).click();
  await expect(page).toHaveURL(/error=wechat_canceled/);
  await expect(page.getByText("已取消微信登录", { exact: true })).toBeVisible();
  expect(mock.calls.find(call => call.path === "/api/auth/oauth/wechat")?.navigation).toBe(true);
  expect(mock.errors).toEqual([]);
});

test("账号补绑图形验证码HTML429和发码HTML413安全提示并保留正常冷却", async ({ page }) => {
  const mock = await mockAuth(page);
  mock.replies.set("/api/auth/captcha", { status: 429, contentType: "text/html", body: HTML });
  await page.goto("/account"); await page.getByPlaceholder("11 位手机号").fill("13800138000");
  await page.getByRole("button", { name: "获取验证码", exact: true }).click(); await safeNotice(page, RATE_LIMIT);
  mock.replies.delete("/api/auth/captcha"); await readyCaptcha(page);
  mock.replies.set("/api/auth/request-code", { status: 413, contentType: "text/html", body: HTML });
  await page.getByRole("button", { name: "获取验证码", exact: true }).click(); await safeNotice(page, "请求内容过大，请检查输入后重试");
  await expect(page.getByPlaceholder("输入字符")).toHaveValue("ABCD");
  mock.replies.set("/api/auth/request-code", { status: 400, body: { error: "人机验证失败，请重试" } });
  await page.getByRole("button", { name: "获取验证码", exact: true }).click();
  await safeNotice(page, "人机验证失败，请重试");
  await expect(page.getByPlaceholder("输入字符")).toHaveValue("");
  expect(mock.calls.filter(call => call.path === "/api/auth/captcha")).toHaveLength(3);
  await page.getByPlaceholder("输入字符").fill("EFGH");
  mock.replies.set("/api/auth/request-code", { status: 200, body: { sent: true } });
  await page.getByRole("button", { name: "获取验证码", exact: true }).click();
  await expect(page.getByRole("button", { name: /^[0-9]+s$/ })).toBeDisabled();
  expect(mock.errors).toEqual([]);
});

test("账号补绑HTML429后JSON错误及成功更新账号资料", async ({ page }) => {
  const mock = await mockAuth(page); await page.goto("/account");
  await page.getByPlaceholder("11 位手机号").fill("13800138000"); await page.getByPlaceholder("6 位验证码").fill("123456");
  mock.replies.set("/api/auth/bind-phone", { status: 429, contentType: "text/html", body: HTML });
  await page.getByRole("button", { name: "确认绑定", exact: true }).click(); await safeNotice(page, RATE_LIMIT);
  await expect(page.getByRole("button", { name: "确认绑定", exact: true })).toBeEnabled();
  mock.replies.set("/api/auth/bind-phone", { status: 400, body: { error: "验证码错误" } });
  await page.getByRole("button", { name: "确认绑定", exact: true }).click(); await safeNotice(page, "验证码错误");
  const updated = account(); updated.user.phone = "13800138000";
  mock.replies.set("/api/auth/bind-phone", { status: 200, body: { user: updated } });
  await page.getByRole("button", { name: "确认绑定", exact: true }).click(); await safeNotice(page, "手机号绑定成功");
  await expect(page.getByRole("heading", { name: "绑定手机号", exact: true })).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

test("账号解绑HTML502保留登录方式，JSON成功仍可更新", async ({ page }) => {
  const mock = await mockAuth(page); page.on("dialog", dialog => dialog.accept()); await page.goto("/account");
  mock.replies.set("/api/me/identities/wechat", { status: 502, contentType: "text/html", body: HTML });
  await page.getByRole("button", { name: "解绑", exact: true }).first().click(); await safeNotice(page, "服务暂时不可用，请稍后重试（502）");
  await expect(page.getByRole("button", { name: "解绑", exact: true })).toHaveCount(2);
  mock.replies.set("/api/me/identities/wechat", { status: 200, body: { identities: account().identities.slice(1) } });
  await page.getByRole("button", { name: "解绑", exact: true }).first().click(); await safeNotice(page, "已解绑");
  await expect(page.getByRole("button", { name: "解绑", exact: true })).toHaveCount(1);
  expect(mock.errors).toEqual([]);
});


test("登录验码非JSON成功响应保持原页并给出重试提示", async ({ page }) => {
  const mock = await mockAuth(page);
  mock.replies.set("/api/auth/verify-code", { status: 200, contentType: "text/html", body: HTML });
  await openLogin(page);
  await page.getByRole("button", { name: "手机号登录 / 注册", exact: true }).click();
  await safeNotice(page, "服务响应异常，请稍后重试");
  await expect(page).toHaveURL(url => url.pathname === "/login");
  expect(mock.errors).toEqual([]);
});

test("账号加载HTML503可原地重试，401仍显示登录入口", async ({ page }) => {
  const mock = await mockAuth(page);
  mock.replies.set("/api/me", { status: 503, contentType: "text/html", body: HTML });
  await page.goto("/account");
  await safeNotice(page, "服务暂时不可用，请稍后重试（503）");
  mock.replies.delete("/api/me");
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(page.getByRole("heading", { name: "账号信息", exact: true })).toBeVisible();
  mock.replies.set("/api/me", { status: 401, body: { error: "请先登录" } });
  await page.reload();
  await expect(page.getByRole("link", { name: "去登录 / 注册", exact: true })).toBeVisible();
  expect(mock.errors).toEqual([]);
});
