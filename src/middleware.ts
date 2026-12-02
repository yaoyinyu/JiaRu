import { NextRequest, NextResponse } from "next/server";
import { allowedRequestOrigins, siteSecurityError } from "./lib/request-origin";

/** 固定生产站点与代理入口，再校验所有写 API 的 Origin。 */
export function middleware(req: NextRequest) {
  const failure = siteSecurityError(req);
  if (failure) return NextResponse.json({ error: failure.error }, { status: failure.status });
  if (["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) return NextResponse.next();
  const origin = req.headers.get("origin");
  if (!origin) return NextResponse.json({ error: "缺少 Origin 请求头" }, { status: 403 });
  if (!allowedRequestOrigins(req).has(origin)) {
    return NextResponse.json({ error: "请求来源不被允许" }, { status: 403 });
  }
  return NextResponse.next();
}

export const config = { matcher: "/api/:path*" };