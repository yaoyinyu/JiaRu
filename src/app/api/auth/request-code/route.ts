import { NextRequest, NextResponse } from "next/server";
import { getAuthService } from "@/lib/auth/server";
import { getClientIp } from "@/lib/auth/cookies";
import { getRateLimiter, resolveClientIp } from "@/lib/rate-limit";
import { handleAuthError, ok } from "@/lib/auth/http";
import { assertSmsProviderConfigured } from "@/lib/auth/sms";
import { readJsonObject, requestBodyErrorDetails, SMALL_JSON_BODY_MAX_BYTES } from "@/lib/request-body";

/**
 * POST /api/auth/request-code
 * Body: { phone: string, captchaId: string, captchaAnswer: string }
 * 请求手机验证码。必须先通过人机验证（图形验证码）：
 *  - captchaId/captchaAnswer 来自 GET /api/auth/captcha；
 *  - 未通过人机验证 → 400，不发送短信；
 *  - 通过后仍受 60 秒节流、单日 10 条限制（§5.1）。
 * HTTP 只允许真实短信投递；离线开发发码由独立命令处理。
 */
export async function POST(req: NextRequest) {
  try {
    let body: { phone?: unknown; captchaId?: unknown; captchaAnswer?: unknown };
    try {
      body = await readJsonObject(req, { maxBytes: SMALL_JSON_BODY_MAX_BYTES, scope: "requestCode" });
    } catch (error) {
      const failure = requestBodyErrorDetails(error);
      return NextResponse.json(failure.body, failure.init);
    }
    if (typeof body.phone !== "string") {
      return NextResponse.json({ error: "缺少手机号" }, { status: 400 });
    }
    if (typeof body.captchaId !== "string" || typeof body.captchaAnswer !== "string") {
      return NextResponse.json({ error: "请先完成人机验证" }, { status: 400 });
    }

    // 2026-09-24 安全审计修复：按来源 IP 限流（默认 5 次 / 10 分钟），
    // 短信验证码此前只有按手机号的节流，可被轮换号码轰炸。
    const limited = getRateLimiter().consume("requestCode", resolveClientIp(req.headers));
    if (!limited.ok) {
      return NextResponse.json(
        { error: "操作过于频繁，请稍后再试" },
        { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } }
      );
    }

    assertSmsProviderConfigured();
    const auth = getAuthService();
    await auth.requestSmsCode(
      body.phone,
      {
        id: body.captchaId,
        answer: body.captchaAnswer,
      },
      getClientIp(req)
    );
    return ok({ sent: true });
  } catch (err) {
    return handleAuthError(err);
  }
}
