import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getArSegHandCrop,
  isArSegSourceCropValid,
  mapArSegCropInstancesToSource,
} from "../src/lib/ar-seg-crop.ts";

test("hand crop is clamped to the source and contains the full landmark box", () => {
  for (const box of [
    { x: 0.3, y: 0.24, w: 0.32, h: 0.48 },
    { x: 0.82, y: 0.02, w: 0.18, h: 0.4 },
    { x: 0.01, y: 0.58, w: 0.3, h: 0.42 },
  ]) {
    const crop = getArSegHandCrop(box, 620, 1080);
    assert.ok(crop);
    assert.equal(isArSegSourceCropValid(crop, 620, 1080), true);
    assert.ok(crop.x <= box.x * 620);
    assert.ok(crop.y <= box.y * 1080);
    assert.ok(crop.x + crop.width >= (box.x + box.w) * 620);
    assert.ok(crop.y + crop.height >= (box.y + box.h) * 1080);
    assert.ok(crop.width < 620 || crop.height < 1080);
  }
});

test("invalid boxes and a crop covering the whole source use the full-frame path", () => {
  assert.equal(getArSegHandCrop(null, 620, 1080), null);
  assert.equal(getArSegHandCrop({ x: 0.9, y: 0.2, w: 0.2, h: 0.3 }, 620, 1080), null);
  assert.equal(getArSegHandCrop({ x: 0, y: 0, w: 1, h: 1 }, 620, 1080), null);
  assert.equal(isArSegSourceCropValid({ x: 1, y: 0, width: 2, height: 2 }, 2, 2), false);
});

test("cropped detections, masks and contours map back to full-frame source pixels", () => {
  const crop = { x: 100, y: 200, width: 400, height: 500 };
  const [instance] = mapArSegCropInstancesToSource([{
    cx: 0.5,
    cy: 0.5,
    w: 0.2,
    h: 0.1,
    angle: 0.4,
    score: 0.9,
    mask: {
      width: 2,
      height: 1,
      data: new Uint8Array([1, 0]),
      originX: 4,
      originY: 6,
      scaleX: 3,
      scaleY: 4,
      sourceWidth: crop.width,
      sourceHeight: crop.height,
    },
    contour: [[{ x: 4, y: 6 }, { x: 8, y: 6 }, { x: 8, y: 10 }]],
  }], crop, 620, 1080);

  assert.equal(instance.cx, 300 / 620);
  assert.equal(instance.cy, 450 / 1080);
  assert.equal(instance.w, 80 / 620);
  assert.equal(instance.h, 50 / 1080);
  assert.equal(instance.mask?.originX, 104);
  assert.equal(instance.mask?.originY, 206);
  assert.equal(instance.mask?.scaleX, 3);
  assert.equal(instance.mask?.scaleY, 4);
  assert.equal(instance.mask?.sourceWidth, 620);
  assert.equal(instance.mask?.sourceHeight, 1080);
  assert.deepEqual(instance.contour, [[
    { x: 104, y: 206 }, { x: 108, y: 206 }, { x: 108, y: 210 },
  ]]);
});

test("invalid crop mapping fails closed", () => {
  assert.deepEqual(mapArSegCropInstancesToSource([{
    cx: 0.5, cy: 0.5, w: 0.2, h: 0.2,
  }], { x: 100, y: 100, width: 20, height: 20 }, 100, 100), []);
});
