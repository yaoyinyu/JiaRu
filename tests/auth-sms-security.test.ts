import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { createCaptcha } from "../src/lib/auth/captcha.ts";
import { createInMemoryUserDb, createUserDb } from "../src/lib/auth/db.ts";
import { createAuthService } from "../src/lib/auth/service.ts";
import { assertIsolatedDevDb, issueOfflineDevCode } from "../src/lib/auth/offline-dev-code.ts";
import { assertSmsProviderConfigured, deliverSmsCode, hashCode, isDevSmsAllowed, sendAliyunSmsCode, signAliyunRpc, todayString } from "../src/lib/auth/sms.ts";
import { AuthError } from "../src/lib/auth/types.ts";

const PHONE = "13800138000";
const SECRET = "test-jwt-secret-at-least-16-chars";
const PROVIDER_ENV = {
  NODE_ENV: "production", SMS_PROVIDER: "aliyun",
  SMS_ACCESS_KEY_ID: "test-access-key-id", SMS_ACCESS_KEY_SECRET: "test-access-key-secret",
  SMS_SIGN_NAME: "测试签名", SMS_TEMPLATE_CODE: "SMS_TEST_ONLY",
};
const config = assertSmsProviderConfigured(PROVIDER_ENV);

function setEnv(t: TestContext, changes: Record<string, string | undefined>) {
  const env: Record<string, string | undefined> = process.env;
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, env[key]]));
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  });
}

function providerEnv(t: TestContext) {
  setEnv(t, { ...PROVIDER_ENV, SMS_TIMEOUT_MS: undefined, SMS_SECURITY_TOKEN: undefined });
}

function captcha() {
  const { id, answer } = createCaptcha();
  return { id, answer };
}

function unavailable(error: unknown) {
  return error instanceof AuthError && error.status === 503 && error.code === "sms_unavailable" &&
    error.message === "短信服务暂不可用，请稍后重试";
}

function tempRoot(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "jiaru-dev-sms-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function devEnv() {
  return { NODE_ENV: "development", JIARU_DEV_SMS: "1", JIARU_DB_PATH: ".local-dev/auth/user.db" };
}

test("开发短信默认关闭；开关与代理声明仍需严格回环 IP", () => {
  const enabled = { NODE_ENV: "development", JIARU_DEV_SMS: "1", JIARU_TRUST_PROXY: "1" };
  for (const ip of [null, undefined, "", "unknown", "localhost", "203.0.113.1", "10.0.0.1",
    "192.168.1.1", "172.16.0.1", "127.1", "127.999.0.1", "127.invalid",
    "127.0.0.1.attacker.example", "127.0.0.1,203.0.113.1", "0127.0.0.1"]) {
    assert.equal(isDevSmsAllowed(ip, enabled), false, String(ip));
  }
  assert.equal(isDevSmsAllowed("127.0.0.1", {}), false);
  assert.equal(isDevSmsAllowed("127.0.0.1", { ...enabled, JIARU_TRUST_PROXY: undefined }), false);
  assert.equal(isDevSmsAllowed("127.0.0.1", { ...enabled, NODE_ENV: "production" }), false);
  assert.equal(isDevSmsAllowed("127.0.0.1", enabled), true);
  assert.equal(isDevSmsAllowed("::1", enabled), true);
});

