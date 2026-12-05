/** A point in the unmirrored, normalized source-video coordinate system. */
export interface ArHandIdentityLandmark {
  x: number;
  y: number;
  z?: number;
}

export interface ArHandIdentityDetection {
  landmarks: readonly ArHandIdentityLandmark[];
  handedness?: string | null;
}

export interface ArHandIdentityOptions {
  maxHands?: 1 | 2;
  /** Source-video seconds. A longer gap always retires the state binding. */
  maxContinuousGapSeconds?: number;
  /** Source-video seconds during which a missing trajectory may be reacquired. */
  retentionSeconds?: number;
  /** Geometric matching cost, primarily measured in palm widths. */
  maxMatchCost?: number;
  /** Near-equal assignments are treated as ambiguous, including a new identity. */
  ambiguityMargin?: number;
}

export interface ArHandIdentityAssignment {
  detectionIndex: number;
  handId: string;
  /** Key for all per-hand geometry, smoothing, material and calibration state. */
  bindingId: string;
  continuity: "new" | "continuous" | "reacquired";
  resetState: boolean;
  ambiguous: boolean;
}

export interface ArHandIdentityUpdate {
  assignments: ArHandIdentityAssignment[];
  /** Release these bindings immediately, including their asynchronous work. */
  retiredBindingIds: string[];
}

interface PalmFeature {
  x: number;
  y: number;
  scale: number;
  shape: number[];
  handedness: string | null;
}

interface HandTrack {
  serial: number;
  handId: string;
  bindingId: string | undefined;
  feature: PalmFeature;
  velocityX: number;
  velocityY: number;
  lastSeen: number;
}

interface Matching {
  tracks: (number | null)[];
  cost: number;
}

const PALM_ANCHORS = [0, 5, 9, 13, 17] as const;
const MAX_ABSOLUTE_COORDINATE = 10_000;
const MIN_PALM_SCALE = 0.0001;
const COST_EPSILON = 1e-9;

