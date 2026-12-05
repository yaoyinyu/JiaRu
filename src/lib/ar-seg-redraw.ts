import { isArSegEvidenceCurrent, type ArSegEvidenceLike, type ArSegFrameIdentity } from "./ar-seg-mask.ts";

/** Both tracking and pixels keep their original capture times on an asynchronous repaint. */
export function canRedrawArSegEvidence(
  evidence: ArSegEvidenceLike | undefined,
  tracking: ArSegFrameIdentity | undefined,
  current: ArSegFrameIdentity | undefined,
  nowMs: number,
): boolean {
  return !!evidence && !!tracking && !!current &&
    tracking.sessionEpoch === current.sessionEpoch && tracking.sequence === current.sequence &&
    tracking.mediaTime === current.mediaTime && tracking.capturedAt === current.capturedAt &&
    tracking.layoutKey === current.layoutKey && tracking.sourceWidth === current.sourceWidth &&
    tracking.sourceHeight === current.sourceHeight && nowMs - tracking.capturedAt < 150 &&
    isArSegEvidenceCurrent(evidence, tracking, { nowMs });
}
