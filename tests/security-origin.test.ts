import assert from "node:assert/strict";
import test from "node:test";
import { normalizeClientIp } from "../src/lib/client-ip.ts";
import { configuredPublicOrigin, allowedRequestOrigins, publicOrigin, parsePublicOrigin, siteSecurityError } from "../src/lib/request-origin.ts";
import { resolveClientIp } from "../src/lib/rate-limit.ts";

const env = { NODE_ENV: "production", JIARU_PUBLIC_ORIGIN: "https://nails.example.com", JIARU_TRUST_PROXY: "1" };
const request = (extra: Record<string, string> = {}) => ({ headers: new Headers({ host: "nails.example.com", "x-real-ip": "203.0.113.4", "x-forwarded-proto": "https", ...extra }), nextUrl: new URL("http://localhost:3000/api/me") });

test("固定 HTTPS origin 与正常代理请求可用", () => {
  assert.equal(parsePublicOrigin("https://nails.example.com"), env.JIARU_PUBLIC_ORIGIN);
  assert.equal(configuredPublicOrigin(env), env.JIARU_PUBLIC_ORIGIN);
  assert.equal(siteSecurityError(request(), env), null);
  assert.equal(publicOrigin(request({ "x-forwarded-host": "evil.example" }), env), env.JIARU_PUBLIC_ORIGIN);
  assert.deepEqual([...allowedRequestOrigins(request(), env)], [env.JIARU_PUBLIC_ORIGIN]);
});

test("拒绝带路径、凭据、多值、空白和通配符的配置", () => {
  for (const value of ["https://nails.example.com/path", "https://user:pass@host", "https://a,https://b", " https://a", "https://a b", "https://*.example.com", "https://a?x=1", "https://a#x"]) assert.equal(parsePublicOrigin(value), null, value);
  assert.equal(configuredPublicOrigin({ NODE_ENV: "production", JIARU_PUBLIC_ORIGIN: "http://localhost" }), null);
});

test("配置缺失及伪造/缺失代理字段明确拒绝", () => {
  assert.equal(siteSecurityError(request(), { NODE_ENV: "production" })?.status, 503);
  assert.equal(siteSecurityError(request({ host: "evil.example" }), env)?.status, 421);
  for (const ip of ["", "unknown", "1.2.3.4, 5.6.7.8", "999.1.1.1", "1.2.3.4:80", "::1%lo0"]) assert.equal(siteSecurityError(request({ "x-real-ip": ip }), env)?.status, 503, ip);
  assert.equal(siteSecurityError(request({ "x-forwarded-proto": "https,http" }), env)?.status, 503);
});

test("IP 规范化、防非法值与未信代理回退", () => {
  assert.equal(normalizeClientIp("2001:0DB8:0:0:0:0:0:1"), "2001:db8::1");
  assert.equal(normalizeClientIp("010.1.1.1"), null);
  const headers = new Headers({ "x-real-ip": "203.0.113.4" });
  assert.equal(resolveClientIp(headers, {}), "unknown");
  assert.equal(resolveClientIp(headers, env), "203.0.113.4");
  assert.equal(resolveClientIp(new Headers({ "x-real-ip": "bad", "x-forwarded-for": "1.2.3.4" }), env), "unknown");
  assert.equal(resolveClientIp(new Headers({ "x-forwarded-for": "spoof, 2001:DB8::1" }), env), "2001:db8::1");
});

test("开发本机别名与精确隧道配置继续可用", () => {
  const req = { headers: new Headers({ host: "localhost:3000" }), nextUrl: new URL("https://localhost:3000") };
  const allowed = allowedRequestOrigins(req, { NODE_ENV: "development", JIARU_ALLOWED_ORIGINS: "https://specific.trycloudflare.com" });
  assert.ok(allowed.has("https://127.0.0.1:3000"));
  assert.ok(allowed.has("https://specific.trycloudflare.com"));
  assert.ok(!allowed.has("https://other.trycloudflare.com"));
  assert.equal(siteSecurityError(req, { NODE_ENV: "development" }), null);
});
