import type { NailLandmark } from "./nail-geometry.ts";

/** 全帧归一化手部包围盒。 */
export interface RoiBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 像素裁剪窗（源视频坐标）。 */
export interface RoiCrop {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/** 一个ROI请求的源帧、窗口和会话快照；回包始终使用本次快照回映。 */
export interface RoiRequestSnapshot {
  readonly box: Readonly<RoiBox>;
  readonly crop: Readonly<RoiCrop>;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  /** 源视频时间，单位秒。 */
  readonly mediaTime: number;
  /** 与now同一单调时钟下的采集时间，单位毫秒。 */
  readonly capturedAt: number;
  /** 会话、预览恢复或布局变化时递增。 */
  readonly epoch: number;
}

function validSourceDimensions(width: number, height: number): boolean {
  return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;
}

function validBox(box: Readonly<RoiBox>): boolean {
  return [box.x, box.y, box.w, box.h].every(Number.isFinite)
    && box.x >= 0 && box.y >= 0 && box.w > 0 && box.h > 0
    && box.x + box.w <= 1 && box.y + box.h <= 1;
}

function validCrop(crop: Readonly<RoiCrop>, width: number, height: number): boolean {
  return validSourceDimensions(width, height)
    && [crop.sx, crop.sy, crop.sw, crop.sh].every(Number.isFinite)
    && crop.sx >= 0 && crop.sy >= 0 && crop.sw > 0 && crop.sh > 0
    && crop.sx + crop.sw <= width && crop.sy + crop.sh <= height;
}

function validSnapshot(snapshot: RoiRequestSnapshot): boolean {
  return validBox(snapshot.box) && validCrop(snapshot.crop, snapshot.sourceWidth, snapshot.sourceHeight)
    && Number.isFinite(snapshot.mediaTime) && snapshot.mediaTime >= 0
    && Number.isFinite(snapshot.capturedAt) && snapshot.capturedAt >= 0
    && Number.isSafeInteger(snapshot.epoch) && snapshot.epoch >= 0;
}

/** 复制并冻结窗口，防止异步回包读到后续请求改写的box/crop。 */
export function createRoiRequestSnapshot(input: RoiRequestSnapshot): RoiRequestSnapshot | null {
  if (!validSnapshot(input)) return null;
  return Object.freeze({
    box: Object.freeze({ ...input.box }),
    crop: Object.freeze({ ...input.crop }),
    sourceWidth: input.sourceWidth,
    sourceHeight: input.sourceHeight,
    mediaTime: input.mediaTime,
    capturedAt: input.capturedAt,
    epoch: input.epoch,
  });
}

/** 当前请求需完整匹配且保持源帧时效；清空active或递增epoch即可废弃旧回包。 */
export function isRoiRequestCurrent(
  request: RoiRequestSnapshot,
  active: RoiRequestSnapshot | null | undefined,
  now: number,
  maxAgeMs = 150,
): boolean {
  if (!active || !validSnapshot(request) || !validSnapshot(active)
    || !Number.isFinite(now) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0
    || now < request.capturedAt || now - request.capturedAt > maxAgeMs) return false;
  return request.epoch === active.epoch
    && request.sourceWidth === active.sourceWidth && request.sourceHeight === active.sourceHeight
    && request.mediaTime === active.mediaTime && request.capturedAt === active.capturedAt
    && request.box.x === active.box.x && request.box.y === active.box.y
    && request.box.w === active.box.w && request.box.h === active.box.h
    && request.crop.sx === active.crop.sx && request.crop.sy === active.crop.sy
    && request.crop.sw === active.crop.sw && request.crop.sh === active.crop.sh;
}

/** 由关键点求归一化包围盒，外扩 margin 并夹取到 [0,1]。 */
export function bboxFromLandmarks(
  lm: readonly NailLandmark[],
  margin = 0.08,
): RoiBox | null {
  if (!lm.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of lm) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
  const x = Math.max(0, minX - margin);
  const y = Math.max(0, minY - margin);
  const w = Math.min(1, maxX + margin) - x;
  const h = Math.min(1, maxY + margin) - y;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

/** 归一化包围盒 → 像素裁剪窗，外扩 expand 倍并夹取到源尺寸。 */
export function expandRoi(box: RoiBox, vw: number, vh: number, expand = 1.35): RoiCrop | null {
  if (!validSourceDimensions(vw, vh) || !validBox(box) || !Number.isFinite(expand) || expand <= 0) return null;
  const cx = (box.x + box.w / 2) * vw;
  const cy = (box.y + box.h / 2) * vh;
  const sw = Math.min(vw, box.w * vw * expand);
  const sh = Math.min(vh, box.h * vh * expand);
  if (sw < 8 || sh < 8) return null;
  const sx = Math.max(0, Math.min(vw - sw, cx - sw / 2));
  const sy = Math.max(0, Math.min(vh - sh, cy - sh / 2));
  return { sx, sy, sw, sh };
}

/**
 * 裁窗内归一化关键点 → 全帧归一化关键点。
 * z由裁窗宽归一化换算为源视频宽归一化，缺省补0；无效输入整批返回空数组。
 * 画外但有限的关键点沿原x/y公式外推，裁窗本身须位于源画面内。
 */
export function remapLandmarks(
  lm: readonly NailLandmark[],
  crop: RoiCrop,
  vw: number,
  vh: number,
): { x: number; y: number; z: number }[] {
  if (!validCrop(crop, vw, vh) || lm.some(p =>
    ![p.x, p.y, p.z ?? 0].every(Number.isFinite),
  )) return [];
  const remapped = lm.map(p => ({
    x: (crop.sx + p.x * crop.sw) / vw,
    y: (crop.sy + p.y * crop.sh) / vh,
    z: (p.z ?? 0) * (crop.sw / vw),
  }));
  return remapped.every(p => [p.x, p.y, p.z].every(Number.isFinite)) ? remapped : [];
}

/** 冷启动 bootstrap：掌检测从未回包时，用粗分割甲实例并集外扩估计手部包围盒。 */
export function segBootstrapBox(
  instances: readonly { cx: number; cy: number; w: number; h: number; score: number }[],
  minScore = 0.3,
  margin = 0.12,
): RoiBox | null {
  const hit = instances.filter(i => i.score >= minScore);
  if (!hit.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const i of hit) {
    minX = Math.min(minX, i.cx - i.w / 2);
    minY = Math.min(minY, i.cy - i.h / 2);
    maxX = Math.max(maxX, i.cx + i.w / 2);
    maxY = Math.max(maxY, i.cy + i.h / 2);
  }
  const x = Math.max(0, minX - margin);
  const y = Math.max(0, minY - margin);
  const w = Math.min(1, maxX + margin) - x;
  const h = Math.min(1, maxY + margin) - y;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

/** 漂移守卫：恢复关键点质心须落在上一帧包围盒外扩域内，且跨度合理。 */
export function roiSanity(remapped: readonly NailLandmark[], prev: RoiBox, pad = 0.25): boolean {
  if (!remapped.length) return false;
  let cx = 0, cy = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of remapped) {
    cx += p.x; cy += p.y;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  cx /= remapped.length; cy /= remapped.length;
  const inBox = cx >= prev.x - pad && cx <= prev.x + prev.w + pad
    && cy >= prev.y - pad && cy <= prev.y + prev.h + pad;
  const spread = (maxX - minX) + (maxY - minY);
  return inBox && spread > 0.05 && spread < 1.6;
}
