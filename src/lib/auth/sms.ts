import { createHash, createHmac, randomInt, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { AuthError } from "./types.ts";

/**
 * 手机验证码模块（文档 §5.1：验证码 5 分钟有效、同号码 60 秒节流、
 * 单日上限 10 条防轰炸）。
 *
 * 验证码不存明文，只存 SHA-256 哈希。短信发送依赖外部服务商
 * （当前接入阿里云）。HTTP 入口只允许真实短信投递，不返回开发验证码。
 * 隔离开发库可通过离线命令发码；服务端日志不记录验证码。
 */

export const CODE_TTL_MS = 5 * 60 * 1000; // 5 分钟有效
export const CODE_RESEND_INTERVAL_MS = 60 * 1000; // 60 秒节流
export const CODE_DAILY_LIMIT = 10; // 单日上限 10 条
export const CODE_MAX_ATTEMPTS = 5; // 单条验证码最多尝试 5 次

export function generateCode(): string {
  // 6 位数字
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

export function isCodeExpired(expiresAt: number, now: number): boolean {
  return now > expiresAt;
}

export function todayString(now: number): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

type SmsEnvironment = Record<string, string | undefined>;

const SMS_ENDPOINT = "https://dysmsapi.aliyuncs.com/";
const SMS_UNAVAILABLE = "短信服务暂不可用，请稍后重试";

export interface AliyunSmsConfig {
  accessKeyId: string;
  accessKeySecret: string;
  signName: string;
  templateCode: string;
  securityToken?: string;
  regionId: string;
  timeoutMs: number;
}

function smsUnavailable(): AuthError {
  return new AuthError("sms_unavailable", SMS_UNAVAILABLE, 503);
}

/** 内部测试兼容口；HTTP 发码入口始终要求真实服务商配置。 */
export function isDevSmsAllowed(clientIp?: string | null, env: SmsEnvironment = process.env): boolean {
  if (env.NODE_ENV === "production" || env.JIARU_DEV_SMS !== "1" || env.JIARU_TRUST_PROXY !== "1") {
    return false;
  }
  if (!clientIp) return false;
  const value = clientIp.trim();
  return value === "::1" || (isIP(value) === 4 && value.startsWith("127."));
}

/** 配置错误统一为可恢复的 503，避免内部凭据进入日志或响应。 */
export function assertSmsProviderConfigured(env: SmsEnvironment = process.env): AliyunSmsConfig {
  if (env.SMS_PROVIDER !== "aliyun") throw smsUnavailable();
  const accessKeyId = (env.SMS_ACCESS_KEY_ID ?? env.SMS_ACCESS_KEY)?.trim();
  const accessKeySecret = env.SMS_ACCESS_KEY_SECRET?.trim();
  const signName = env.SMS_SIGN_NAME?.trim();
  const templateCode = env.SMS_TEMPLATE_CODE?.trim();
  if (!accessKeyId || !accessKeySecret || !signName || !templateCode) throw smsUnavailable();
  const rawTimeout = env.SMS_TIMEOUT_MS ?? "10000";
  const timeoutMs = Number(rawTimeout);
  if (!/^\d+$/.test(rawTimeout) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) {
    throw smsUnavailable();
  }
  return {
    accessKeyId, accessKeySecret, signName, templateCode,
    securityToken: env.SMS_SECURITY_TOKEN?.trim() || undefined,
    regionId: env.SMS_REGION_ID?.trim() || "cn-hangzhou",
    timeoutMs,
  };
}

export function assertSmsDeliveryAvailable(clientIp?: string | null): void {
  if (!process.env.SMS_PROVIDER && isDevSmsAllowed(clientIp)) return;
  assertSmsProviderConfigured();
}

function rpcEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** 阿里云 RPC v1 签名；参数排序、RFC3986 编码与官方 SDK 一致。 */
export function signAliyunRpc(params: Record<string, string>, secret: string): string {
  const canonical = Object.keys(params).sort().map((key) => `${rpcEncode(key)}=${rpcEncode(params[key])}`).join("&");
  return createHmac("sha1", `${secret}&`).update(`POST&%2F&${rpcEncode(canonical)}`).digest("base64");
}

/** 固定 HTTPS 主机、拒绝重定向、不自动重试，避免重复付费投递。 */
export async function sendAliyunSmsCode(
  phone: string,
  code: string,
  config: AliyunSmsConfig,
  options: { fetch?: typeof fetch; now?: () => Date; nonce?: () => string } = {}
): Promise<void> {
  if (!/^1[3-9]\d{9}$/.test(phone) || !/^\d{6}$/.test(code)) throw smsUnavailable();
  const params: Record<string, string> = {
    AccessKeyId: config.accessKeyId,
    Action: "SendSms",
    Format: "JSON",
    PhoneNumbers: phone,
    RegionId: config.regionId,
    SignName: config.signName,
    SignatureMethod: "HMAC-SHA1",
    SignatureNonce: (options.nonce ?? randomUUID)(),
    SignatureVersion: "1.0",
    TemplateCode: config.templateCode,
    TemplateParam: JSON.stringify({ code }),
    Timestamp: (options.now ?? (() => new Date()))().toISOString().replace(/\.\d{3}Z$/, "Z"),
    Version: "2017-05-25",
  };
  if (config.securityToken) params.SecurityToken = config.securityToken;
  params.Signature = signAliyunRpc(params, config.accessKeySecret);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(smsUnavailable()); }, config.timeoutMs);
  });
  try {
    await Promise.race([
      (async () => {
        const response = await (options.fetch ?? fetch)(SMS_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(params).toString(),
          redirect: "error",
          signal: controller.signal,
        });
        if (!response.ok) throw smsUnavailable();
        const result: unknown = await response.json();
        if (!result || typeof result !== "object" || !("Code" in result) || result.Code !== "OK") {
          throw smsUnavailable();
        }
      })(),
      timeout,
    ]);
  } catch {
    throw smsUnavailable();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function deliverSmsCode(
  phone: string,
  code: string,
  clientIp?: string | null
): Promise<{ mode: "dev" | "provider" }> {
  if (!process.env.SMS_PROVIDER && isDevSmsAllowed(clientIp)) {
    return { mode: "dev" };
  }
  await sendAliyunSmsCode(phone, code, assertSmsProviderConfigured());
  return { mode: "provider" };
}
