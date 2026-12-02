import assert from "node:assert/strict";
import test from "node:test";
import { secretLocations } from "../scripts/check-secrets.mjs";

test("密钥检查仅返回命中位置和类型", () => {
  const token = "sk-" + "A9".repeat(20);
  const hits = secretLocations(`ordinary\nAGNES_API_KEY=${token}\n`);
  assert.ok(hits.some(hit => hit.line === 2));
  assert.ok(!JSON.stringify(hits).includes(token));
  assert.ok(secretLocations("-----BEGIN " + "PRIVATE KEY-----").length);
});

test("环境模板与明确测试值无误报", () => {
  assert.deepEqual(secretLocations("AGNES_API_KEY=your-key-here\nSMS_ACCESS_KEY_SECRET=test-" + "0".repeat(30)), []);
  assert.deepEqual(secretLocations("AGNES_API_KEY=[已移除]"), []);
});
