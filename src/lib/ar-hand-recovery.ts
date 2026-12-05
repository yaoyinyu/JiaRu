import { bboxFromLandmarks, type RoiBox } from "./ar-roi-tracking.ts";
import {
  createArHandIdentityTracker,
  type ArHandIdentityDetection,
} from "./ar-hand-identity.ts";

export interface ArHandRecoveryInput {
  /** 严格递增的源视频时间，单位秒。 */
  mediaTime: number;
  hands: readonly ArHandIdentityDetection[];
  /** 摄像头、源尺寸或布局改变时传入新版本，以清空旧轨迹。 */
  layoutVersion?: string | number;
}

export interface ArHandRecoveryDetection {
  handId: string;
  box: RoiBox;
}

export interface ArHandRecoveryUpdate {
  /** 本帧主跟踪路径检测到的手及其稳定身份。 */
  detected: ArHandRecoveryDetection[];
  /** 当前唯一待恢复的缺失手；没有合格目标时为 null。 */
  target: ArHandRecoveryDetection | null;
}

interface RecoveryTrack {
  handId: string;
  box: RoiBox;
  lastSeen: number;
  missingFrames: number;
  lastRecoveryAt: number | null;
  serial: number;
}

const MAX_HANDS = 2;
const MIN_MISSING_FRAMES = 3;
const RETENTION_SECONDS = 0.75;
const RECOVERY_RETRY_SECONDS = 0.12;
const MAX_COORDINATE = 10_000;
const MIN_PALM_SCALE = 0.0001;

function validateFrame(input: ArHandRecoveryInput): void {
  if (!input || !Number.isFinite(input.mediaTime) || input.mediaTime < 0 ||
      input.mediaTime > Number.MAX_SAFE_INTEGER) {
    throw new RangeError("mediaTime must be finite, nonnegative and bounded");
  }
  if (!Array.isArray(input.hands) || input.hands.length > MAX_HANDS) {
    throw new RangeError(`A frame may contain at most ${MAX_HANDS} hands`);
  }
  if (input.layoutVersion !== undefined &&
      typeof input.layoutVersion !== "string" &&
      (typeof input.layoutVersion !== "number" || !Number.isFinite(input.layoutVersion))) {
    throw new TypeError("layoutVersion must be a string or finite number");
  }

  for (const hand of input.hands) {
    if (!hand || !Array.isArray(hand.landmarks) || hand.landmarks.length !== 21) {
      throw new TypeError("Each hand must contain exactly 21 source-video landmarks");
    }
    if (hand.handedness !== undefined && hand.handedness !== null && typeof hand.handedness !== "string") {
      throw new TypeError("Handedness must be a string or null");
    }
    for (const point of hand.landmarks) {
      if (!point || ![point.x, point.y, ...(point.z === undefined ? [] : [point.z])].every(
        value => Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE,
      )) throw new TypeError("Hand landmarks must contain finite, bounded coordinates");
    }
    const anchors = [0, 5, 9, 13, 17].map(index => hand.landmarks[index]);
    const width = Math.hypot(anchors[1].x - anchors[4].x, anchors[1].y - anchors[4].y);
    const length = Math.hypot(anchors[0].x - anchors[2].x, anchors[0].y - anchors[2].y);
    if (Math.max(width, length) < MIN_PALM_SCALE) throw new TypeError("Hand palm geometry is degenerate");
  }
}

function copyDetection(track: RecoveryTrack): ArHandRecoveryDetection {
  return { handId: track.handId, box: { ...track.box } };
}

function validDetection(detection: ArHandIdentityDetection): boolean {
  if (!detection || !Array.isArray(detection.landmarks) || detection.landmarks.length !== 21) return false;
  return detection.landmarks.every(point => point &&
    [point.x, point.y, ...(point.z === undefined ? [] : [point.z])].every(
      value => Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE,
    ));
}