function positiveOption(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite positive number`);
  }
  return value;
}

function getPalmFeature(detection: ArHandIdentityDetection): PalmFeature {
  if (!detection || !Array.isArray(detection.landmarks) || detection.landmarks.length !== 21) {
    throw new TypeError("Each hand must contain exactly 21 source-video landmarks");
  }
  for (const point of detection.landmarks) {
    if (!point || ![point.x, point.y, ...(point.z === undefined ? [] : [point.z])].every(
      value => Number.isFinite(value) && Math.abs(value) <= MAX_ABSOLUTE_COORDINATE,
    )) throw new TypeError("Hand landmarks must contain finite, bounded coordinates");
  }
  if (detection.handedness !== undefined && detection.handedness !== null &&
      typeof detection.handedness !== "string") {
    throw new TypeError("Handedness must be a string or null");
  }
  const anchors = PALM_ANCHORS.map(index => detection.landmarks[index]);
  const x = anchors.reduce((sum, point) => sum + point.x, 0) / anchors.length;
  const y = anchors.reduce((sum, point) => sum + point.y, 0) / anchors.length;
  const width = Math.hypot(anchors[1].x - anchors[4].x, anchors[1].y - anchors[4].y);
  const length = Math.hypot(anchors[0].x - anchors[2].x, anchors[0].y - anchors[2].y);
  const scale = Math.max(width, length);
  if (scale < MIN_PALM_SCALE) throw new TypeError("Hand palm geometry is degenerate");
  const shape: number[] = [];
  for (let first = 0; first < anchors.length; first += 1) {
    for (let second = first + 1; second < anchors.length; second += 1) {
      shape.push(Math.hypot(
        anchors[first].x - anchors[second].x,
        anchors[first].y - anchors[second].y,
      ) / scale);
    }
  }
  const label = detection.handedness?.toLowerCase();
  return { x, y, scale, shape, handedness: label === "left" || label === "right" ? label : null };
}

/**
 * Tracks at most two hands within one camera session. Labels are weak evidence;
 * they do not identify a person. Missing observations and ambiguous assignments
 * invalidate bindings. An unobserved, geometrically identical replacement still
 * requires confirmation or an additional identity signal in the caller.
 *
 * Call reset() whenever the camera, source coordinates, layout, or backend resets.
 * Defaults are conservative engineering guards, pending real-camera validation.
 */
export function createArHandIdentityTracker(options: ArHandIdentityOptions = {}) {
  const maxHands = options.maxHands ?? 2;
  if (maxHands !== 1 && maxHands !== 2) throw new RangeError("maxHands must be 1 or 2");
  const maxContinuousGapSeconds = positiveOption(
    options.maxContinuousGapSeconds ?? 0.15, "maxContinuousGapSeconds",
  );
  const retentionSeconds = positiveOption(options.retentionSeconds ?? 0.75, "retentionSeconds");
  if (retentionSeconds < maxContinuousGapSeconds) {
    throw new RangeError("retentionSeconds must cover maxContinuousGapSeconds");
  }
  const maxMatchCost = positiveOption(options.maxMatchCost ?? 1.8, "maxMatchCost");
  const ambiguityMargin = positiveOption(options.ambiguityMargin ?? 0.15, "ambiguityMargin");
  if (ambiguityMargin >= maxMatchCost) {
    throw new RangeError("ambiguityMargin must be smaller than maxMatchCost");
  }

  let tracks: HandTrack[] = [];
  let previousMediaTime: number | undefined;
  let handSerial = 0;
  let bindingSerial = 0;

  function retire(track: HandTrack, retired: Set<string>) {
    if (track.bindingId !== undefined) retired.add(track.bindingId);
    track.bindingId = undefined;
    track.velocityX = 0;
    track.velocityY = 0;
  }

  function matchCost(track: HandTrack, feature: PalmFeature, mediaTime: number): number {
    const delta = mediaTime - track.lastSeen;
    const scale = (track.feature.scale + feature.scale) / 2;
    const scaleChange = Math.abs(Math.log(feature.scale / track.feature.scale));
    if (scaleChange > Math.log(2.5)) return Infinity;
    const predictedX = track.feature.x + track.velocityX * Math.min(delta, maxContinuousGapSeconds);
    const predictedY = track.feature.y + track.velocityY * Math.min(delta, maxContinuousGapSeconds);
    const predictedDistance = Math.hypot(predictedX - feature.x, predictedY - feature.y) / scale;
    const observedDistance = Math.hypot(track.feature.x - feature.x, track.feature.y - feature.y) / scale;
    if (observedDistance > maxMatchCost * 2) return Infinity;
    const shapeChange = feature.shape.reduce(
      (sum, value, index) => sum + Math.abs(value - track.feature.shape[index]), 0,
    ) / feature.shape.length;
    const labelCost = track.feature.handedness && feature.handedness &&
      track.feature.handedness !== feature.handedness ? 0.025 : 0;
    return predictedDistance + observedDistance * 0.2 + scaleChange * 0.75 + shapeChange * 0.2 + labelCost;
  }

  function update(input: {
    mediaTime: number;
    hands: readonly ArHandIdentityDetection[];
  }): ArHandIdentityUpdate {
    // Validate the whole frame before changing the clock, bindings or tracks.
    if (!input || !Number.isFinite(input.mediaTime) || input.mediaTime < 0 ||
        input.mediaTime > Number.MAX_SAFE_INTEGER ||
        (previousMediaTime !== undefined && input.mediaTime <= previousMediaTime)) {
      throw new RangeError("mediaTime must be finite, nonnegative and strictly increasing");
    }
    if (!Array.isArray(input.hands) || input.hands.length > maxHands) {
      throw new RangeError(`A frame may contain at most ${maxHands} hands`);
    }
    const features = input.hands.map(getPalmFeature);
    const { mediaTime } = input;
    const retired = new Set<string>();
    tracks = tracks.filter(track => {
      if (mediaTime - track.lastSeen > retentionSeconds) {
        retire(track, retired);
        return false;
      }
      if (mediaTime - track.lastSeen > maxContinuousGapSeconds) retire(track, retired);
      return true;
    });

    const costs = features.map(feature => tracks.map(track => matchCost(track, feature, mediaTime)));
    const matchings: Matching[] = [];
    function enumerate(detectionIndex: number, used: Set<number>, selected: (number | null)[], cost: number) {
      if (detectionIndex === features.length) {
        matchings.push({ tracks: selected.slice(), cost });
        return;
      }
      for (let trackIndex = 0; trackIndex < tracks.length; trackIndex += 1) {
        const candidateCost = costs[detectionIndex][trackIndex];
        if (used.has(trackIndex) || candidateCost >= maxMatchCost) continue;
        used.add(trackIndex);
        selected.push(trackIndex);
        enumerate(detectionIndex + 1, used, selected, cost + candidateCost);
        selected.pop();
        used.delete(trackIndex);
      }
      selected.push(null);
      enumerate(detectionIndex + 1, used, selected, cost + maxMatchCost);
      selected.pop();
    }
    enumerate(0, new Set(), [], 0);
    // Enumeration order provides a deterministic tie break; ties still retire bindings below.
    matchings.sort((first, second) => first.cost - second.cost);
    const best = matchings[0];
    const ambiguousDetections = new Set<number>();
    const ambiguousTracks = new Set<number>();
    for (const alternative of matchings.slice(1)) {
      if (alternative.cost - best.cost > ambiguityMargin + COST_EPSILON) break;
      alternative.tracks.forEach((trackIndex, detectionIndex) => {
        const chosen = best.tracks[detectionIndex];
        if (trackIndex === chosen) return;
        ambiguousDetections.add(detectionIndex);
        if (trackIndex !== null) ambiguousTracks.add(trackIndex);
        if (chosen !== null) ambiguousTracks.add(chosen);
      });
    }
    // An identity involved in ambiguity must never remain available for later reacquisition.
    for (const trackIndex of ambiguousTracks) retire(tracks[trackIndex], retired);
    const matchedTracks = new Set<number>();
    const assignments: ArHandIdentityAssignment[] = [];
    const created: HandTrack[] = [];
    for (let detectionIndex = 0; detectionIndex < features.length; detectionIndex += 1) {
      const feature = features[detectionIndex];
      const ambiguous = ambiguousDetections.has(detectionIndex);
      const trackIndex = best.tracks[detectionIndex];
      const track = trackIndex === null || ambiguous || ambiguousTracks.has(trackIndex)
        ? undefined : tracks[trackIndex];
      if (!track) {
        handSerial += 1;
        bindingSerial += 1;
        const newTrack: HandTrack = {
          serial: handSerial,
          handId: `hand-${handSerial}`,
          bindingId: `binding-${bindingSerial}`,
          feature,
          velocityX: 0,
          velocityY: 0,
          lastSeen: mediaTime,
        };
        created.push(newTrack);
        assignments.push({
          detectionIndex, handId: newTrack.handId, bindingId: newTrack.bindingId!,
          continuity: "new", resetState: true, ambiguous,
        });
        continue;
      }
      matchedTracks.add(trackIndex!);
      const continuous = track.bindingId !== undefined;
      const delta = mediaTime - track.lastSeen;
      let velocityX = continuous ? (feature.x - track.feature.x) / delta : 0;
      let velocityY = continuous ? (feature.y - track.feature.y) / delta : 0;
      const speed = Math.hypot(velocityX, velocityY);
      const maxSpeed = feature.scale * 12;
      if (speed > maxSpeed) {
        velocityX *= maxSpeed / speed;
        velocityY *= maxSpeed / speed;
      }
      if (!continuous) {
        bindingSerial += 1;
        track.bindingId = `binding-${bindingSerial}`;
      }
      track.feature = feature;
      track.velocityX = velocityX;
      track.velocityY = velocityY;
      track.lastSeen = mediaTime;
      assignments.push({
        detectionIndex, handId: track.handId, bindingId: track.bindingId!,
        continuity: continuous ? "continuous" : "reacquired", resetState: !continuous, ambiguous: false,
      });
    }
    tracks.forEach((track, trackIndex) => {
      if (!matchedTracks.has(trackIndex)) retire(track, retired);
    });
    tracks = tracks.filter((_, trackIndex) => !ambiguousTracks.has(trackIndex));
    tracks.push(...created);
    // Retain at most two current and two missing tracks; bursts of new hands stay bounded.
    tracks.sort((first, second) => second.lastSeen - first.lastSeen || second.serial - first.serial);
    tracks = tracks.slice(0, maxHands * 2);
    previousMediaTime = mediaTime;
    return { assignments, retiredBindingIds: [...retired] };
  }

  function reset(): Pick<ArHandIdentityUpdate, "retiredBindingIds"> {
    const retiredBindingIds = tracks.flatMap(track => track.bindingId ? [track.bindingId] : []);
    tracks = [];
    previousMediaTime = undefined;
    // Counters deliberately survive reset, preventing late work from matching a new session.
    return { retiredBindingIds };
  }

  return { update, reset, get retainedTrackCount() { return tracks.length; } };
}