test("开发短信不写验证码日志；HTTP 入口只允许真实服务商且只返回 sent", async (t) => {
  setEnv(t, { NODE_ENV: "development", JIARU_DEV_SMS: "1", JIARU_TRUST_PROXY: "1", SMS_PROVIDER: undefined });
  const log = t.mock.method(console, "log", () => {});
  assert.deepEqual(await deliverSmsCode(PHONE, "123456", "127.0.0.1"), { mode: "dev" });
  assert.equal(log.mock.callCount(), 0);
  assert.throws(() => assertSmsProviderConfigured(), unavailable);
  const source = readFileSync(new URL("../src/app/api/auth/request-code/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /devCode/);
  assert.match(source, /return ok\(\{ sent: true \}\)/);
  assert.ok(source.indexOf("assertSmsProviderConfigured();") < source.indexOf("await auth.requestSmsCode("));
});

test("短信配置缺失、未知服务商与无效超时均脱敏为 503", () => {
  for (const env of [{}, { ...PROVIDER_ENV, SMS_PROVIDER: "other" },
    { ...PROVIDER_ENV, SMS_ACCESS_KEY_SECRET: "" }, { ...PROVIDER_ENV, SMS_TEMPLATE_CODE: "" },
    { ...PROVIDER_ENV, SMS_TIMEOUT_MS: "0" }, { ...PROVIDER_ENV, SMS_TIMEOUT_MS: "1000oops" },
    { ...PROVIDER_ENV, SMS_TIMEOUT_MS: "30001" }]) {
    assert.throws(() => assertSmsProviderConfigured(env), unavailable);
  }
  assert.equal(assertSmsProviderConfigured(PROVIDER_ENV).timeoutMs, 10000);
  assert.equal(assertSmsProviderConfigured({ ...PROVIDER_ENV, SMS_ACCESS_KEY_ID: undefined, SMS_ACCESS_KEY: "legacy-id" }).accessKeyId, "legacy-id");
});

test("RPC 签名固定向量覆盖排序、空格和保留字符的双重编码", () => {
  const expected = createHmac("sha1", "test-secret&")
    .update("POST&%2F&Action%3DSendSms%26SignatureNonce%3Da%2520b%2521%252A").digest("base64");
  assert.equal(signAliyunRpc({ SignatureNonce: "a b!*", Action: "SendSms" }, "test-secret"), expected);
});

test("阿里云 mock 投递保留六位代码及签名，固定 HTTPS、不跟随跳转、无 URL 代码", async () => {
  let calls = 0;
  const fakeFetch: typeof fetch = async (url, init) => {
    calls++;
    assert.equal(url, "https://dysmsapi.aliyuncs.com/");
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("Content-Type"), "application/x-www-form-urlencoded");
    const form = new URLSearchParams(String(init?.body));
    assert.equal(form.get("Action"), "SendSms");
    assert.equal(form.get("Version"), "2017-05-25");
    assert.equal(form.get("PhoneNumbers"), PHONE);
    assert.equal(form.get("TemplateParam"), '{"code":"000123"}');
    assert.equal(form.get("Timestamp"), "2026-12-02T01:02:03Z");
    assert.equal(form.get("SignatureNonce"), "test-nonce");
    assert.equal(form.get("SecurityToken"), "test-sts-token");
    assert.equal(form.get("AccessKeySecret"), null);
    const signature = form.get("Signature");
    form.delete("Signature");
    assert.equal(signature, signAliyunRpc(Object.fromEntries(form), config.accessKeySecret));
    return Response.json({ Code: "OK", BizId: "test-biz-id" });
  };
  await sendAliyunSmsCode(PHONE, "000123", { ...config, securityToken: "test-sts-token" }, {
    fetch: fakeFetch, now: () => new Date("2026-12-02T01:02:03.456Z"), nonce: () => "test-nonce",
  });
  assert.equal(calls, 1);
});

test("供应商错误、非 JSON、网络异常均脱敏且不自动重试", async () => {
  for (const response of [() => new Response("sensitive-upstream-error", { status: 500 }),
    () => new Response("not-json"), () => Response.json({ Code: "DENIED", Message: "test-access-key-secret" }),
    () => { throw new Error("test-access-key-secret code=123456"); }]) {
    let calls = 0;
    await assert.rejects(() => sendAliyunSmsCode(PHONE, "123456", config, {
      fetch: async () => { calls++; return response(); },
    }), unavailable);
    assert.equal(calls, 1);
  }
});

test("投递超时主动中止，覆盖供应商无响应且不重试", async () => {
  let signal: AbortSignal | null | undefined;
  let calls = 0;
  const fakeFetch: typeof fetch = async (_url, init) => {
    calls++; signal = init?.signal;
    return await new Promise<Response>(() => {});
  };
  await assert.rejects(() => sendAliyunSmsCode(PHONE, "123456", { ...config, timeoutMs: 20 }, { fetch: fakeFetch }), unavailable);
  assert.equal(signal?.aborted, true);
  assert.equal(calls, 1);
});

test("正常 mock 短信可完成首次注册和会话登录，HTTP 服务合同无开发码", async (t) => {
  providerEnv(t);
  let code = "";
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    code = JSON.parse(new URLSearchParams(String(init.body)).get("TemplateParam")!).code;
    return Response.json({ Code: "OK" });
  });
  const db = createInMemoryUserDb();
  t.after(() => db.close());
  const auth = createAuthService(db, { jwtSecret: SECRET });
  assert.deepEqual(await auth.requestSmsCode(PHONE, captcha()), { devCode: null });
  assert.match(code, /^\d{6}$/);
  assert.equal(db.getLatestCode(PHONE, "login")?.code_hash, hashCode(code));
  const result = await auth.phoneCodeLoginOrRegister(PHONE, code, {});
  assert.equal(result.isNewUser, true);
  assert.equal(auth.resolveAccessToken(result.tokens.accessToken)?.phone, PHONE);
  await assert.rejects(() => auth.phoneCodeLoginOrRegister(PHONE, code, {}), (err: unknown) => err instanceof AuthError && err.status === 401);
});

