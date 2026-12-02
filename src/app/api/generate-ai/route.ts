import { NextRequest, NextResponse } from "next/server";
import {
  AgnesImageApiError,
  generateAgnesImage,
} from "@/lib/agnes-image-api";
import {
  assembleAiImageEditPrompt,
  assembleAiImagePrompt,
} from "@/lib/ai-hand-anatomy-prompt";
import {
  AI_IMAGE_RATIOS,
  AI_IMAGE_SIZES,
  DEFAULT_AI_IMAGE_RATIO,
  DEFAULT_AI_IMAGE_SIZE,
} from "@/lib/ai-image-size";
import { applyRenewedCookies, requireUserWithRenewal } from "@/lib/auth/http";
import {
  getAiQuotaGuard,
  guestIdentityFromHeaders,
} from "@/lib/ai-quota";

import { AI_REQUEST_BODY_MAX_BYTES, readJsonObject, requestBodyErrorDetails } from "@/lib/request-body";

export const maxDuration = 300;

/** 允许的画面比例白名单（来自 Agnes Image 2.5 Flash 技术文档）。 */
const ALLOWED_RATIOS = new Set<string>(AI_IMAGE_RATIOS);
/** 允许的输出尺寸档位白名单（1K/2K/3K/4K）。 */
const ALLOWED_SIZES = new Set<string>(AI_IMAGE_SIZES);

/** Data URI 图片白名单前缀（PNG/JPEG/WebP）。 */
const IMAGE_DATA_URI_PATTERN = /^data:image\/(png|jpeg|jpg|webp);base64,/i;

/** Base64 Data URI 长度上限（约 6.7MB 原始图片二进制）。 */
const IMAGE_DATA_URI_MAX_LENGTH = 9_000_000;

/**
 * POST /api/generate-ai
 * Body: { prompt: string, image?: string, ratio?: string, size?: string }
 * Returns: { imageUrl: string } | { error: string }
 *
 * 使用 Agnes Image 2.5 Flash 生成美甲效果图。
 * - 无 image：文生图（text-to-image）。
 * - 有 image（Data URI）：图生图（image-to-image），在参考图基础上绘制美甲，
 *   保持原图手部姿势与场景不变。
 * - ratio：画面比例（1:1/3:4/4:3/16:9/9:16/2:3/3:2/21:9），默认 1:1。
 * - size：输出尺寸档位（1K/2K/3K/4K），默认 1K；与 ratio 组合决定最终像素尺寸。
 * API Key 从服务端环境变量读取，前端永远拿不到。
 */
export async function POST(req: NextRequest) {
  // ── 1. 解析请求 ──
  let body: { prompt?: unknown; image?: unknown; ratio?: unknown; size?: unknown };
  try {
    body = await readJsonObject(req, { maxBytes: AI_REQUEST_BODY_MAX_BYTES, scope: "generate-ai" });
  } catch (err) {
    const failure = requestBodyErrorDetails(err);
    return NextResponse.json(failure.body, failure.init);
  }

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";

  // ── 2. 参数校验 ──
  if (!prompt) {
    return NextResponse.json({ error: "请输入描述文字" }, { status: 400 });
  }
  if (prompt.length > 520) {
    return NextResponse.json(
      { error: "描述文字不能超过 520 字符" },
      { status: 400 }
    );
  }

  const image = typeof body.image === "string" ? body.image.trim() : "";
  if (image) {
    if (image.length > IMAGE_DATA_URI_MAX_LENGTH) {
      return NextResponse.json(
        { error: "参考图过大，请更换更小的图片（不超过 6MB）" },
        { status: 400 }
      );
    }
    if (!IMAGE_DATA_URI_PATTERN.test(image)) {
      return NextResponse.json(
        { error: "参考图格式不支持，请使用 PNG/JPEG/WebP 图片" },
        { status: 400 }
      );
    }
  }

  const ratio =
    typeof body.ratio === "string" && body.ratio.trim()
      ? body.ratio.trim()
      : DEFAULT_AI_IMAGE_RATIO;
  if (!ALLOWED_RATIOS.has(ratio)) {
    return NextResponse.json(
      { error: "画面比例参数无效，请选择支持的宽高比" },
      { status: 400 }
    );
  }

  const size =
    typeof body.size === "string" && body.size.trim()
      ? body.size.trim()
      : DEFAULT_AI_IMAGE_SIZE;
  if (!ALLOWED_SIZES.has(size)) {
    return NextResponse.json(
      { error: "尺寸档位参数无效，请选择 1K/2K/3K/4K" },
      { status: 400 }
    );
  }

  // ── 4. 身份识别与配额预留（游客可用，但受服务端额度与预算熔断约束）──
  // 2026-09-27 修复 M2：refresh 令牌现在每次续期都轮换，本路由必须把新令牌写回
  // Cookie，否则轮换出来的新 refresh 会丢失、用户 2 小时后被登出。
  const session = requireUserWithRenewal(req);
  const respond = (body: unknown, init?: Parameters<typeof NextResponse.json>[1]) =>
    applyRenewedCookies(NextResponse.json(body, init), session);
  const user = session?.user ?? null;
  const guard = getAiQuotaGuard();
  const identity = user ? `user:${user.id}` : guestIdentityFromHeaders(req.headers);
  const quotaResult = guard.reserve({
    identity,
    authenticated: Boolean(user),
    engine: "agnes",
  });
  if (!quotaResult.ok) {
    return respond(
      { error: quotaResult.error },
      { status: 429, headers: { "Retry-After": String(quotaResult.retryAfterSeconds) } }
    );
  }
  const reservation = quotaResult.reservation;

  // ── 5. 构造美甲专用 prompt（用户提示词 → 场景后缀 → 隐藏系统提示词）──
  //    有参考图时走图生图组装（保持原图手部，仅改指甲），否则文生图组装。
  const enhancedPrompt = image
    ? assembleAiImageEditPrompt(prompt)
    : assembleAiImagePrompt(prompt);

  // ── 6. 调用 Agnes Images API ──
  try {
    const { imageUrl } = await generateAgnesImage(enhancedPrompt, {
      imageDataUri: image || undefined,
      ratio,
      size,
    });
    guard.commit(reservation);
    return applyRenewedCookies(NextResponse.json({ imageUrl }), session);
  } catch (err) {
    // 失败返还该身份当日次数（全局日计数保留，保守防刷）
    guard.release(reservation);
    if (err instanceof AgnesImageApiError) {
      return respond(
        { error: err.message },
        { status: err.statusCode }
      );
    }
    // 2026-09-24 安全审计修复：内部异常原文不外泄，只写服务端日志。
    console.error("[generate-ai] unexpected error:", err);
    return respond({ error: "服务器内部错误，请稍后重试" }, { status: 500 });
  }
}
