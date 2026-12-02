import { createHash } from "node:crypto";
import { resolveClientIp } from "./rate-limit.ts";

/** 保留 900 万字符参考图合同，并为提示词、字段与 JSON 编码留出空间。 */
export const AI_REQUEST_BODY_MAX_BYTES = 9_000_000 + 16 * 1024;
export const SMALL_JSON_BODY_MAX_BYTES = 16 * 1024;

export class RequestBodyError extends Error {
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message);
    this.name = "RequestBodyError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

type BodyRequest = Pick<Request, "headers" | "signal"> & {
  body: ReadableStream<Uint8Array> | null;
};
type ReadGuard = { acquire(scope: string, identity: string): () => void };

/** 入口读取额度独立于供应商预算；仅在读取正文期间占并发。 */
export function createRequestBodyGuard(options: {
  now?: () => number;
  maxConcurrent?: number;
  perIdentityPerMinute?: number;
  globalPerMinute?: number;
} = {}): ReadGuard {
  const now = options.now ?? Date.now;
  const maxConcurrent = options.maxConcurrent ?? 8;
  const perIdentity = options.perIdentityPerMinute ?? 60;
  const globalLimit = options.globalPerMinute ?? 300;
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let active = 0;
  let globalCount = 0;
  let globalResetAt = 0;
  return {
    acquire(scope, identity) {
      const current = now();
      if (current >= globalResetAt) {
        globalCount = 0;
        globalResetAt = current + 60_000;
        for (const [key, value] of buckets) {
          if (current >= value.resetAt) buckets.delete(key);
        }
      }
      if (active >= maxConcurrent) {
        throw new RequestBodyError("当前上传请求较多，请稍后再试", 429, 3);
      }
      const key = createHash("sha256").update(`${scope}:${identity}`).digest("hex");
      let bucket = buckets.get(key);
      if (!bucket || current >= bucket.resetAt) {
        bucket = { count: 0, resetAt: current + 60_000 };
      }
      if (globalCount >= globalLimit || bucket.count >= perIdentity || (buckets.size >= 4096 && !buckets.has(key))) {
        throw new RequestBodyError("请求过于频繁，请稍后再试", 429, Math.max(1, Math.ceil((globalResetAt - current) / 1000)));
      }
      globalCount += 1;
      bucket.count += 1;
      buckets.set(key, bucket);
      active += 1;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          active -= 1;
        }
      };
    },
  };
}

declare global {
  var __jiaruRequestBodyGuard: ReadGuard | undefined;
}

function defaultGuard(): ReadGuard {
  return globalThis.__jiaruRequestBodyGuard ??= createRequestBodyGuard();
}

/** 按实际字节数读取并限制 JSON；超时仅覆盖上传，不覆盖后续生成或推理。 */
export async function readJsonObject(
  request: BodyRequest,
  options: { maxBytes: number; scope: string; timeoutMs?: number; guard?: ReadGuard },
): Promise<Record<string, unknown>> {
  const { maxBytes } = options;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("invalid body byte limit");
  const declared = request.headers.get("content-length");
  if (declared !== null && !/^\d+$/.test(declared)) {
    throw new RequestBodyError("请求长度无效", 400);
  }
  if (declared !== null && Number(declared) > maxBytes) {
    throw new RequestBodyError("请求体过大，请缩小图片或内容后重试", 413);
  }
  const encoding = request.headers.get("content-encoding")?.trim().toLowerCase();
  if (encoding && encoding !== "identity") throw new RequestBodyError("请求编码不支持", 415);
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType && contentType !== "application/json" && !/^application\/[a-z0-9.+-]+\+json$/.test(contentType)) {
    throw new RequestBodyError("请使用 JSON 请求", 415);
  }
  if (request.signal.aborted) throw new RequestBodyError("请求已中断", 408);
  const release = (options.guard ?? defaultGuard()).acquire(options.scope, resolveClientIp(request.headers));
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectInterrupted: ((error: RequestBodyError) => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => { rejectInterrupted = reject; });
  const abort = () => rejectInterrupted?.(new RequestBodyError("请求已中断", 408));
  try {
    reader = request.body?.getReader();
    if (!reader) throw new RequestBodyError("请求体不是合法 JSON", 400);
    request.signal.addEventListener("abort", abort, { once: true });
    if (request.signal.aborted) abort();
    timer = setTimeout(() => rejectInterrupted?.(new RequestBodyError("上传超时，请重试", 408)), options.timeoutMs ?? 30_000);
    let bytes = new Uint8Array(Math.min(maxBytes, 64 * 1024));
    let length = 0;
    while (true) {
      const { done, value } = await Promise.race([reader.read(), interrupted]);
      if (done) break;
      if (value.byteLength > maxBytes - length) {
        throw new RequestBodyError("请求体过大，请缩小图片或内容后重试", 413);
      }
      const nextLength = length + value.byteLength;
      if (nextLength > bytes.byteLength) {
        const grown = new Uint8Array(Math.min(maxBytes, Math.max(nextLength, bytes.byteLength * 2)));
        grown.set(bytes.subarray(0, length));
        bytes = grown;
      }
      bytes.set(value, length);
      length = nextLength;
    }
    if (declared !== null && Number(declared) !== length) throw new RequestBodyError("请求长度与内容不一致", 400);
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new RequestBodyError("请求体必须是 JSON 对象", 400);
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (reader) void reader.cancel().catch(() => {});
    if (error instanceof RequestBodyError) throw error;
    throw new RequestBodyError("请求体不是合法 JSON", 400);
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
    try { reader?.releaseLock(); } catch { /* 已中断的底层流可能仍在结束读取。 */ }
    release();
  }
}

/** 路由保留统一 JSON 错误，避免代理截断或分块超限变成未捕获异常。 */
export function requestBodyErrorDetails(error: unknown, options: { degradedRateLimit?: boolean } = {}) {
  const known = error instanceof RequestBodyError
    ? error : new RequestBodyError("请求体不是合法 JSON", 400);
  const headers: Record<string, string> = {};
  if (known.retryAfterSeconds) headers["Retry-After"] = String(known.retryAfterSeconds);
  return {
    body: {
      error: known.message,
      ...(options.degradedRateLimit && known.status === 429 ? { degraded: true, reason: "rate_limited" } : {}),
      ...(known.retryAfterSeconds ? { retryAfterSeconds: known.retryAfterSeconds } : {}),
    },
    init: { status: known.status, headers },
  };
}
