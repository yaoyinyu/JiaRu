const nextConfig = {
  distDir: process.env.NEXT_DIST_DIR ?? (process.env.NEXT_PUBLIC_AR_WORKER_CANDIDATE === "1" ? ".next-ar-worker" : ".next"),
  // 不暴露 X-Powered-By: Next.js，减少框架指纹（2026-09-24 安全加固）
  poweredByHeader: false,
  // 框架按 hostname 比较；额外来源仅接受精确主机，独立于 API 的完整 Origin。
  allowedDevOrigins: ["127.0.0.1", "localhost", ...(process.env.JIARU_DEV_HOSTS ?? "")
    .split(",").map(value => value.trim()).filter(value => /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/i.test(value))],
  experimental: { proxyClientMaxBodySize: 10 * 1024 * 1024 },
  async headers() {
    // CSP 先观察浏览器控制台；真实页面资源验收后再另行启用强制策略。
    const isDev = process.env.NODE_ENV !== "production";
    const csp = [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      `connect-src 'self' blob: data: https:${isDev ? " ws: wss:" : ""}`,
      "worker-src 'self' blob:", "media-src 'self' blob:", "font-src 'self' data:",
      "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'",
      `frame-src 'self'${isDev ? " http://localhost:8080 http://127.0.0.1:8080" : ""}`,
    ].join("; ");
    const baseSecurityHeaders = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-DNS-Prefetch-Control", value: "off" },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      ...(process.env.NEXT_PUBLIC_AR_SEG_THREADS === "1" ? [{
        key: "Cross-Origin-Embedder-Policy", value: "credentialless",
      }] : []),
      { key: "Content-Security-Policy-Report-Only", value: csp },
    ];
    return [
      {
        source: "/(.*)",
        headers: baseSecurityHeaders,
      },
      {
        source: "/ar-demo",
        headers: [
          ...baseSecurityHeaders,
          {
            key: "Permissions-Policy",
            value: isDev ? 'camera=(self "http://localhost:8080" "http://127.0.0.1:8080"), microphone=()' : "camera=(self), microphone=()",
          },
        ],
      },
      {
        source: "/ar-tryon",
        headers: [
          ...baseSecurityHeaders,
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=()",
          },
        ],
      },
    ];
  },
};
export default nextConfig;
