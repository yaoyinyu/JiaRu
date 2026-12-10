import type { HandOrientation } from "./ar-hand-orientation.ts";
import type { NailGeometry } from "./nail-geometry.ts";
import type { ArNailSurface } from "./ar-nail-surface.ts";

export interface ArFingerSmoothing {
  tip: { x: number; y: number; z: number };
  dip: { x: number; y: number; z: number };
  pip: { x: number; y: number; z: number };
  mcp: { x: number; y: number; z: number };
}

/** A binding owns every value that may outlive one detected frame. */
export interface ArHandRenderState<Layer, Adjustment> {
  bindingId: string;
  active: boolean;
  smooth: ArFingerSmoothing[];
  visibility: number[];
  geometry: (NailGeometry | null)[];
  surfaces: (ArNailSurface | undefined)[];
  /** A late pixel result can repaint a tracked frame without advancing its filters twice. */
  smoothingSequence: (number | undefined)[];
  visibilitySequence: (number | undefined)[];
  geometrySequence: (number | undefined)[];
  layers: (Layer | null)[];
  palmDepth: number;
  orientation: HandOrientation;
  orientationCandidate: { orientation: Exclude<HandOrientation, "none">; frames: number };
  previousPalmFrame?: {
    points: { x: number; y: number }[];
    mediaTime: number;
    layout: string;
  };
  calibration: { scale: number; offset: number; adjustments?: readonly Adjustment[] };
  /** Global scale/offset changes invalidate every finger. */
  calibrationVersion: number;
  fingerCalibrationVersions: number[];
}

export function createArHandRenderState<Layer, Adjustment>(
  bindingId: string,
): ArHandRenderState<Layer, Adjustment> {
  if (!bindingId) throw new TypeError("A hand render binding is required");
  return {
    bindingId, active: true,
    smooth: Array.from({ length: 5 }, () => ({
      tip: { x: NaN, y: NaN, z: NaN },
      dip: { x: NaN, y: NaN, z: NaN },
      pip: { x: NaN, y: NaN, z: NaN },
      mcp: { x: NaN, y: NaN, z: NaN },
    })),
    visibility: Array<number>(5).fill(NaN),
    geometry: Array<NailGeometry | null>(5).fill(null),
    surfaces: Array<ArNailSurface | undefined>(5).fill(undefined),
    smoothingSequence: Array<number | undefined>(5).fill(undefined),
    visibilitySequence: Array<number | undefined>(5).fill(undefined),
    geometrySequence: Array<number | undefined>(5).fill(undefined),
    layers: Array<Layer | null>(5).fill(null),
    palmDepth: NaN,
    orientation: "none",
    orientationCandidate: { orientation: "ambiguous", frames: 0 },
    calibration: { scale: 1, offset: 0 },
    calibrationVersion: 0,
    fingerCalibrationVersions: Array<number>(5).fill(0),
  };
}

/** Both counters only increase, so their sum identifies this finger's calibration. */
export function getArHandFingerCalibrationVersion<Layer, Adjustment>(
  state: ArHandRenderState<Layer, Adjustment>,
  finger: number,
): number {
  return state.calibrationVersion + state.fingerCalibrationVersions[finger];
}

export function updateArHandCalibration<Layer, Adjustment>(
  state: ArHandRenderState<Layer, Adjustment>,
  next: ArHandRenderState<Layer, Adjustment>["calibration"],
): void {
  if (!state.active) return;
  const previous = state.calibration;
  if (previous.scale !== next.scale || previous.offset !== next.offset) state.calibrationVersion++;
  for (let finger = 0; finger < 5; finger++) {
    if (JSON.stringify(previous.adjustments?.[finger]) !== JSON.stringify(next.adjustments?.[finger])) {
      state.fingerCalibrationVersions[finger]++;
    }
  }
  state.calibration = next;
}

export function arHandFingerKey(bindingId: string, finger: number): string {
  if (!bindingId || !Number.isInteger(finger) || finger < 0 || finger > 4) {
    throw new RangeError("A hand binding and finger 0..4 are required");
  }
  return `${bindingId}:${finger}`;
}

/** Display-coordinate changes keep source identity and that hand's calibration. */
export function resetArHandRenderGeometry<Layer, Adjustment>(
  state: ArHandRenderState<Layer, Adjustment>,
  preserveOrientation = false,
): void {
  for (const finger of state.smooth) {
    for (const point of [finger.tip, finger.dip, finger.pip, finger.mcp]) point.x = point.y = point.z = NaN;
  }
  state.visibility.fill(NaN);
  state.geometry.fill(null);
  state.surfaces.fill(undefined);
  state.smoothingSequence.fill(undefined);
  state.visibilitySequence.fill(undefined);
  state.geometrySequence.fill(undefined);
  if (!preserveOrientation) {
    state.palmDepth = NaN;
    state.orientation = "none";
    state.orientationCandidate = { orientation: "ambiguous", frames: 0 };
  }
  state.previousPalmFrame = undefined;
}

/** Invalidate before releasing resources, so late asynchronous work fails closed. */
export function retireArHandRenderState<Layer, Adjustment>(
  state: ArHandRenderState<Layer, Adjustment>,
  releaseLayer: (layer: Layer) => void,
): void {
  if (!state.active) return;
  state.active = false;
  for (const layer of state.layers) if (layer !== null) releaseLayer(layer);
  state.layers.fill(null);
  state.geometry.fill(null);
  state.surfaces.fill(undefined);
  state.smoothingSequence.fill(undefined);
  state.visibilitySequence.fill(undefined);
  state.geometrySequence.fill(undefined);
  state.visibility.fill(NaN);
  state.previousPalmFrame = undefined;
  state.calibration = { scale: 1, offset: 0 };
}
