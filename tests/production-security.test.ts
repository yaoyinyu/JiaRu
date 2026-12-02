import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { productionSecurityChecks } from "../scripts/check-production-security.ts";

type Environment = Record<string, string | undefined>;

// 全部为人工构造值，不读取项目环境文件或联系服务商。
const valid: Environment = {
  NODE_ENV: "production",
  JIARU_PUBLIC_ORIGIN: "https://nails.example.com",
  JIARU_TRUST_PROXY: "1",
  JWT_SECRET: "test-production-secret-0123456789",
  SMS_PROVIDER: "aliyun",
  SMS_ACCESS_KEY_ID: "test-access-id",
  SMS_ACCESS_KEY_SECRET: "test-access-secret",
  SMS_SIGN_NAME: "测试签名",
  SMS_TEMPLATE_CODE: "test-template",
};

function passed(id: string, overrides: Environment = {}): boolean {
  const check = productionSecurityChecks({ ...valid, ...overrides }).find(item => item.id === id);
  assert.ok(check, "missing check: " + id);
  return check.ok;
}

test("生产配置检查接受完整配置且保持输入原样", () => {
  const input = { ...valid };
  assert.ok(productionSecurityChecks(input).every(check => check.ok));
  assert.deepEqual(input, valid);
  assert.deepEqual(productionSecurityChecks({}).map(check => [check.id, check.ok]), [
    ["public-origin", false], ["trusted-proxy", false], ["jwt", false],
    ["sms", false], ["development-sms", true],
  ]);
});

test("生产配置检查始终要求固定HTTPS来源", () => {
  for (const origin of [
    undefined, "", "http://nails.example.com", "https://nails.example.com/path",
    "https://user:pass@nails.example.com", "https://*.example.com",
    "https://a.example.com,https://b.example.com", " https://nails.example.com",
    "https://nails.example.com?x=1", "https://nails.example.com#fragment",
  ]) {
    assert.equal(passed("public-origin", { JIARU_PUBLIC_ORIGIN: origin, NODE_ENV: "development" }), false, origin);
  }
  assert.equal(passed("public-origin", { JIARU_PUBLIC_ORIGIN: "https://nails.example.com:8443" }), true);
});

test("生产配置检查只接受显式可信代理开关", () => {
  for (const flag of [undefined, "", "0", "true", " 1", "1 "]) {
    assert.equal(passed("trusted-proxy", { JIARU_TRUST_PROXY: flag }), false);
  }
  assert.equal(passed("trusted-proxy"), true);
});

test("生产JWT检查保持现行长度合同", () => {
  for (const secret of [undefined, "", "x".repeat(15), " ".repeat(20)]) {
    assert.equal(passed("jwt", { JWT_SECRET: secret }), false);
  }
  assert.equal(passed("jwt", { JWT_SECRET: "x".repeat(16) }), true);
});

test("短信检查要求阿里云完整配置并兼容旧AccessKeyId变量", () => {
  for (const key of ["SMS_PROVIDER", "SMS_ACCESS_KEY_ID", "SMS_ACCESS_KEY_SECRET", "SMS_SIGN_NAME", "SMS_TEMPLATE_CODE"]) {
    assert.equal(passed("sms", { [key]: undefined }), false, key);
  }
  assert.equal(passed("sms", { SMS_PROVIDER: "other" }), false);
  assert.equal(passed("sms", { SMS_ACCESS_KEY_ID: undefined, SMS_ACCESS_KEY: "test-legacy-id" }), true);
  for (const key of ["SMS_ACCESS_KEY_ID", "SMS_ACCESS_KEY_SECRET", "SMS_SIGN_NAME", "SMS_TEMPLATE_CODE"]) {
    assert.equal(passed("sms", { [key]: "   " }), false, key);
  }
  for (const timeout of ["999", "30001", "invalid"]) {
    assert.equal(passed("sms", { SMS_TIMEOUT_MS: timeout }), false);
  }
});

test("生产环境拒绝开发短信开关且各检查独立", () => {
  const checks = productionSecurityChecks({ ...valid, JIARU_DEV_SMS: "1" });
  assert.equal(checks.find(check => check.id === "development-sms")?.ok, false);
  assert.ok(checks.filter(check => check.id !== "development-sms").every(check => check.ok));
  assert.equal(passed("development-sms", { JIARU_DEV_SMS: "0" }), true);
});

test("配置CLI按检查结果退出并仅输出检查说明", () => {
  const keys = [...Object.keys(valid), "SMS_ACCESS_KEY", "JIARU_DEV_SMS"];
  const clean = { ...process.env };
  for (const key of keys) delete clean[key];
  delete clean.NODE_TEST_CONTEXT;
  const cli = path.resolve("scripts/check-production-security.ts");
  const run = (values: Environment) => spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", cli], {
    env: { ...clean, ...values }, encoding: "utf8", timeout: 10_000,
  });
  const ok = run(valid);
  assert.ifError(ok.error);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).ok, true);
  const missing = run({});
  assert.ifError(missing.error);
  assert.equal(missing.status, 1, missing.stderr);
  assert.equal(JSON.parse(missing.stdout).ok, false);
  assert.ok(Array.isArray(JSON.parse(ok.stdout).pending));
  for (const value of [valid.JWT_SECRET, valid.SMS_ACCESS_KEY_ID, valid.SMS_ACCESS_KEY_SECRET, valid.SMS_TEMPLATE_CODE]) {
    assert.ok(value);
    assert.ok(!ok.stdout.includes(value));
    assert.ok(!ok.stderr.includes(value));
  }
});
