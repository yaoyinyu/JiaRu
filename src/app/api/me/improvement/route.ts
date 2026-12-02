import { NextRequest, NextResponse } from "next/server";
import { getAuthService } from "@/lib/auth/server";
import { readJsonObject, requestBodyErrorDetails, SMALL_JSON_BODY_MAX_BYTES } from "@/lib/request-body";
import {
  applyRenewedCookies,
  handleAuthError,
  ok,
  requireUserWithRenewal,
  unauthorized,
} from "@/lib/auth/http";

/**
 * PATCH /api/me/improvement
 * Body: { enabled: boolean }
 * 账号级「用户改进计划」偏好（§5.6，联动浏览器 localStorage）。
 */
export async function PATCH(req: NextRequest) {
  const session = requireUserWithRenewal(req);
  if (!session) return unauthorized();
  try {
    let body: { enabled?: unknown };
    try {
      body = await readJsonObject(req, { maxBytes: SMALL_JSON_BODY_MAX_BYTES, scope: "improvement" });
    } catch (error) {
      const failure = requestBodyErrorDetails(error);
      return applyRenewedCookies(NextResponse.json(failure.body, failure.init), session);
    }
    if (typeof body.enabled !== "boolean") {
      return applyRenewedCookies(NextResponse.json({ error: "缺少 enabled 布尔值" }, { status: 400 }), session);
    }
    const auth = getAuthService();
    auth.setImprovementPreference(session.user.id, body.enabled);
    return applyRenewedCookies(ok({ improvementEnabled: body.enabled }), session);
  } catch (err) {
    return applyRenewedCookies(handleAuthError(err), session);
  }
}
