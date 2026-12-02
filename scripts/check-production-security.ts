import { configuredPublicOrigin } from "../src/lib/request-origin.ts";
import { assertSmsProviderConfigured } from "../src/lib/auth/sms.ts";

/** 只检查当前进程配置，不读取环境文件或联系短信/AI服务商。 */
export function productionSecurityChecks(env: Record<string, string | undefined>) {
  const origin = configuredPublicOrigin({ ...env, NODE_ENV: "production" });
  let smsConfigured = false;
  try {
    assertSmsProviderConfigured(env);
    smsConfigured = true;
  } catch { /* 保持与实际短信入口相同的配置校验，不输出配置值。 */ }
  return [
    { id: "public-origin", ok: Boolean(origin), detail: "JIARU_PUBLIC_ORIGIN 必须是固定 HTTPS origin" },
    { id: "trusted-proxy", ok: env.JIARU_TRUST_PROXY === "1", detail: "应用端口隔离后启用 JIARU_TRUST_PROXY=1" },
    { id: "jwt", ok: Boolean(env.JWT_SECRET && env.JWT_SECRET.trim().length >= 16), detail: "生产 JWT_SECRET 至少16个非首尾空白字符" },
    { id: "sms", ok: smsConfigured, detail: "阿里云短信配置完整；真实投递另行验收" },
    { id: "development-sms", ok: env.JIARU_DEV_SMS !== "1", detail: "生产环境关闭开发发码开关" },
  ];
}

if (process.argv[1]?.endsWith("check-production-security.ts")) {
  const checks = productionSecurityChecks(process.env);
  console.log(JSON.stringify({ ok: checks.every(check => check.ok), checks, pending: ["公网TLS/防火墙/应用端口隔离", "代理覆盖来源头", "短信真实投递", "供应商旧密钥吊销与费用核查"] }, null, 2));
  process.exitCode = checks.every(check => check.ok) ? 0 : 1;
}
