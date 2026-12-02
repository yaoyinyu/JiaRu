import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  AI_REQUEST_BODY_MAX_BYTES,
  RequestBodyError,
  createRequestBodyGuard,
  readJsonObject,
  requestBodyErrorDetails,
} from "../src/lib/request-body.ts";

const encoder = new TextEncoder();

function request(chunks: Uint8Array[], headers: Record<string, string> = {}) {
  return {
    headers: new Headers({ "content-type": "application/json", ...headers }),
    signal: new AbortController().signal,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
  };
}

function options(maxBytes = 128) {
  return { maxBytes, scope: "test", guard: createRequestBodyGuard() };
}

function status(expected: number) {
  return (error: unknown) => error instanceof RequestBodyError && error.status === expected;
}

test("受限 JSON 支持缺少长度头的分块请求、UTF-8 和精确字节边界", async () => {
  const bytes = encoder.encode(JSON.stringify({ prompt: "甲" }));
  const result = await readJsonObject(request([bytes.slice(0, 12), bytes.slice(12)]), options(bytes.length));
  assert.deepEqual(result, { prompt: "甲" });
  await assert.rejects(readJsonObject(request([bytes]), options(bytes.length - 1)), status(413));
});

test("声明超限在读取前拒绝，声明小于实际和分块超限均拒绝", async () => {
  const huge = request([], { "content-length": "129" });
  huge.body.getReader = () => { throw new Error("不应读取"); };
  await assert.rejects(readJsonObject(huge, options()), status(413));
  await assert.rejects(readJsonObject(request([encoder.encode("{}")], { "content-length": "1" }), options()), status(400));
  await assert.rejects(readJsonObject(request([encoder.encode('{"a":"'), encoder.encode('1234567890"}')]), options(12)), status(413));
});

test("非法长度、压缩、媒体类型、UTF-8 和非对象 JSON 被明确拒绝", async () => {
  await assert.rejects(readJsonObject(request([], { "content-length": "1e3" }), options()), status(400));
  await assert.rejects(readJsonObject(request([], { "content-encoding": "gzip" }), options()), status(415));
  await assert.rejects(readJsonObject(request([], { "content-type": "text/plain" }), options()), status(415));
  await assert.rejects(readJsonObject(request([new Uint8Array([0xff])]), options()), status(400));
  for (const body of ["null", "[]", "1", "", "{"]) {
    await assert.rejects(readJsonObject(request([encoder.encode(body)]), options()), status(400));
  }
  assert.deepEqual(await readJsonObject(request([encoder.encode("{}")], { "content-type": "application/problem+json" }), options()), {});
});

test("900 万字符参考图加最大中文提示词继续通过正文限制", async () => {
  const prefix = "data:image/png;base64,";
  const image = prefix + "A".repeat(9_000_000 - prefix.length);
  const bytes = encoder.encode(JSON.stringify({ image, prompt: "甲".repeat(520), ratio: "1:1", size: "4K" }));
  assert.ok(bytes.length <= AI_REQUEST_BODY_MAX_BYTES);
  const result = await readJsonObject(request([bytes]), options(AI_REQUEST_BODY_MAX_BYTES));
  assert.equal((result.image as string).length, 9_000_000);
});

test("读取超时且底层 cancel 不结束时仍返回，并回收入口并发", async () => {
  const guard = createRequestBodyGuard({ maxConcurrent: 1 });
  const slow = request([]);
  slow.body = new ReadableStream({ cancel() { return new Promise<void>(() => {}); } });
  await assert.rejects(readJsonObject(slow, { ...options(), guard, timeoutMs: 10 }), status(408));
  assert.deepEqual(await readJsonObject(request([encoder.encode("{}")]), { ...options(), guard }), {});
});

test("请求中断、取流失败和语法错误都回收入口并发", async () => {
  const guard = createRequestBodyGuard({ maxConcurrent: 1 });
  const controller = new AbortController();
  const pending = request([]);
  pending.body = new ReadableStream();
  pending.signal = controller.signal;
  const reading = readJsonObject(pending, { ...options(), guard });
  controller.abort();
  await assert.rejects(reading, status(408));
  const broken = request([]);
  broken.body.getReader = () => { throw new Error("locked"); };
  await assert.rejects(readJsonObject(broken, { ...options(), guard }), status(400));
  await assert.rejects(readJsonObject(request([encoder.encode("{")]), { ...options(), guard }), status(400));
  assert.deepEqual(await readJsonObject(request([encoder.encode("{}")]), { ...options(), guard }), {});
});

test("入口并发、来源窗口和全局窗口分别限制且并发释放幂等", () => {
  let now = 0;
  const guard = createRequestBodyGuard({ now: () => now, maxConcurrent: 1, perIdentityPerMinute: 2, globalPerMinute: 3 });
  const release = guard.acquire("a", "one");
  assert.throws(() => guard.acquire("a", "two"), status(429));
  release(); release();
  guard.acquire("a", "one")();
  assert.throws(() => guard.acquire("a", "one"), status(429));
  guard.acquire("a", "two")();
  assert.throws(() => guard.acquire("b", "three"), status(429));
  now = 60_000;
  guard.acquire("a", "one")();
});

test("辅助抠图与识别入口限流保留降级和重试语义", () => {
  const limited = requestBodyErrorDetails(new RequestBodyError("busy", 429, 3), { degradedRateLimit: true });
  assert.deepEqual(limited.body, { error: "busy", degraded: true, reason: "rate_limited", retryAfterSeconds: 3 });
  assert.equal(limited.init.headers["Retry-After"], "3");
  const rejected = requestBodyErrorDetails(new RequestBodyError("large", 413), { degradedRateLimit: true });
  assert.deepEqual(rejected.body, { error: "large" });
});

test("五条大图路由保留先参数后业务扣额和会话续期收尾", () => {
  for (const name of ["generate-ai", "generate-seedream", "nail-matte", "nail-matte-cloud", "nail-detect-ark"]) {
    const source = readFileSync(`src/app/api/${name}/route.ts`, "utf8");
    assert.ok(source.includes("readJsonObject(req,"));
    assert.ok(!source.includes("req.json()"));
    assert.ok(source.indexOf("readJsonObject(req,") < source.indexOf("requireUserWithRenewal(req)"));
    const sessionStart = source.indexOf("const session = requireUserWithRenewal(req)");
    const authenticated = source.slice(sessionStart);
    assert.ok(authenticated.includes("applyRenewedCookies(NextResponse.json(body, init), session)"));
    assert.ok(!authenticated.includes("return NextResponse.json("));
    if (name.startsWith("generate-")) {
      assert.ok(source.indexOf("image.length") < source.indexOf("guard.reserve("));
      assert.ok(source.includes("guard.commit(reservation)"));
      assert.ok(source.includes("guard.release(reservation)"));
    } else {
      assert.ok(source.includes("degradedRateLimit: true"));
    }
  }
});
