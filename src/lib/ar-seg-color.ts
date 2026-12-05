import type { ArSegMaskProjection, ArSegMaskRunRectangle } from "./ar-seg-projection.ts";

export interface ArSegRenderClip {
  path: Path2D;
  transform: ArSegMaskProjection;
  sourceRuns?: readonly ArSegMaskRunRectangle[];
  sourceSequence?: number;
}

/** Paint the observed visible pixels without intersecting a skeletal nail template.
 * Evidence admission, identity and age remain the caller's responsibility.
 * This base has no texture UVs; texture rendering keeps its complete-nail mapping.
 */
export function paintArSegColor(
  ctx: CanvasRenderingContext2D,
  clip: ArSegRenderClip,
  color: string,
): void {
  ctx.save();
  try {
    const m = clip.transform;
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.85;
    ctx.fill(clip.path);
  } finally {
    ctx.restore();
  }
}
