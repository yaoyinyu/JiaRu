import {
  advanceArAnonymousNailTrack,
  arAnonymousMasksOverlap,
  getArAnonymousNailRender,
  type ArAnonymousNailCanvasTransform,
  type ArAnonymousNailOptions,
  type ArAnonymousNailRender,
  type ArAnonymousNailTrack,
} from "./ar-anonymous-nail.ts";
import { getArSegEvidenceRejectionReason, type ArSegFrameIdentity, type ArSegMask } from "./ar-seg-mask.ts";
import type { ArSegKeyframeResponse } from "./nail-texture-recognition/stage-a-coarse.ts";
import { getArSegMaskRunRectangles } from "./ar-seg-projection.ts";
import { getArSegProjectionConflicts } from "./ar-seg-projection-conflicts.ts";

const MAX_ANONYMOUS_NAILS = 10;

interface Bounds { left: number; top: number; right: number; bottom: number }

export interface ArAnonymousNailTarget {
  /** Local mask identity only; it carries no hand or finger ownership. */
  id: number;
  instanceIndex: number;
  track: ArAnonymousNailTrack;
  bounds: Bounds;
}

export interface ArAnonymousNailsState {
  response: ArSegKeyframeResponse;
  targets: ArAnonymousNailTarget[];
  nextId: number;
}

export interface ArAnonymousNailTargetRender extends ArAnonymousNailRender {
  id: number;
  instanceIndex: number;
}

function overlaps(a: Bounds, b: Bounds) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function maskBounds(mask: ArSegMask): Bounds {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (let i = 0; i < mask.data.length; i++) {
    if (!mask.data[i]) continue;
    const x = mask.originX + i % mask.width * mask.scaleX;
    const y = mask.originY + Math.floor(i / mask.width) * mask.scaleY;
    if (x + mask.scaleX <= 0 || y + mask.scaleY <= 0 || x >= mask.sourceWidth || y >= mask.sourceHeight) continue;
    left = Math.min(left, Math.max(0, x)); right = Math.max(right, Math.min(mask.sourceWidth, x + mask.scaleX));
    top = Math.min(top, Math.max(0, y)); bottom = Math.max(bottom, Math.min(mask.sourceHeight, y + mask.scaleY));
  }
  return { left, top, right, bottom };
}

function masksOverlap(a: ArAnonymousNailTarget, b: ArAnonymousNailTarget) {
  if (!overlaps(a.bounds, b.bounds)) return false;
  const first = a.track.current.instance.mask!, second = b.track.current.instance.mask!;
  return arAnonymousMasksOverlap(first, second) || arAnonymousMasksOverlap(second, first);
}

/** Each helper sees one original instance; full-response admission remains mandatory above it. */
function instanceResponse(response: ArSegKeyframeResponse, index: number): ArSegKeyframeResponse {
  return { ...response, instances: [response.instances[index]] };
}

