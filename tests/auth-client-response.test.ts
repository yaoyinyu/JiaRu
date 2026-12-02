import assert from "node:assert/strict";
import test from "node:test";
import { AuthResponseError, readAuthResponse } from "../src/lib/auth/client-response.ts";

const HTML = "<html><title>proxy error</title><body>private-gateway-diagnostic</body></html>";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

for (const [status, message] of [
  [429, "操作过于频繁，请稍后重试"],
  [413, "请求内容过大，请检查输入后重试"],
  [502, "服务暂时不可用，请稍后重试（502）"],
  [503, "服务暂时不可用，请稍后重试（503）"],
  [504, "服务暂时不可用，请稍后重试（504）"],
] as const) {
  test("认证响应：HTML " + status + " 转为固定提示并保留HTTP状态", async () => {
    const response = new Response(HTML, { status, headers: { "Content-Type": "text/html" } });
    await assert.rejects(readAuthResponse(response), (error: unknown) => {
      assert.ok(error instanceof AuthResponseError);
      assert.equal(error.status, status);
      assert.equal(error.message, message);
      assert.doesNotMatch(error.message, /<html>|private-gateway|Unexpected token/);
      return true;
    });
    assert.equal(response.bodyUsed, true);
  });
}

test("认证响应：有效JSON业务错误原样保留，仍可按400刷新图形验证码", async () => {
  await assert.rejects(readAuthResponse(json({ error: "人机验证失败，请重试" }, 400)), (error: unknown) => {
    assert.ok(error instanceof AuthResponseError);
    assert.equal(error.status, 400);
    assert.equal(error.message, "人机验证失败，请重试");
    return true;
  });
  await assert.rejects(readAuthResponse(json({ error: "验证码错误" }, 429)), { message: "验证码错误" });
});

test("认证响应：非法JSON和错误形状使用明确提示，隐藏解析细节", async () => {
  for (const body of ["{", "", "null", "[]", '"raw-message"', '{"error":{"internal":"private"}}', '{"error":42}', '{"error":"  "}']) {
    await assert.rejects(readAuthResponse(new Response(body, { status: 400 })), { message: "请求失败（400），请稍后重试", status: 400 });
  }
});

test("认证响应：非JSON或非对象的2xx拒绝按成功处理", async () => {
  for (const body of [HTML, "", "{", "null", "[]", '"ok"']) {
    await assert.rejects(readAuthResponse(new Response(body, { status: 200 })), { message: "服务响应异常，请稍后重试", status: 200 });
  }
  await assert.rejects(readAuthResponse(new Response(null, { status: 204 })), { message: "服务响应异常，请稍后重试", status: 204 });
});

test("认证响应：有效JSON成功载荷和Cookie头保持，响应只消费一次", async () => {
  const payload = { user: { id: "synthetic", phone: "13800138000" }, isNewUser: false, sent: true };
  const response = json(payload);
  response.headers.set("Set-Cookie", "jiaru_access=synthetic; HttpOnly; SameSite=Lax");
  assert.deepEqual(await readAuthResponse(response), payload);
  assert.equal(response.headers.get("Set-Cookie"), "jiaru_access=synthetic; HttpOnly; SameSite=Lax");
  assert.equal(response.bodyUsed, true);
});

test("认证响应：响应类型声明缺失或为json子类型时仍兼容有效JSON", async () => {
  for (const contentType of [undefined, "application/problem+json", "text/plain"]) {
    const response = new Response('{"error":"验证码已失效"}', { status: 400, headers: contentType ? { "Content-Type": contentType } : {} });
    await assert.rejects(readAuthResponse(response), { message: "验证码已失效", status: 400 });
  }
});
