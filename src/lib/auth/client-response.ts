/** 认证页面统一处理应用 JSON 与代理错误页，避免向用户展示解析异常或 HTML。 */
export class AuthResponseError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "AuthResponseError";
    this.status = status;
  }
}

function responseErrorMessage(status: number): string {
  if (status === 429) return "操作过于频繁，请稍后重试";
  if (status === 413) return "请求内容过大，请检查输入后重试";
  if (status === 502 || status === 503 || status === 504) {
    return "服务暂时不可用，请稍后重试（" + status + "）";
  }
  return "请求失败（" + status + "），请稍后重试";
}

/** 只消费一次响应；HTTP 错误保留有效的应用提示，其余情况使用固定文案。 */
export async function readAuthResponse<T extends object = Record<string, unknown>>(
  response: Pick<Response, "ok" | "status" | "json">,
): Promise<T> {
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new AuthResponseError(
      response.ok ? "服务响应异常，请稍后重试" : responseErrorMessage(response.status),
      response.status,
    );
  }
  const record = data !== null && typeof data === "object" && !Array.isArray(data)
    ? data as Record<string, unknown> : null;
  if (!response.ok) {
    const message = typeof record?.error === "string" && record.error.trim()
      ? record.error : responseErrorMessage(response.status);
    throw new AuthResponseError(message, response.status);
  }
  if (!record) throw new AuthResponseError("服务响应异常，请稍后重试", response.status);
  return record as T;
}