export function advanceArAnonymousNails(
  previous: ArAnonymousNailsState | undefined,
  response: ArSegKeyframeResponse,
  current: ArSegFrameIdentity,
  options: { nowMs: number; sourceTargetCount: number; paths: ReadonlyMap<number, Path2D> },
): ArAnonymousNailsState | undefined {
  if (options.sourceTargetCount !== 0 || !Array.isArray(response.instances) ||
      response.instances.length < 1 || response.instances.length > MAX_ANONYMOUS_NAILS ||
      getArSegEvidenceRejectionReason(response, current, { nowMs: options.nowMs }) !== null) return undefined;
  if (previous && (response.sequence <= previous.response.sequence || response.mediaTime <= previous.response.mediaTime ||
      response.capturedAt <= previous.response.capturedAt)) return undefined;

  const sameSource = previous && previous.response.sessionEpoch === response.sessionEpoch &&
    previous.response.layoutKey === response.layoutKey && previous.response.sourceWidth === response.sourceWidth &&
    previous.response.sourceHeight === response.sourceHeight &&
    (response.mediaTime - previous.response.mediaTime) * 1000 <= 150 && response.capturedAt - previous.response.capturedAt <= 150;
  const oldTargets = sameSource ? previous.targets : [];
  let nextId = previous?.nextId ?? 1;
  const candidates: ArAnonymousNailTarget[] = [];
  response.instances.forEach((_, instanceIndex) => {
    const track = advanceArAnonymousNailTrack(undefined, instanceResponse(response, instanceIndex), current, {
      nowMs: options.nowMs, sourceTargetCount: 0, path: options.paths.get(instanceIndex),
    });
    if (track?.current.instance.mask) candidates.push({
      id: 0, instanceIndex, track, bounds: maskBounds(track.current.instance.mask),
    });
  });
  // Competing current masks never acquire a drawable history, including repeated duplicate detections.
  const blocked = new Set<ArAnonymousNailTarget>();
  for (let i = 0; i < candidates.length; i++) for (let j = i + 1; j < candidates.length; j++) {
    if (masksOverlap(candidates[i], candidates[j])) { blocked.add(candidates[i]); blocked.add(candidates[j]); }
  }
  const edges = candidates.map(candidate => oldTargets.filter(old => masksOverlap(candidate, old)));
  const oldDegrees = new Map<ArAnonymousNailTarget, number>();
  for (const matches of edges) for (const old of matches) oldDegrees.set(old, (oldDegrees.get(old) ?? 0) + 1);
  const targets = candidates.flatMap((candidate, index) => {
    if (blocked.has(candidate)) return [];
    const matches = edges[index];
    const match = matches.length === 1 && oldDegrees.get(matches[0]) === 1 ? matches[0] : undefined;
    const track = match ? advanceArAnonymousNailTrack(match.track,
      instanceResponse(response, candidate.instanceIndex), current, {
        nowMs: options.nowMs, sourceTargetCount: 0, path: candidate.track.current.path,
      }) : candidate.track;
    if (!track) return [];
    return [{ ...candidate, id: track.previous && match ? match.id : nextId++, track }];
  });
  return { response, targets, nextId };
}

function projectedBounds(bounds: Bounds, transform: ArAnonymousNailCanvasTransform): Bounds {
  const corners = [[bounds.left, bounds.top], [bounds.left, bounds.bottom],
    [bounds.right, bounds.top], [bounds.right, bounds.bottom]].map(([x, y]) => ({
    x: transform.a * x + transform.c * y + transform.e,
    y: transform.b * x + transform.d * y + transform.f,
  }));
  return { left: Math.min(...corners.map(p => p.x)), right: Math.max(...corners.map(p => p.x)),
    top: Math.min(...corners.map(p => p.y)), bottom: Math.max(...corners.map(p => p.y)) };
}

export function getArAnonymousNailRenders(
  response: ArSegKeyframeResponse,
  current: ArSegFrameIdentity,
  options: ArAnonymousNailOptions,
  state: ArAnonymousNailsState | undefined,
): ArAnonymousNailTargetRender[] {
  if (!state || state.response !== response || options.handCount !== 0 || options.sourceTargetCount !== 0 ||
      response.instances.length > MAX_ANONYMOUS_NAILS || options.availablePathCount < 1 ||
      getArSegEvidenceRejectionReason(response, current, { nowMs: options.nowMs }) !== null) return [];
  const candidates = state.targets.flatMap(target => {
    if (target.track.current.instance !== response.instances[target.instanceIndex]) return [];
    const render = getArAnonymousNailRender(instanceResponse(response, target.instanceIndex), current,
      { ...options, availablePathCount: 1 }, target.track);
    return render ? [{ ...render, id: target.id, instanceIndex: target.instanceIndex,
      bounds: projectedBounds(target.bounds, render.sourceTransform) }] : [];
  });
  const contourConflicts = options.contourEnabled ? getArSegProjectionConflicts(candidates.map(candidate => {
    const instance = response.instances[candidate.instanceIndex];
    const contour = instance.contour?.length ? instance.contour : undefined;
    return { projection: candidate.sourceTransform, contour,
      runs: contour ? [] : getArSegMaskRunRectangles(instance.mask) };
  })) : new Set<number>();
  // Withhold both predictions when their projected bounds meet: no duplicate blend or crossed targets.
  return candidates.filter((candidate, index) => !contourConflicts.has(index) && !candidates.some((other, otherIndex) =>
    otherIndex !== index && overlaps(candidate.bounds, other.bounds)));
}
