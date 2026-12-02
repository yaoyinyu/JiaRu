import type { NextRequest } from "next/server";
import { normalizeClientIp } from "./client-ip.ts";

type Environment = Record<string, string | undefined>;
type OriginRequest = Pick<NextRequest, "headers"> & {
  nextUrl: Pick<NextRequest["nextUrl"], "origin" | "protocol">;
};

/** 固定站点地址只接受完整 origin，拒绝凭据、路径和多值输入。 */
export function parsePublicOrigin(value: string | undefined): string | null {
  if (!value || /[\s,*]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch { return null; }
}

export function configuredPublicOrigin(env: Environment = process.env): string | null {
  const origin = parsePublicOrigin(env.JIARU_PUBLIC_ORIGIN);
  return origin && (env.NODE_ENV !== "production" || origin.startsWith("https://")) ? origin : null;
}

/** 安全配置缺失时关闭公网 API，页面本地处理继续可用。 */
export function siteSecurityError(req: OriginRequest, env: Environment = process.env):
  { status: number; error: string } | null {
  if (env.NODE_ENV !== "production") return null;
  const origin = configuredPublicOrigin(env);
  if (!origin || env.JIARU_TRUST_PROXY !== "1") {
    return { status: 503, error: "公网服务入口尚未完成安全配置，本地功能仍可使用" };
  }
  if (req.headers.get("host")?.toLowerCase() !== new URL(origin).host) {
    return { status: 421, error: "请通过配置的正式站点地址访问" };
  }
  // 应用端口封闭、代理覆盖来源头是信任这些头的部署前提。
  if (!normalizeClientIp(req.headers.get("x-real-ip"))) {
    return { status: 503, error: "代理来源配置异常，请稍后重试" };
  }
  if (req.headers.get("x-forwarded-proto") !== "https") {
    return { status: 503, error: "安全连接配置异常，请稍后重试" };
  }
  return null;
}

export function publicOrigin(req: OriginRequest, env: Environment = process.env): string {
  const configured = configuredPublicOrigin(env);
  if (configured) return configured;
  if (env.NODE_ENV === "production") throw new Error("JIARU_PUBLIC_ORIGIN 未配置或无效");
  if (env.JIARU_TRUST_PROXY === "1") {
    const host = req.headers.get("x-forwarded-host")?.trim() || req.headers.get("host")?.trim();
    const proto = req.headers.get("x-forwarded-proto")?.trim();
    const candidate = parsePublicOrigin(proto + "://" + host);
    const explicit = (env.JIARU_ALLOWED_ORIGINS ?? "").split(",").map(value => parsePublicOrigin(value.trim()));
    if (candidate && explicit.includes(candidate)) return candidate;
  }
  return req.nextUrl.origin;
}

export function allowedRequestOrigins(req: OriginRequest, env: Environment = process.env): Set<string> {
  if (env.NODE_ENV === "production") {
    const origin = configuredPublicOrigin(env);
    return new Set(origin ? [origin] : []);
  }
  const origins = new Set([req.nextUrl.origin]);
  const host = req.headers.get("host");
  const proto = env.JIARU_TRUST_PROXY === "1"
    ? req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "")
    : req.nextUrl.protocol.replace(":", "");
  const local = parsePublicOrigin(proto + "://" + host);
  if (local) {
    const url = new URL(local);
    if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      origins.add(local);
      for (const name of ["localhost", "127.0.0.1"]) {
        origins.add(url.protocol + "//" + name + (url.port ? ":" + url.port : ""));
      }
    }
  }
  for (const value of (env.JIARU_ALLOWED_ORIGINS ?? "").split(",")) {
    const origin = parsePublicOrigin(value.trim());
    if (origin) origins.add(origin);
  }
  return origins;
}
