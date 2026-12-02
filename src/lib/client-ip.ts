/** 只接受单个规范 IP；转发头的可信性由受控代理与端口隔离保证。 */
export function normalizeClientIp(value: string | null | undefined): string | null {
  if (!value || value !== value.trim() || /[\s,%\[\]]/.test(value)) return null;
  if (!value.includes(":")) {
    const parts = value.split(".");
    return parts.length === 4 && parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
      ? value : null;
  }
  try {
    const host = new URL(`http://[${value}]/`).hostname;
    return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : null;
  } catch { return null; }
}
