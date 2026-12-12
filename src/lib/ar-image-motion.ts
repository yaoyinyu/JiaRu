import { computeWindowScores } from "./ar-image-motion-ncc.ts";
import { selectImageMotion } from "./ar-image-motion-fit.ts";

export interface ArImageMotionBounds { x: number; y: number; width: number; height: number }
export type ArImageMotionRejection = "insufficient_unique_consistent_patches" | "nontranslation_or_conflicting_motion" | "insufficient_spatial_support" | "singular_spatial_support" | "nonaffine_or_conflicting_motion" | "unsupported_affine_scale" | "unstable_affine_fit";
export type ArImageMotionResult = { accepted: false; reason: ArImageMotionRejection; features: number; matches: number } | {
  accepted: true; a: number; b: number; c: number; d: number; e: number; f: number;
  features: number; matches: number; inliers: number; maximumInlierResidual: number; maximumLeaveOneOutCornerChangePx?: number;
};
export interface ArImageMotionSourceFrame { readonly width: number; readonly height: number }
export interface ArImageMotionTarget extends ArImageMotionSourceFrame { readonly bounds: Readonly<ArImageMotionBounds>; readonly features: number }
interface MotionPatch { values: number[]; norm: number; sum: number }
interface MotionFeature { x: number; y: number; score: number }
interface MotionMatch { x: number; y: number; score: number; margin?: number }
interface OwnedMotionSource { source: Float32Array; width: number; height: number; footprint: Float32Array }
interface PreparedMotionTarget extends OwnedMotionSource { bounds: Readonly<ArImageMotionBounds>; selected: MotionFeature[] }
interface ResamplingWorkspace {
    local: Float32Array; phase: Float32Array;
    x0: Int32Array; x1: Int32Array; xf: Float64Array;
    y0: Int32Array; y1: Int32Array; yf: Float64Array;
}
const RESAMPLING_MARGIN = 17;
const RESAMPLING_SIDE = RESAMPLING_MARGIN * 2 + 1;
// 搜索边缘命中会被拒绝；允许的整数搜索、亚像素修正、4像素模板和双线性邻点只需中心外11格。
const RESAMPLING_PHASE_MARGIN = 11;
const RESAMPLING_PHASE_SIDE = RESAMPLING_PHASE_MARGIN * 2 + 1;
const RESAMPLING_PHASES = [
    { dx: -.5, dy: -.5, x: 0, y: 0 }, { dx: 0, dy: -.5, x: 1, y: 0 }, { dx: .5, dy: -.5, x: 2, y: 0 },
    { dx: -.5, dy: 0, x: 0, y: 1 }, { dx: .5, dy: 0, x: 2, y: 1 },
    { dx: -.5, dy: .5, x: 0, y: 2 }, { dx: 0, dy: .5, x: 1, y: 2 }, { dx: .5, dy: .5, x: 2, y: 2 },
] as const;
function createResamplingWorkspace(): ResamplingWorkspace {
    const side = RESAMPLING_SIDE, coordinateLength = side * 3;
    return { local: new Float32Array(side * side), phase: new Float32Array(RESAMPLING_PHASE_SIDE * RESAMPLING_PHASE_SIDE),
        x0: new Int32Array(coordinateLength), x1: new Int32Array(coordinateLength), xf: new Float64Array(coordinateLength),
        y0: new Int32Array(coordinateLength), y1: new Int32Array(coordinateLength), yf: new Float64Array(coordinateLength) };
}