test("微信用户补绑手机号继续使用同一短信链路且保留现有会话", async (t) => {
  providerEnv(t);
  let code = "";
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    code = JSON.parse(new URLSearchParams(String(init.body)).get("TemplateParam")!).code;
    return Response.json({ Code: "OK" });
  });
  const db = createInMemoryUserDb();
  t.after(() => db.close());
  const auth = createAuthService(db, { jwtSecret: SECRET });
  const { user, tokens } = auth.wechatLoginOrRegister("openid-mock-bind-test", {});
  await auth.requestSmsCode(PHONE, captcha());
  await auth.bindPhone(user.id, PHONE, code);
  assert.equal(auth.resolveAccessToken(tokens.accessToken)?.phone, PHONE);
  assert.equal(db.getUserByIdentity("phone", PHONE)?.id, user.id);
});

test("等待供应商期间的并发发码按号码原子节流", async (t) => {
  providerEnv(t);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; await pending; return Response.json({ Code: "OK" }); });
  const db = createInMemoryUserDb();
  t.after(() => db.close());
  const auth = createAuthService(db, { jwtSecret: SECRET });
  const first = auth.requestSmsCode(PHONE, captcha());
  try {
    await assert.rejects(() => auth.requestSmsCode(PHONE, captcha()), (err: unknown) => err instanceof AuthError && err.code === "code_throttled");
    assert.equal(calls, 1);
    assert.equal(db.countCodesToday(PHONE, todayString(Date.now())), 1);
  } finally { release(); }
  await first;
});

test("投递失败仍保留冷却及每日计数，收到的失败码作废", async (t) => {
  providerEnv(t);
  let code = "";
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    code = JSON.parse(new URLSearchParams(String(init.body)).get("TemplateParam")!).code;
    throw new Error("sensitive-vendor-response");
  });
  const db = createInMemoryUserDb();
  t.after(() => db.close());
  const auth = createAuthService(db, { jwtSecret: SECRET });
  await assert.rejects(() => auth.requestSmsCode(PHONE, captcha()), unavailable);
  assert.equal(db.countCodesToday(PHONE, todayString(Date.now())), 1);
  assert.notEqual(db.getLatestCode(PHONE, "login")?.consumed_at, null);
  await assert.rejects(() => auth.phoneCodeLoginOrRegister(PHONE, code, {}), (err: unknown) => err instanceof AuthError && err.status === 401);
  await assert.rejects(() => auth.requestSmsCode(PHONE, captcha()), (err: unknown) => err instanceof AuthError && err.code === "code_throttled");
});

test("累计十次供应商失败后仍遵守每日上限", async (t) => {
  providerEnv(t);
  let now = new Date(2026, 11, 2, 12).getTime();
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; throw new Error("mock failure"); });
  const db = createInMemoryUserDb();
  t.after(() => db.close());
  const auth = createAuthService(db, { jwtSecret: SECRET });
  for (let i = 0; i < 10; i++) {
    await assert.rejects(() => auth.requestSmsCode(PHONE, captcha()), unavailable);
    now += 61000;
  }
  await assert.rejects(() => auth.requestSmsCode(PHONE, captcha()), (err: unknown) => err instanceof AuthError && err.code === "code_daily_limit");
  assert.equal(calls, 10);
  assert.equal(db.countCodesToday(PHONE, todayString(now)), 10);
});