function tightBounds(detection: ArHandIdentityDetection): RoiBox | null {
  if (!validDetection(detection)) return null;
  const xs = detection.landmarks.map(point => point.x);
  const ys = detection.landmarks.map(point => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  if (right <= x || bottom <= y) return null;
  return { x, y, w: right - x, h: bottom - y };
}

/**
 * Accept an ROI hand only when its center remains near the requested box and
 * its bounds do not substantially duplicate a hand from the primary pass.
 */
export function mergeArHandRecovery(
  primaryHands: readonly ArHandIdentityDetection[],
  recoveredHand: ArHandIdentityDetection,
  targetBox: Readonly<RoiBox>,
): ArHandIdentityDetection | null {
  if (!Array.isArray(primaryHands) || !validDetection(recoveredHand) ||
      !targetBox || ![targetBox.x, targetBox.y, targetBox.w, targetBox.h].every(Number.isFinite) ||
      targetBox.w <= 0 || targetBox.h <= 0 || targetBox.x < 0 || targetBox.y < 0 ||
      targetBox.x + targetBox.w > 1 || targetBox.y + targetBox.h > 1 ||
      primaryHands.some(hand => !validDetection(hand))) return null;

  const recoveredBounds = tightBounds(recoveredHand);
  if (!recoveredBounds) return null;
  const centerX = recoveredHand.landmarks.reduce((sum, point) => sum + point.x, 0) / 21;
  const centerY = recoveredHand.landmarks.reduce((sum, point) => sum + point.y, 0) / 21;
  const pad = 0.25;
  if (centerX < targetBox.x - pad || centerX > targetBox.x + targetBox.w + pad ||
      centerY < targetBox.y - pad || centerY > targetBox.y + targetBox.h + pad) return null;

  for (const primaryHand of primaryHands) {
    const primaryBounds = tightBounds(primaryHand);
    if (!primaryBounds) return null;
    const overlapWidth = Math.max(0, Math.min(
      recoveredBounds.x + recoveredBounds.w, primaryBounds.x + primaryBounds.w,
    ) - Math.max(recoveredBounds.x, primaryBounds.x));
    const overlapHeight = Math.max(0, Math.min(
      recoveredBounds.y + recoveredBounds.h, primaryBounds.y + primaryBounds.h,
    ) - Math.max(recoveredBounds.y, primaryBounds.y));
    const smallerArea = Math.min(
      recoveredBounds.w * recoveredBounds.h,
      primaryBounds.w * primaryBounds.h,
    );
    if (smallerArea <= 0 || (overlapWidth * overlapHeight) / smallerArea > 0.65) return null;
  }

  return recoveredHand;
}

/**
 * Selects one stale hand ROI at a time while keeping its identity observer
 * separate from the renderer's identity and per-finger state.
 */
export function createArHandRecoverySelector() {
  const identityTracker = createArHandIdentityTracker({
    maxHands: MAX_HANDS,
    retentionSeconds: RETENTION_SECONDS,
  });
  const tracks = new Map<string, RecoveryTrack>();
  let previousMediaTime: number | undefined;
  let layoutVersion: string | number | undefined;
  let layoutVersionInitialized = false;
  let serial = 0;
  let lastSelectedSerial = 0;

  function reset(): void {
    identityTracker.reset();
    tracks.clear();
    previousMediaTime = undefined;
    layoutVersion = undefined;
    layoutVersionInitialized = false;
    lastSelectedSerial = 0;
  }

  function update(input: ArHandRecoveryInput): ArHandRecoveryUpdate {
    // Validate before a layout/gap reset so malformed frames cannot erase good state.
    validateFrame(input);

    if (previousMediaTime !== undefined && input.layoutVersion === layoutVersion &&
        input.mediaTime <= previousMediaTime) {
      throw new RangeError("mediaTime must be strictly increasing within a layout");
    }

    const layoutChanged = layoutVersionInitialized && input.layoutVersion !== layoutVersion;
    const longGap = previousMediaTime !== undefined && input.mediaTime - previousMediaTime > RETENTION_SECONDS;
    if (layoutChanged || longGap) {
      identityTracker.reset();
      tracks.clear();
      lastSelectedSerial = 0;
    }

    const observed = identityTracker.update({ mediaTime: input.mediaTime, hands: input.hands });
    const detected: ArHandRecoveryDetection[] = [];
    const seen = new Set<string>();

    for (const assignment of observed.assignments) {
      const detection = input.hands[assignment.detectionIndex];
      const box = bboxFromLandmarks(detection.landmarks);
      if (!box) {
        tracks.delete(assignment.handId);
        continue;
      }
      seen.add(assignment.handId);
      const track = tracks.get(assignment.handId);
      if (track) {
        track.box = box;
        track.lastSeen = input.mediaTime;
        track.missingFrames = 0;
        track.lastRecoveryAt = null;
      } else {
        serial += 1;
        tracks.set(assignment.handId, {
          handId: assignment.handId,
          box,
          lastSeen: input.mediaTime,
          missingFrames: 0,
          lastRecoveryAt: null,
          serial,
        });
      }
      const current = tracks.get(assignment.handId);
      if (current) detected.push(copyDetection(current));
    }

    for (const [handId, track] of tracks) {
      if (seen.has(handId)) continue;
      track.missingFrames += 1;
      if (input.mediaTime - track.lastSeen > RETENTION_SECONDS) tracks.delete(handId);
    }

    const eligible = [...tracks.values()]
      .filter(track => track.missingFrames >= MIN_MISSING_FRAMES &&
        input.mediaTime - track.lastSeen <= RETENTION_SECONDS &&
        (track.lastRecoveryAt === null ||
          input.mediaTime - track.lastRecoveryAt + 1e-9 >= RECOVERY_RETRY_SECONDS))
      .sort((first, second) => first.serial - second.serial);
    const targetTrack = eligible.find(track => track.serial > lastSelectedSerial) ?? eligible[0] ?? null;
    if (targetTrack) {
      targetTrack.lastRecoveryAt = input.mediaTime;
      lastSelectedSerial = targetTrack.serial;
    }

    previousMediaTime = input.mediaTime;
    layoutVersion = input.layoutVersion;
    layoutVersionInitialized = true;
    return { detected, target: targetTrack ? copyDetection(targetTrack) : null };
  }

  return { update, reset };
}