/** 图像运动候选的纯计算层；调用方仍须验证源帧身份、时效与可见性。 */
function sample(data: Float32Array, width: number, height: number, x: number, y: number): number {
    if (x < 0 || y < 0 || x > width - 1 || y > height - 1)
        return NaN;
    const xx = Math.floor(x), yy = Math.floor(y), xf = x - xx, yf = y - yy;
    const x1 = Math.min(width - 1, xx + 1), y1 = Math.min(height - 1, yy + 1);
    return (data[yy * width + xx] * (1 - xf) + data[yy * width + x1] * xf) * (1 - yf) + (data[y1 * width + xx] * (1 - xf) + data[y1 * width + x1] * xf) * yf;
}
export function rgbaLuminance(data: Uint8Array | Uint8ClampedArray, width: number, height: number): Float32Array {
    if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.length !== width * height * 4)
        throw new RangeError('uint8 RGBA required');
    const out = new Float32Array(width * height);
    for (let i = 0; i < out.length; i++)
        out[i] = data[i * 4] * .2126 + data[i * 4 + 1] * .7152 + data[i * 4 + 2] * .0722;
    return out;
}
function patch(data: Float32Array, width: number, height: number, x: number, y: number, radius: number): MotionPatch | null {
    const values: number[] = [], sum = { value: 0 };
    for (let yy = -radius; yy <= radius; yy++)
        for (let xx = -radius; xx <= radius; xx++) {
            const value = sample(data, width, height, x + xx, y + yy);
            if (!Number.isFinite(value))
                return null;
            values.push(value);
            sum.value += value;
        }
    const mean = sum.value / values.length;
    let norm = 0;
    for (let i = 0; i < values.length; i++) {
        values[i] -= mean;
        norm += values[i] * values[i];
    }
    if (norm < values.length * 4)
        return null;
    return { values, norm, sum: values.reduce((sum, value) => sum + value, 0) };
}
function correlation(template: MotionPatch, data: Float32Array, width: number, height: number, x: number, y: number, radius: number): number {
    const p = patch(data, width, height, x, y, radius);
    if (!p)
        return -Infinity;
    let dot = 0;
    for (let i = 0; i < p.values.length; i++)
        dot += p.values[i] * template.values[i];
    return dot / Math.sqrt(p.norm * template.norm);
}
function featureScore(data: Float32Array, width: number, x: number, y: number): number {
    let xx = 0, xy = 0, yy = 0;
    for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
            const i = (y + dy) * width + x + dx, gx = (data[i + 1] - data[i - 1]) / 2, gy = (data[i + width] - data[i - width]) / 2;
            xx += gx * gx;
            xy += gx * gy;
            yy += gy * gy;
        }
    return (xx + yy - Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)) / 2;
}
export function samplingFootprint(data: Float32Array, width: number, height: number): Float32Array {
    const temp = new Float32Array(data.length), out = new Float32Array(data.length);
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            temp[i] = (data[y * width + Math.max(0, x - 1)] + 2 * data[i] + data[y * width + Math.min(width - 1, x + 1)]) / 4;
        }
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            out[i] = (temp[Math.max(0, y - 1) * width + x] + 2 * temp[i] + temp[Math.min(height - 1, y + 1) * width + x]) / 4;
        }
    return out;
}
function uniqueAt(source: Float32Array, current: Float32Array, width: number, height: number, x: number, y: number): boolean {
    const radius = 4, search = 12, template = patch(source, width, height, x, y, radius);
    if (!template)
        return false;
    const center = integerCorrelation(template, current, width, height, x, y, radius);
    if (center < .92)
        return false;
    // 先沿原扫描首行快速拒绝明显重复图案，避免为已知歧义构建完整分数表。
    let second = -Infinity;
    for (let dx = -search; dx <= search; dx++) {
        second = Math.max(second, integerCorrelation(template, current, width, height, x + dx, y - search, radius));
        if (center - second < .025) return false;
    }
    const side = (radius + search) * 2 + 1, local = new Float64Array(side * side);
    for (let yy = 0; yy < side; yy++) for (let xx = 0; xx < side; xx++) local[yy * side + xx] = current[(y - radius - search + yy) * width + x - radius - search + xx];
    const scores = computeWindowScores(template, local, side, search);
    for (let dy = -search + 1; dy <= search; dy++)
        for (let dx = -search; dx <= search; dx++) {
            if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1)
                continue;
            second = Math.max(second, scores ? scores[(dy + search) * (search * 2 + 1) + dx + search] : integerCorrelation(template, current, width, height, x + dx, y + dy, radius));
            if (center - second < .025)
                return false;
        }
    return true;
}
function integerCorrelation(template: MotionPatch, data: Float32Array, width: number, height: number, x: number, y: number, radius: number): number {
    if (x - radius < 0 || y - radius < 0 || x + radius >= width || y + radius >= height)
        return -Infinity;
    let sum = 0, square = 0, dot = 0, k = 0;
    const templateSum = template.sum;
    for (let yy = -radius; yy <= radius; yy++)
        for (let xx = -radius; xx <= radius; xx++) {
            const value = data[(y + yy) * width + x + xx], t = template.values[k++];
            sum += value;
            square += value * value;
            dot += value * t;
        }
    const norm = square - sum * sum / template.values.length;
    if (norm < template.values.length * 4)
        return -Infinity;
    return (dot - sum / template.values.length * templateSum) / Math.sqrt(norm * template.norm);
}
/** 仅用源像素检验八种对称半像素相位；局部窗口与整帧重采样数学相同，不保存额外整帧。 */
function resamplingStable(source: Float32Array, width: number, height: number, x: number, y: number, workspace: ResamplingWorkspace): boolean {
    const margin = RESAMPLING_MARGIN, side = RESAMPLING_SIDE;
    const { local, phase, x0, x1, xf, y0, y1, yf } = workspace;
    for (let yy = 0; yy < side; yy++) for (let xx = 0; xx < side; xx++) {
        local[yy * side + xx] = source[(y + yy - margin) * width + x + xx - margin];
    }
    const template = patch(local, side, side, margin, margin, 4);
    if (!template) return false;
    for (let offset = 0; offset < 3; offset++) {
        const dx = (offset - 1) * .5, dy = (offset - 1) * .5, base = offset * side;
        for (let xx = 0; xx < side; xx++) {
            const sx = x + xx - margin - dx, index = base + xx;
            if (sx < 0 || sx > width - 1) { x0[index] = -1; continue; }
            const sourceX = Math.floor(sx);
            x0[index] = sourceX;
            x1[index] = Math.min(width - 1, sourceX + 1);
            xf[index] = sx - sourceX;
        }
        for (let yy = 0; yy < side; yy++) {
            const sy = y + yy - margin - dy, index = base + yy;
            if (sy < 0 || sy > height - 1) { y0[index] = -1; continue; }
            const sourceY = Math.floor(sy);
            y0[index] = sourceY;
            y1[index] = Math.min(height - 1, sourceY + 1);
            yf[index] = sy - sourceY;
        }
    }
    const phaseOrigin = margin - RESAMPLING_PHASE_MARGIN, phaseCenter = margin - phaseOrigin;
    for (const { dx, dy, x: xOffset, y: yOffset } of RESAMPLING_PHASES) {
        for (let yy = 0; yy < RESAMPLING_PHASE_SIDE; yy++) {
            const sourceY = yy + phaseOrigin, yIndex = yOffset * side + sourceY;
            const row = yy * RESAMPLING_PHASE_SIDE, sourceY0 = y0[yIndex];
            if (sourceY0 < 0) { phase.fill(0, row, row + RESAMPLING_PHASE_SIDE); continue; }
            const sourceY1 = y1[yIndex], fractionY = yf[yIndex];
            for (let xx = 0; xx < RESAMPLING_PHASE_SIDE; xx++) {
                const sourceX = xx + phaseOrigin, xIndex = xOffset * side + sourceX, sourceX0 = x0[xIndex];
                if (sourceX0 < 0) { phase[row + xx] = 0; continue; }
                const sourceX1 = x1[xIndex], fractionX = xf[xIndex];
                const value = (source[sourceY0 * width + sourceX0] * (1 - fractionX) +
                    source[sourceY0 * width + sourceX1] * fractionX) * (1 - fractionY) +
                    (source[sourceY1 * width + sourceX0] * (1 - fractionX) +
                        source[sourceY1 * width + sourceX1] * fractionX) * fractionY;
                phase[row + xx] = Number.isFinite(value) ? value : 0;
            }
        }
        const forward = match(template, phase, RESAMPLING_PHASE_SIDE, RESAMPLING_PHASE_SIDE, phaseCenter, phaseCenter);
        if (!forward || Math.hypot(forward.x + phaseOrigin - margin - dx, forward.y + phaseOrigin - margin - dy) > .5) return false;
        const forwardX = forward.x + phaseOrigin, forwardY = forward.y + phaseOrigin;
        const reverse = patch(phase, RESAMPLING_PHASE_SIDE, RESAMPLING_PHASE_SIDE, forward.x, forward.y, 4);
        const backward = reverse ? match(reverse, local, side, side, forwardX, forwardY) : null;
        if (!backward || Math.hypot(backward.x - margin, backward.y - margin) > .5) return false;
    }
    return true;
}
function features(data: Float32Array, footprint: Float32Array, width: number, height: number, bounds: ArImageMotionBounds): MotionFeature[] {
    const margin = 17, x0 = Math.max(margin, Math.floor(bounds.x)), y0 = Math.max(margin, Math.floor(bounds.y));
    const x1 = Math.min(width - margin - 1, Math.ceil(bounds.x + bounds.width)), y1 = Math.min(height - margin - 1, Math.ceil(bounds.y + bounds.height));
    const candidates: MotionFeature[] = [];
    for (let y = y0; y <= y1; y += 2)
        for (let x = x0; x <= x1; x += 2) {
            const score = featureScore(data, width, x, y);
            if (score >= 100)
                candidates.push({ x, y, score });
        }
    candidates.sort((a, b) => b.score - a.score || a.y - b.y || a.x - b.x);
    const selected: MotionFeature[] = [];
    for (const c of candidates) {
        if (!selected.every(p => (c.x - p.x) ** 2 + (c.y - p.y) ** 2 >= 36))
            continue;
        if (!uniqueAt(data, data, width, height, c.x, c.y) || !uniqueAt(data, footprint, width, height, c.x, c.y) || !uniqueAt(footprint, data, width, height, c.x, c.y))
            continue;
        selected.push(c);
        if (selected.length >= 20)
            break;
    }
    // 只筛选既有最多20点，不回填新点；与冻结八相位资格保持同一源分母。
    if (!selected.length) return selected;
    // 单次目标准备内串行复用完整相位工作区；同步匹配不会留存这些暂存视图。
    const workspace = createResamplingWorkspace();
    return selected.filter(point => resamplingStable(data, width, height, point.x, point.y, workspace));
}
/** 梯度窗口复用每列/行坐标，像素插值仍沿用原表达式及运算顺序。 */
function fillSamplingWindow(data: Float32Array, width: number, height: number, x: number, y: number,
    radius: number, offsetX: number, offsetY: number, out: Float64Array, columns: Float64Array): boolean {
    const side = radius * 2 + 1;
    for (let column = 0; column < side; column++) {
        const sx = x + (column - radius) + offsetX;
        if (!Number.isFinite(sx) || sx < 0 || sx > width - 1) return false;
        const xx = Math.floor(sx);
        columns[column * 3] = xx;
        columns[column * 3 + 1] = Math.min(width - 1, xx + 1);
        columns[column * 3 + 2] = sx - xx;
    }
    let index = 0;
    for (let row = 0; row < side; row++) {
        const sy = y + (row - radius) + offsetY;
        if (!Number.isFinite(sy) || sy < 0 || sy > height - 1) return false;
        const yy = Math.floor(sy), yf = sy - yy, first = yy * width, second = Math.min(height - 1, yy + 1) * width;
        for (let column = 0; column < side; column++) {
            const xx = columns[column * 3], x1 = columns[column * 3 + 1], xf = columns[column * 3 + 2];
            const value = (data[first + xx] * (1 - xf) + data[first + x1] * xf) * (1 - yf) +
                (data[second + xx] * (1 - xf) + data[second + x1] * xf) * yf;
            if (!Number.isFinite(value)) return false;
            out[index++] = value;
        }
    }
    return true;
}
function refine(template: MotionPatch, data: Float32Array, width: number, height: number, x: number, y: number, radius: number): MotionMatch | null {
    const count = (radius * 2 + 1) ** 2, gx = new Float64Array(count), gy = new Float64Array(count);
    const plus = new Float64Array(count), minus = new Float64Array(count), columns = new Float64Array((radius * 2 + 1) * 3);
    for (let iteration = 0; iteration < 12; iteration++) {
        const p = patch(data, width, height, x, y, radius);
        if (!p) return null;
        if (!fillSamplingWindow(data, width, height, x, y, radius, .5, 0, plus, columns) ||
            !fillSamplingWindow(data, width, height, x, y, radius, -.5, 0, minus, columns)) return null;
        let mx = 0, my = 0, dot = 0;
        for (let i = 0; i < count; i++) { gx[i] = plus[i] - minus[i]; if (!Number.isFinite(gx[i])) return null; mx += gx[i]; }
        if (!fillSamplingWindow(data, width, height, x, y, radius, 0, .5, plus, columns) ||
            !fillSamplingWindow(data, width, height, x, y, radius, 0, -.5, minus, columns)) return null;
        for (let i = 0; i < count; i++) { gy[i] = plus[i] - minus[i]; if (!Number.isFinite(gy[i])) return null; my += gy[i]; }
        mx /= gx.length;
        my /= gy.length;
        let tx = 0, ty = 0;
        for (let i = 0; i < gx.length; i++) {
            gx[i] -= mx;
            gy[i] -= my;
            tx += gx[i] * template.values[i];
            ty += gy[i] * template.values[i];
            dot += p.values[i] * template.values[i];
        }
        const gain = dot / template.norm;
        let hxx = 0, hxy = 0, hyy = 0, bx = 0, by = 0;
        for (let i = 0; i < gx.length; i++) {
            const dx = gx[i] - tx / template.norm * template.values[i], dy = gy[i] - ty / template.norm * template.values[i], residual = p.values[i] - gain * template.values[i];
            hxx += dx * dx;
            hxy += dx * dy;
            hyy += dy * dy;
            bx += dx * residual;
            by += dy * residual;
        }
        const determinant = hxx * hyy - hxy * hxy;
        if (determinant < 1e-6)
            return null;
        const dx = Math.max(-.75, Math.min(.75, (-hyy * bx + hxy * by) / determinant));
        const dy = Math.max(-.75, Math.min(.75, (hxy * bx - hxx * by) / determinant));
        x += dx;
        y += dy;
        if (dx * dx + dy * dy < 1e-6)
            break;
    }
    return { x, y, score: correlation(template, data, width, height, x, y, radius) };
}
function match(template: MotionPatch, data: Float32Array, width: number, height: number, x: number, y: number): MotionMatch | null {
    const radius = 4, search = 6, scoreSide = search * 2 + 1, scores = new Float64Array(scoreSide * scoreSide);
    let bestDx = 0, bestDy = 0, bestScore = -Infinity;
    const windowRadius = radius + search, side = windowRadius * 2 + 1, window = new Float64Array(side * side);
    for (let yy = -windowRadius; yy <= windowRadius; yy++)
        for (let xx = -windowRadius; xx <= windowRadius; xx++) {
            const value = sample(data, width, height, x + xx, y + yy);
            if (!Number.isFinite(value))
                return null;
            window[(yy + windowRadius) * side + xx + windowRadius] = value;
        }
    const cachedScores = computeWindowScores(template, window);
    const windowCorrelation = (dx: number, dy: number) => {
        let sum = 0, square = 0, dot = 0, k = 0;
        const templateSum = template.sum;
        for (let yy = -radius; yy <= radius; yy++)
            for (let xx = -radius; xx <= radius; xx++) {
                const value = window[(dy + yy + windowRadius) * side + dx + xx + windowRadius], t = template.values[k++];
                sum += value;
                square += value * value;
                dot += value * t;
            }
        const norm = square - sum * sum / template.values.length;
        return norm < template.values.length * 4 ? -Infinity : (dot - sum / template.values.length * templateSum) / Math.sqrt(norm * template.norm);
    };
    for (let dy = -search; dy <= search; dy++)
        for (let dx = -search; dx <= search; dx++) {
            const score = cachedScores ? cachedScores[(dy + search) * scoreSide + dx + search] : windowCorrelation(dx, dy);
            scores[(dy + search) * scoreSide + dx + search] = score;
            if (score > bestScore) { bestDx = dx; bestDy = dy; bestScore = score; }
        }
    if (!Number.isFinite(bestScore) || Math.abs(bestDx) === search || Math.abs(bestDy) === search)
        return null;
    const refined = bestScore >= 1 - 1e-12 ? { x: x + bestDx, y: y + bestDy, score: bestScore } : refine(template, data, width, height, x + bestDx, y + bestDy, radius);
    if (!refined || refined.score < .92 || Math.hypot(refined.x - x - bestDx, refined.y - y - bestDy) > 1.5)
        return null;
    let second = -Infinity;
    for (let dy = -search; dy <= search; dy++)
        for (let dx = -search; dx <= search; dx++)
            if (Math.abs(dx - bestDx) > 1 || Math.abs(dy - bestDy) > 1)
                second = Math.max(second, scores[(dy + search) * scoreSide + dx + search]);
    if (refined.score - second < .025)
        return null;
    return { ...refined, margin: refined.score - second };
}
/** 独立纹理匹配后选择平移或仿射；保留旧函数名供候选接口使用。 */
export function estimateImageTranslation(source: Float32Array, current: Float32Array, width: number, height: number, bounds: ArImageMotionBounds, preparedFootprint?: Float32Array): ArImageMotionResult {
    if (!(source instanceof Float32Array) || !(current instanceof Float32Array) || source.length !== width * height || current.length !== source.length ||
        !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 32 || height < 32 ||
        !bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0)
        throw new RangeError('matching image domain and bounds required');
    const footprint = preparedFootprint ?? samplingFootprint(source, width, height);
    return estimateFromFeatures(source, current, width, height, bounds, features(source, footprint, width, height, bounds));
}
const sourceFrames: WeakMap<ArImageMotionSourceFrame, OwnedMotionSource> = new WeakMap(), preparedTargets: WeakMap<ArImageMotionTarget, PreparedMotionTarget> = new WeakMap();
/** Owns one immutable copy; no caller-owned buffer or hidden live camera object is retained. */
export function prepareImageMotionSourceFrame(source: Float32Array, width: number, height: number): ArImageMotionSourceFrame {
    if (!(source instanceof Float32Array) || source.length !== width * height || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 32 || height < 32 || !source.every(Number.isFinite))
        throw new RangeError('finite Float32 source frame required');
    const owned = Float32Array.from(source), handle = Object.freeze({ width, height });
    sourceFrames.set(handle, { source: owned, width, height, footprint: samplingFootprint(owned, width, height) });
    return handle;
}
export function prepareImageMotionTarget(frame: ArImageMotionSourceFrame, bounds: ArImageMotionBounds): ArImageMotionTarget {
    const source = sourceFrames.get(frame);
    if (!source || !bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0)
        throw new RangeError('owned source frame and positive bounds required');
    const box = Object.freeze({ ...bounds }), selected = features(source.source, source.footprint, source.width, source.height, box);
    const handle = Object.freeze({ width: source.width, height: source.height, bounds: box, features: selected.length });
    preparedTargets.set(handle, { ...source, bounds: box, selected });
    return handle;
}
export function estimatePreparedImageTranslation(target: ArImageMotionTarget, current: Float32Array): ArImageMotionResult {
    const prepared = preparedTargets.get(target);
    if (!prepared || !(current instanceof Float32Array) || current.length !== prepared.width * prepared.height)
        throw new RangeError('prepared target and matching Float32 current frame required');
    return estimateFromFeatures(prepared.source, current, prepared.width, prepared.height, prepared.bounds, prepared.selected);
}
function estimateFromFeatures(source: Float32Array, current: Float32Array, width: number, height: number, bounds: ArImageMotionBounds, selected: MotionFeature[]): ArImageMotionResult {
    const matched: (MotionFeature & {
        dx: number;
        dy: number;
    })[] = [];
    for (const p of selected) {
        const template = patch(source, width, height, p.x, p.y, 4);
        if (!template)
            continue;
        const forward = match(template, current, width, height, p.x, p.y);
        if (!forward)
            continue;
        const reverseTemplate = patch(current, width, height, forward.x, forward.y, 4);
        if (!reverseTemplate)
            continue;
        const backward = match(reverseTemplate, source, width, height, forward.x, forward.y);
        if (!backward || Math.hypot(backward.x - p.x, backward.y - p.y) > .5)
            continue;
        matched.push({ ...p, dx: forward.x - p.x, dy: forward.y - p.y, score: forward.score });
    }
    return selectImageMotion(selected.length, matched, bounds);
}
