import type { ArHandRenderState, ArFingerSmoothing } from "./ar-hand-render-state.ts";
import { computeFingerNailOrientation, computeThumbNailOrientation, fingerJointPoints, NAIL_MCPS, type FingerNailOrientation, type Vec3 } from "./ar-nail-orientation.ts";
import { NAIL_TIPS, NAIL_DIPS, NAIL_PIPS, type NailLandmark } from "./nail-geometry.ts";
import { copyArSegFrameIdentity, type ArSegFrameIdentity } from "./ar-seg-mask.ts";

export interface ArFingerPose {
  joints: ArFingerSmoothing;
  orientation: FingerNailOrientation | null;
}

export interface ArFingerPoseFrame {
  bindingId: string;
  identity: ArSegFrameIdentity;
  canvasWidth: number;
  canvasHeight: number;
  zScale: number;
  fingers: (ArFingerPose | null)[];
}

export interface ArFingerPoseOptions {
  thumbFlexion?: boolean;
}

function smooth(previous: number, current: number): number {
  return Number.isFinite(previous) ? previous + (current - previous) * 0.66 : current;
}

/** Advance all four joints once for a source frame, then freeze their shared pose. */
export function prepareArFingerPose<Layer, Adjustment>(
  state: ArHandRenderState<Layer, Adjustment>,
  finger: number,
  landmarks: readonly NailLandmark[],
  width: number,
  height: number,
  zScale: number,
  normal: Vec3 | null,
  sequence?: number,
  translation?: { x: number; y: number },
  options?: ArFingerPoseOptions,
): ArFingerPose | null {
  const indices = { tip: NAIL_TIPS[finger], dip: NAIL_DIPS[finger], pip: NAIL_PIPS[finger], mcp: NAIL_MCPS[finger] };
  if (!state.active || !state.smooth[finger] || !landmarks[indices.tip] || !landmarks[indices.dip]) return null;
  const joints = state.smooth[finger];
  if (sequence === undefined || state.smoothingSequence[finger] !== sequence) {
    for (const key of ["tip", "dip", "pip", "mcp"] as const) {
      const point = joints[key];
      if (translation) {
        point.x += translation.x / width;
        point.y += translation.y / height;
      }
      const raw = landmarks[indices[key]];
      if (!raw) continue;
      point.x = smooth(point.x, raw.x);
      point.y = smooth(point.y, raw.y);
      point.z = smooth(point.z, raw.z ?? 0);
    }
    state.smoothingSequence[finger] = sequence;
  }
  const snapshot = { tip: { ...joints.tip }, dip: { ...joints.dip }, pip: { ...joints.pip }, mcp: { ...joints.mcp } };
  return {
    joints: snapshot,
    orientation: normal ? (finger === 0 && options?.thumbFlexion ? computeThumbNailOrientation : computeFingerNailOrientation)(fingerJointPoints(landmarks, finger, snapshot), normal,
      { x: width, y: height, z: zScale }) : null,
  };
}

export function prepareArFingerPoseFrame<Layer, Adjustment>(
  state: ArHandRenderState<Layer, Adjustment>,
  landmarks: readonly NailLandmark[],
  identity: ArSegFrameIdentity,
  width: number,
  height: number,
  zScale: number,
  normal: Vec3 | null,
  translation?: { x: number; y: number },
  options?: ArFingerPoseOptions,
): ArFingerPoseFrame {
  return {
    bindingId: state.bindingId, identity: copyArSegFrameIdentity(identity), canvasWidth: width, canvasHeight: height, zScale,
    fingers: Array.from({ length: 5 }, (_, finger) =>
      prepareArFingerPose(state, finger, landmarks, width, height, zScale, normal, identity.sequence, translation, options)),
  };
}

export function isArFingerPoseFrameCurrent(pose: ArFingerPoseFrame, bindingId: string, identity: ArSegFrameIdentity): boolean {
  return pose.bindingId === bindingId && Object.keys(pose.identity).every(key =>
    pose.identity[key as keyof ArSegFrameIdentity] === identity[key as keyof ArSegFrameIdentity]);
}

export function isArFingerPoseBackFacing(pose: ArFingerPose | null | undefined): boolean {
  return !!pose?.orientation && !pose.orientation.facingCamera && !pose.orientation.edgeOn;
}