test("离线发码拒绝生产、缺少开关、默认库、路径越界和 Web 库不一致", (t) => {
  const cwd = tempRoot(t);
  const selected = ".local-dev/auth/user.db";
  for (const [dbPath, env] of [[selected, { ...devEnv(), NODE_ENV: "production" }],
    [selected, { ...devEnv(), JIARU_DEV_SMS: undefined }], ["data/jiaru-user.db", devEnv()],
    ["../user.db", devEnv()], [selected, { ...devEnv(), JIARU_DB_PATH: "data/jiaru-user.db" }]] as const) {
    assert.throws(() => issueOfflineDevCode(PHONE, dbPath, { cwd, env }), /隔离开发库/);
  }
  assert.equal(existsSync(path.join(cwd, "data")), false);
  assert.equal(existsSync(path.join(cwd, ".local-dev")), false);
});

test("离线工具与 Web 共用显式隔离库，可登录并保留节流", async (t) => {
  const cwd = tempRoot(t);
  const env = devEnv();
  const first = issueOfflineDevCode(PHONE, env.JIARU_DB_PATH, { cwd, env });
  const db = createUserDb(path.join(cwd, env.JIARU_DB_PATH));
  try {
    const row = db.getLatestCode(PHONE, "login")!;
    assert.equal(row.code_hash, hashCode(first.code));
    assert.equal(row.expires_at, first.expiresAt);
    assert.throws(() => issueOfflineDevCode(PHONE, env.JIARU_DB_PATH, { cwd, env }), (err: unknown) => err instanceof AuthError && err.status === 429);
    const auth = createAuthService(db, { jwtSecret: SECRET });
    const result = await auth.phoneCodeLoginOrRegister(PHONE, first.code, {});
    assert.equal(result.user.phone, PHONE);
  } finally { db.close(); }
});

test("离线工具拒绝目录 junction、数据库及 SQLite 旁路文件的硬链接", (t) => {
  const cwd = tempRoot(t);
  const outside = path.join(cwd, "outside");
  mkdirSync(outside);
  mkdirSync(path.join(cwd, ".local-dev"));
  symlinkSync(outside, path.join(cwd, ".local-dev", "auth"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => assertIsolatedDevDb(devEnv().JIARU_DB_PATH, cwd, devEnv()), /隔离开发库/);
  rmSync(path.join(cwd, ".local-dev", "auth"));
  mkdirSync(path.join(cwd, ".local-dev", "auth"));
  const original = path.join(outside, "real-user.db");
  createUserDb(original).close();
  const selected = path.join(cwd, devEnv().JIARU_DB_PATH);
  linkSync(original, selected);
  assert.throws(() => assertIsolatedDevDb(selected, cwd, devEnv()), /隔离开发库/);
  rmSync(selected);
  linkSync(original, `${selected}-wal`);
  assert.throws(() => assertIsolatedDevDb(selected, cwd, devEnv()), /隔离开发库/);
});

test("CLI 仅将开发码输出当前终端，生产调用拒绝且无验证码输出", (t) => {
  const cwd = tempRoot(t);
  const script = fileURLToPath(new URL("../scripts/issue-dev-auth-code.ts", import.meta.url));
  const settings = devEnv();
  const env: Record<string, string | undefined> = { ...process.env, ...settings };
  delete env.NODE_TEST_CONTEXT;
  const args = ["--no-warnings", "--experimental-strip-types", script, "--phone", PHONE, "--db", settings.JIARU_DB_PATH];
  const success = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8" });
  assert.equal(success.status, 0, success.stderr);
  assert.equal(success.stderr, "");
  const result = JSON.parse(success.stdout);
  assert.equal(result.phone, PHONE);
  assert.match(result.code, /^\d{6}$/);
  const denied = spawnSync(process.execPath, args, { cwd, env: { ...env, NODE_ENV: "production" }, encoding: "utf8" });
  assert.equal(denied.status, 1);
  assert.equal(denied.stdout, "");
  assert.match(denied.stderr, /隔离开发库/);
});
