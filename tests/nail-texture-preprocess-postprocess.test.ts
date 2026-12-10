import assert from "node:assert/strict";
import test from "node:test";
import { flattenDetectionRows } from "../src/lib/nail-texture-recognition/postprocess.ts";
import { createArSegMask, hasUsableArSegMask } from "../src/lib/ar-seg-mask.ts";
import { getArSegMaskContourPolygons } from "../src/lib/ar-seg-contour.ts";
import {
  estimateMaskPrincipalAngle,
  postprocessNailTextureDetections,
  preprocessNailTextureImage,
  stabilizeNailTextureCandidateAngles,
} from "../src/lib/nail-texture-recognition/index.ts";

// 2×1 源在双线性映射下恰取整数列（sx=0/1，fx=0，右列触发 sx≥srcW−1 钳边），期望值与最近邻一致。
test("dense detection admission preserves full-row decoding, ties and non-finite normalization", () => {
  const preprocess = preprocessNailTextureImage({ width: 32, height: 24, data: new Uint8ClampedArray(32 * 24 * 4) }, 32);
  const attributes = 7, count = 31;
  const data = new Float32Array(attributes * count);
  for (let index = 0; index < count; index++) {
    const row = [3 + index % 6 * 5, 5 + Math.floor(index / 6) * 4, 3, 4,
      [.2, .35, .5, .9][index % 4], Math.sin(index), Math.cos(index)];
    row.forEach((value, channel) => { data[channel * count + index] = value; });
  }
  for (const [channel, index, value] of [[0, 1, NaN], [1, 2, -0], [2, 3, 0], [3, 4, Infinity],
    [4, 5, NaN], [4, 6, Infinity], [5, 7, NaN], [6, 8, -0]]) data[channel * count + index] = value;
  const proto = { dims: [1, 2, 8, 8], data: Float32Array.from({ length: 128 }, (_, i) => Math.sin(i * .7)) };
  for (const suppliedData of [data, data.slice(0, -1), Array.from(data)]) {
    const det = { dims: [1, attributes, count], data: suppliedData };
    const rows = flattenDetectionRows(det).map(([cx, cy, width, length, score, ...coefficients]) =>
      ({ cx, cy, width, length, score, coefficients }));
    for (const includeLowConfidenceCandidates of [false, true]) for (const includeMaskProbabilities of [false, true]) {
      const options = { maxCandidates: 10, scoreThreshold: .35, includeLowConfidenceCandidates, includeMaskProbabilities };
      const actual = postprocessNailTextureDetections({ det, proto }, preprocess, options);
      const expected = postprocessNailTextureDetections({ proto }, preprocess, { ...options, detectionRows: rows });
      assert.deepEqual(actual, expected);
    }
  }
});

test("optional continuous mask samples preserve candidate selection, binary pixels and crop bounds", () => {
  const pre = preprocessNailTextureImage({ width: 16, height: 8, data: new Uint8ClampedArray(512) }, 16);
  const outputs = { proto: { dims: [1, 1, 4, 4], data: Float32Array.from([
    9, 9, 9, 9, -2, 2, 4, -4, -3, 3, 5, -5, 9, 9, 9, 9,
  ]) } };
  const options = { detectionRows: [{ cx: 6, cy: 8, width: 3, length: 2, score: 0.9, coefficients: [1] }] };
  const legacy = postprocessNailTextureDetections(outputs, pre, options);
  const continuous = postprocessNailTextureDetections(outputs, pre, { ...options, includeMaskProbabilities: true });
  assert.equal(continuous.length, 1);
  const { probabilities, probabilityThreshold, ...mask } = continuous[0].mask!;
  assert.ok(probabilities);
  assert.equal(probabilityThreshold, undefined);
  assert.deepEqual({ ...continuous[0], mask }, legacy[0]);
  assert.equal(legacy[0].mask?.probabilities, undefined);
  assert.equal(mask.width, 4);
  assert.equal(mask.height, 2);
  assert.deepEqual(Array.from(mask.data), [0, 1, 0, 0, 0, 1, 0, 0]);
  assert.equal(probabilities[3], 0); // outside the model box, even though the prototype is nonzero
  assert.ok(probabilities[1] > 0.8 && probabilities[1] < 0.9);
});

test("连续概率的float32舍入保持微负、零和微正原二值判定，整甲轮廓有效", () => {
  const pre = preprocessNailTextureImage({ width: 16, height: 16, data: new Uint8ClampedArray(1024) }, 16);
  for (const activation of [-1e-7, -1e-8, 0, 1e-8, 1e-7]) {
    const data = new Float32Array(64).fill(2);
    data[18] = activation;
    const outputs = { proto: { dims: [1, 1, 8, 8], data } };
    const options = { detectionRows: [{ cx: 6, cy: 6, width: 4, length: 4, score: 0.9, coefficients: [1] }] };
    const [legacy] = postprocessNailTextureDetections(outputs, pre, options);
    const [candidate] = postprocessNailTextureDetections(outputs, pre, { ...options, includeMaskProbabilities: true });
    const { probabilities, probabilityThreshold, ...binaryMask } = candidate.mask!;
    assert.ok(probabilities instanceof Float32Array);
    assert.deepEqual({ ...candidate, mask: binaryMask }, legacy);
    assert.equal(probabilities[18] >= 0.5, !!binaryMask.data[18], `activation=${activation}`);
    const mask = createArSegMask(candidate.mask, {
      originalWidth: 16, originalHeight: 16, inputSize: 16,
      resizedWidth: 16, resizedHeight: 16, padLeft: 0, padTop: 0,
      prototypeWidth: 8, prototypeHeight: 8,
    });
    assert.equal(probabilityThreshold, undefined);
    assert.ok(getArSegMaskContourPolygons(mask, probabilities).length > 0);
    const invalid = probabilities.slice();
    invalid[18] = NaN;
    assert.deepEqual(getArSegMaskContourPolygons(mask, invalid), []);
    invalid[18] = binaryMask.data[18] ? 0 : 1;
    assert.deepEqual(getArSegMaskContourPolygons(mask, invalid), []);
  }
});

test("可选概率在相邻非默认阈值及端点保持原二值字节", () => {
  const pre = preprocessNailTextureImage({ width: 16, height: 16, data: new Uint8ClampedArray(1024) }, 16);
  for (const threshold of [0, 0.3, 0.5, 0.7, Number.MIN_VALUE, 1]) {
    const boundary = Math.log(threshold / (1 - threshold));
    for (const activation of Number.isFinite(boundary)
      ? [boundary - 1e-7, boundary - 1e-8, boundary, boundary + 1e-8, boundary + 1e-7, -1000, 1000]
      : [-1000, 1000]) {
      const outputs = { proto: { dims: [1, 1, 8, 8], data: new Float32Array(64).fill(activation) } };
      const options = { maskThreshold: threshold,
        detectionRows: [{ cx: 6, cy: 6, width: 4, length: 4, score: 0.9, coefficients: [1] }] };
      const [legacy] = postprocessNailTextureDetections(outputs, pre, options);
      const [candidate] = postprocessNailTextureDetections(outputs, pre, { ...options, includeMaskProbabilities: true });
      assert.deepEqual(candidate.mask!.data, legacy.mask!.data);
      assert.equal(candidate.mask!.probabilityThreshold, threshold === 0.5 ? undefined : threshold);
      for (const index of [18, 19, 26, 27]) {
        const probability = candidate.mask!.probabilities![index];
        assert.ok(Number.isFinite(probability) && probability >= 0 && probability <= 1);
        assert.equal(probability >= threshold, !!legacy.mask!.data[index], `threshold=${threshold}, activation=${activation}`);
      }
      const mapped = createArSegMask(candidate.mask, {
        originalWidth: 16, originalHeight: 16, inputSize: 16,
        resizedWidth: 16, resizedHeight: 16, padLeft: 0, padTop: 0,
        prototypeWidth: 8, prototypeHeight: 8,
      });
      assert.equal(mapped?.probabilityThreshold, threshold === 0.5 ? undefined : threshold);
      assert.ok(mapped && !("probabilities" in mapped), "大概率数组只保留在当前解码路径");
      const contours = getArSegMaskContourPolygons(mapped, candidate.mask!.probabilities);
      const continuousDecisionMatches = candidate.mask!.probabilities!.every((probability, index) =>
        (probability >= threshold) === !!legacy.mask!.data[index]);
      assert.equal(contours.length > 0, continuousDecisionMatches && legacy.mask!.data.some(value => value > 0),
        `contour threshold=${threshold}, activation=${activation}`);
    }
  }
  const defaultMask = postprocessNailTextureDetections({ proto: {
    dims: [1, 1, 8, 8], data: new Float32Array(64).fill(2),
  } }, pre, { detectionRows: [{ cx: 6, cy: 6, width: 4, length: 4, score: 0.9, coefficients: [1] }] })[0].mask!;
  assert.equal(defaultMask.probabilities, undefined);
  assert.equal(defaultMask.probabilityThreshold, undefined);
});

test("letterbox四侧纯画外和仅触边检测框保留候选但输出空mask，部分可见保留", () => {
  for (const horizontal of [false, true]) {
    const sourceWidth = horizontal ? 8 : 16, sourceHeight = horizontal ? 16 : 8;
    const pre = preprocessNailTextureImage({ width: sourceWidth, height: sourceHeight,
      data: new Uint8ClampedArray(sourceWidth * sourceHeight * 4) }, 16);
    for (const [position, visible] of [[0, false], [2, false], [3, false],
      [4, true], [5, true], [11, true], [12, true], [13, false], [14, false], [16, false]] as const) {
      for (const includeMaskProbabilities of [false, true]) {
        const row = { cx: horizontal ? position : 6, cy: horizontal ? 6 : position,
          width: horizontal ? 2 : 4, length: horizontal ? 4 : 2, score: 0.9, coefficients: [1] };
        const [candidate] = postprocessNailTextureDetections({ proto: {
          dims: [1, 1, 8, 8], data: new Float32Array(64).fill(2),
        } }, pre, { detectionRows: [row], includeMaskProbabilities });
        assert.ok(candidate, "候选身份及分数保留");
        assert.equal(candidate.id, "model-1");
        assert.equal(candidate.score, 0.9);
        const mask = createArSegMask(candidate.mask, {
          originalWidth: sourceWidth, originalHeight: sourceHeight, inputSize: 16,
          resizedWidth: pre.resizedWidth!, resizedHeight: pre.resizedHeight!,
          padLeft: pre.padLeft!, padTop: pre.padTop!, prototypeWidth: 8, prototypeHeight: 8,
        });
        assert.equal(hasUsableArSegMask(mask), visible, `horizontal=${horizontal}, position=${position}`);
        if (!visible) {
          assert.ok(candidate.mask!.data.every(value => value === 0));
          assert.ok(candidate.mask!.probabilities?.every(value => value === 0) ?? true);
        }
      }
    }
  }
});

test("preprocessNailTextureImage preserves every uint8 normalization value", () => {
  const data = new Uint8ClampedArray(256 * 4);
  for (let value = 0; value < 256; value++) {
    data[value * 4] = value;
    data[value * 4 + 1] = 255 - value;
    data[value * 4 + 2] = (value * 13) % 256;
  }
  const result = preprocessNailTextureImage({ width: 256, height: 1, data }, 256);
  const expected = new Float32Array(3 * 256 * 256).fill(114 / 255);
  for (let channel = 0; channel < 3; channel++) {
    for (let value = 0; value < 256; value++) {
      expected[channel * 256 * 256 + 127 * 256 + value] = data[value * 4 + channel] / 255;
    }
  }
  assert.deepEqual(result.tensorData, expected);
});

test("preprocessNailTextureImage keeps one-row and one-column edge pixels across repeated resizes", () => {
  for (const [width, height] of [[1, 7], [7, 1], [1, 1], [1, 7]]) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let pixel = 0; pixel < width * height; pixel++) {
      data.set([31, 127, 255, 255], pixel * 4);
    }
    const result = preprocessNailTextureImage({ width, height, data }, 23);
    for (let channel = 0; channel < 3; channel++) {
      for (let y = 0; y < result.resizedHeight!; y++) {
        for (let x = 0; x < result.resizedWidth!; x++) {
          const index = channel * 23 * 23 + (y + result.padTop!) * 23 + x + result.padLeft!;
          assert.equal(result.tensorData[index], Math.fround([31, 127, 255][channel] / 255));
        }
      }
    }
  }
});

test("preprocessNailTextureImage creates CHW float tensor", () => {
  const source = {
    width: 2,
    height: 1,
    data: new Uint8ClampedArray([
      255, 0, 0, 255,
      0, 128, 255, 255,
    ]),
  };
  const result = preprocessNailTextureImage(source, 2);
  assert.deepEqual(result.tensorShape, [1, 3, 2, 2]);
  assert.equal(result.tensorData[0], 1);
  assert.equal(result.tensorData[4], 0);
  assert.ok(result.tensorData[8] >= 0 && result.tensorData[8] <= 1);
});

// 4×2 横向图的 sx/sy 全为整数（fx=fy=0），上下各补一行 114/255 padding；期望值与最近邻一致。
test("preprocessNailTextureImage letterboxes landscape input without stretching", () => {
  const source = {
    width: 4,
    height: 2,
    data: new Uint8ClampedArray([
      255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255,
      0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255,
    ]),
  };

  const result = preprocessNailTextureImage(source, 4);

  assert.equal(result.resizeScale, 1);
  assert.equal(result.resizedWidth, 4);
  assert.equal(result.resizedHeight, 2);
  assert.equal(result.padLeft, 0);
  assert.equal(result.padTop, 1);
  assert.ok(Math.abs(result.tensorData[0] - 114 / 255) < 1e-6);
  assert.equal(result.tensorData[4], 1);
  assert.equal(result.tensorData[16 + 8], 1);
});

// 2×2 → 2×2 恒等：sx = fround((x+0.5)·1 − 0.5) = x 为整数列，fx/fy 全为 0，输出与源逐像素相同。
test("preprocessNailTextureImage keeps a 2x2 to 2x2 mapping identical under bilinear resampling", () => {
  const source = {
    width: 2,
    height: 2,
    data: new Uint8ClampedArray([
      10, 20, 30, 255,
      40, 50, 60, 255,
      70, 80, 90, 255,
      110, 120, 130, 255,
    ]),
  };
  const result = preprocessNailTextureImage(source, 2);
  const channelValues = [
    [10, 40, 70, 110], // R：像素顺序 (0,0) (1,0) (0,1) (1,1)
    [20, 50, 80, 120], // G
    [30, 60, 90, 130], // B
  ];
  for (let channel = 0; channel < 3; channel++) {
    for (let index = 0; index < 4; index++) {
      assert.equal(
        result.tensorData[channel * 4 + index],
        Math.fround(channelValues[channel][index] / 255)
      );
    }
  }
});

// 4×4 → 2×2：sx = fround((x+0.5)·2 − 0.5) = 0.5/2.5，fx=fy=0.5 的四邻域均值；
// dst(0,0) 与 dst(1,1) 混到 0/255 棋盘上 → 均值 127.5 → Math.round(127.5) = 128。
test("preprocessNailTextureImage downsamples 4x4 to 2x2 with bilinear averaging", () => {
  const source = { width: 4, height: 4, data: new Uint8ClampedArray(4 * 4 * 4) };
  const red = [
    [0, 255, 0, 0],
    [0, 255, 0, 0],
    [0, 0, 0, 255],
    [0, 0, 0, 255],
  ];
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const offset = (y * 4 + x) * 4;
      source.data[offset] = red[y][x];
      source.data[offset + 3] = 255;
    }
  }

  const result = preprocessNailTextureImage(source, 2);

  assert.equal(result.resizedWidth, 2);
  assert.equal(result.resizedHeight, 2);
  assert.equal(result.padLeft, 0);
  assert.equal(result.padTop, 0);
  // R 通道：dst(0,0)=dst(1,1)=128/255，dst(1,0)=dst(0,1)=0；G/B 全 0。
  assert.equal(result.tensorData[0], Math.fround(128 / 255));
  assert.equal(result.tensorData[1], 0);
  assert.equal(result.tensorData[2], 0);
  assert.equal(result.tensorData[3], Math.fround(128 / 255));
  for (let index = 4; index < 12; index++) {
    assert.equal(result.tensorData[index], 0);
  }
});

// 2×2 → 4×4：sx = (x+0.5)·0.5 − 0.5 → x=0 取 −0.25（负向钳边 fx=0）、x=3 取 1.25（≥srcW−1 钳边），
// x=1/2 取 0.25/0.75 真插值。R 通道水平渐变 → 每行 [0,64,191,255]/255（64=round(63.75)、191=round(191.25)），
// G 通道垂直渐变 → 每行 [255,191,64,0]/255，B 全 0。
test("preprocessNailTextureImage upscales 2x2 to 4x4 with bilinear weights and edge clamping", () => {
  const source = {
    width: 2,
    height: 2,
    data: new Uint8ClampedArray([
      0, 255, 0, 255,
      255, 255, 0, 255,
      0, 0, 0, 255,
      255, 0, 0, 255,
    ]),
  };

  const result = preprocessNailTextureImage(source, 4);

  assert.equal(result.resizeScale, 2);
  assert.equal(result.resizedWidth, 4);
  assert.equal(result.resizedHeight, 4);
  const redExpected = [0, 64, 191, 255];
  const greenExpected = [255, 191, 64, 0];
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      assert.equal(result.tensorData[y * 4 + x], Math.fround(redExpected[x] / 255));
      assert.equal(result.tensorData[16 + y * 4 + x], Math.fround(greenExpected[y] / 255));
      assert.equal(result.tensorData[32 + y * 4 + x], 0);
    }
  }
});

test("postprocessNailTextureDetections reverses letterbox padding", () => {
  const preprocess = preprocessNailTextureImage(
    {
      width: 400,
      height: 200,
      data: new Uint8ClampedArray(400 * 200 * 4),
    },
    640
  );

  const [candidate] = postprocessNailTextureDetections(
    {
      output0: {
        dims: [1, 1, 6],
        data: new Float32Array([320, 320, 96, 128, 0.95, 0]),
      },
    },
    preprocess
  );

  assert.ok(Math.abs(candidate.cx - 200) < 0.01);
  assert.ok(Math.abs(candidate.cy - 100) < 0.01);
  assert.ok(Math.abs(candidate.width - 60) < 0.01);
  assert.ok(Math.abs(candidate.length - 80) < 0.01);
});

test("postprocessNailTextureDetections transposes channel-major Ultralytics rows", () => {
  const preprocess = {
    inputSize: 640,
    originalWidth: 640,
    originalHeight: 640,
    scaleX: 1,
    scaleY: 1,
    tensorData: new Float32Array(),
    tensorShape: [1, 3, 640, 640] as [1, 3, number, number],
  };

  const candidates = postprocessNailTextureDetections(
    {
      output0: {
        dims: [1, 6, 2],
        data: new Float32Array([
          120, 360,
          160, 180,
          60, 58,
          100, 96,
          0.95, 0.82,
          0, 0,
        ]),
      },
    },
    preprocess
  );

  assert.equal(candidates.length, 2);
  assert.ok(Math.abs(candidates[0].cx - 120) < 0.01);
  assert.ok(Math.abs(candidates[1].cx - 360) < 0.01);
  assert.equal(candidates[0].confidence, "high");
});

test("postprocessNailTextureDetections maps model rows to candidates", () => {
  const preprocess = {
    inputSize: 640,
    originalWidth: 860,
    originalHeight: 645,
    scaleX: 860 / 640,
    scaleY: 645 / 640,
    tensorData: new Float32Array(),
    tensorShape: [1, 3, 640, 640] as [1, 3, number, number],
  };

  const candidates = postprocessNailTextureDetections(
    {
      output0: {
        dims: [1, 2, 6],
        data: new Float32Array([
          100, 120, 60, 100, 0.9, 0,
          260, 140, 55, 95, 0.6, 0,
        ]),
      },
    },
    preprocess
  );

  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].source, "model");
  assert.equal(candidates[0].suggestedFinger, null);
  assert.ok(candidates[0].cx < candidates[1].cx);
  assert.equal(candidates[0].confidence, "high");
  assert.equal(candidates[1].confidence, "medium");
});

test("postprocessNailTextureDetections respects maxCandidates option", () => {
  const preprocess = {
    inputSize: 640,
    originalWidth: 860,
    originalHeight: 645,
    scaleX: 860 / 640,
    scaleY: 645 / 640,
    tensorData: new Float32Array(),
    tensorShape: [1, 3, 640, 640] as [1, 3, number, number],
  };

  const candidates = postprocessNailTextureDetections(
    {
      output0: {
        dims: [1, 3, 6],
        data: new Float32Array([
          100, 120, 60, 100, 0.95, 0,
          260, 140, 55, 95, 0.85, 0,
          420, 160, 52, 92, 0.75, 0,
        ]),
      },
    },
    preprocess,
    { maxCandidates: 2 }
  );

  assert.equal(candidates.length, 2);
});

test("postprocessNailTextureDetections suppresses duplicate model rows", () => {
  const preprocess = {
    inputSize: 640,
    originalWidth: 640,
    originalHeight: 640,
    scaleX: 1,
    scaleY: 1,
    tensorData: new Float32Array(),
    tensorShape: [1, 3, 640, 640] as [1, 3, number, number],
  };

  const candidates = postprocessNailTextureDetections(
    {
      output0: {
        dims: [1, 3, 6],
        data: new Float32Array([
          120, 160, 60, 100, 0.94, 0,
          123, 162, 58, 98, 0.82, 0,
          260, 160, 58, 98, 0.78, 0,
        ]),
      },
    },
    preprocess
  );

  assert.equal(candidates.length, 2);
  assert.ok(candidates.some((candidate) => Math.abs(candidate.cx - 120) < 0.01));
  assert.ok(candidates.some((candidate) => Math.abs(candidate.cx - 260) < 0.01));
});

test("postprocessNailTextureDetections can expose low-score rows for debug mode", () => {
  const preprocess = {
    inputSize: 640,
    originalWidth: 640,
    originalHeight: 640,
    scaleX: 1,
    scaleY: 1,
    tensorData: new Float32Array(),
    tensorShape: [1, 3, 640, 640] as [1, 3, number, number],
  };

  const outputs = {
    output0: {
      dims: [1, 1, 6],
      data: new Float32Array([120, 160, 60, 100, 0.28, 0]),
    },
  };

  assert.equal(postprocessNailTextureDetections(outputs, preprocess).length, 0);

  const debugCandidates = postprocessNailTextureDetections(outputs, preprocess, {
    includeLowConfidenceCandidates: true,
  });

  assert.equal(debugCandidates.length, 1);
  assert.equal(debugCandidates[0].confidence, "low");
  assert.ok(debugCandidates[0].warnings?.includes("low_score_debug_candidate"));
});

test("postprocessNailTextureDetections defaults to keeping up to 10 candidates", () => {
  const preprocess = {
    inputSize: 640,
    originalWidth: 640,
    originalHeight: 640,
    scaleX: 1,
    scaleY: 1,
    tensorData: new Float32Array(),
    tensorShape: [1, 3, 640, 640] as [1, 3, number, number],
  };

  const rows: number[] = [];
  for (let index = 0; index < 12; index++) {
    rows.push(40 + index * 20, 120 + index * 5, 48, 88, 0.95 - index * 0.01, 0);
  }

  const candidates = postprocessNailTextureDetections(
    {
      output0: {
        dims: [1, 12, 6],
        data: new Float32Array(rows),
      },
    },
    preprocess
  );

  assert.equal(candidates.length, 10);
});

test("postprocessNailTextureDetections keeps finger suggestions null for 1 to 3 candidates", () => {
  const preprocess = {
    inputSize: 640,
    originalWidth: 640,
    originalHeight: 640,
    scaleX: 1,
    scaleY: 1,
    tensorData: new Float32Array(),
    tensorShape: [1, 3, 640, 640] as [1, 3, number, number],
  };

  const candidates = postprocessNailTextureDetections(
    {
      output0: {
        dims: [1, 3, 6],
        data: new Float32Array([
          120, 120, 60, 100, 0.95, 0,
          260, 140, 55, 95, 0.85, 0,
          420, 160, 52, 92, 0.75, 0,
        ]),
      },
    },
    preprocess
  );

  assert.deepEqual(candidates.map((candidate) => candidate.suggestedFinger), [null, null, null]);
});

test("postprocessNailTextureDetections maps 4 candidates to index through pinky", () => {
  const preprocess = {
    inputSize: 640,
    originalWidth: 640,
    originalHeight: 640,
    scaleX: 1,
    scaleY: 1,
    tensorData: new Float32Array(),
    tensorShape: [1, 3, 640, 640] as [1, 3, number, number],
  };

  const candidates = postprocessNailTextureDetections(
    {
      output0: {
        dims: [1, 4, 6],
        data: new Float32Array([
          80, 120, 60, 100, 0.98, 0,
          180, 130, 58, 96, 0.91, 0,
          280, 140, 55, 92, 0.84, 0,
          380, 150, 52, 88, 0.77, 0,
        ]),
      },
    },
    preprocess
  );

  assert.deepEqual(candidates.map((candidate) => candidate.suggestedFinger), [1, 2, 3, 4]);
});

test("estimateMaskPrincipalAngle and postprocess keep a stable mask-derived angle", () => {
  const angle = estimateMaskPrincipalAngle({
    width: 5,
    height: 5,
    data: new Uint8Array([
      0, 0, 0, 0, 0,
      0, 1, 1, 1, 0,
      0, 1, 1, 1, 0,
      0, 0, 0, 0, 0,
      0, 0, 0, 0, 0,
    ]),
    originX: 0,
    originY: 0,
    scale: 1,
  });

  assert.ok(typeof angle === "number");
  assert.ok(Math.abs(Math.abs(angle ?? 0) - Math.PI / 2) < 0.15);

  const preprocess = {
    inputSize: 640,
    originalWidth: 640,
    originalHeight: 640,
    scaleX: 1,
    scaleY: 1,
    tensorData: new Float32Array(),
    tensorShape: [1, 3, 640, 640] as [1, 3, number, number],
  };

  const candidates = postprocessNailTextureDetections(
    {
      output0: {
        dims: [1, 1, 6],
        data: new Float32Array([320, 320, 260, 60, 0.95, 1]),
      },
      output1: {
        dims: [1, 1, 8, 8],
        data: new Float32Array([
          -8, -8, -8, -8, -8, -8, -8, -8,
          -8, -8, -8, -8, -8, -8, -8, -8,
          -8, -8, -8, -8, -8, -8, -8, -8,
          -8, -8, 8, 8, 8, 8, -8, -8,
          -8, -8, -8, -8, -8, -8, -8, -8,
          -8, -8, -8, -8, -8, -8, -8, -8,
          -8, -8, -8, -8, -8, -8, -8, -8,
          -8, -8, -8, -8, -8, -8, -8, -8,
        ]),
      },
    },
    preprocess
  );

  assert.equal(candidates.length, 1);
  assert.ok(Math.abs(Math.abs(candidates[0].angle) - Math.PI / 2) < 0.2);
});

test("stabilizeNailTextureCandidateAngles borrows group angle for ambiguous candidates", () => {
  const stabilized = stabilizeNailTextureCandidateAngles(
    [
      {
        id: "model-1",
        cx: 120,
        cy: 200,
        width: 48,
        length: 120,
        angle: Math.PI / 2,
        score: 0.88,
        confidence: "high",
        source: "model",
        suggestedFinger: null,
      },
      {
        id: "model-2",
        cx: 260,
        cy: 210,
        width: 80,
        length: 84,
        angle: 0,
        score: 0.82,
        confidence: "high",
        source: "model",
        suggestedFinger: null,
      },
    ],
    [{ reliable: true }, { reliable: false }]
  );

  assert.ok(Math.abs(Math.abs(stabilized[1].angle) - Math.PI / 2) < 0.01);
  assert.ok(stabilized[1].warnings?.includes("angle_stabilized_from_group"));
});

test("postprocessNailTextureDetections defaults ambiguous no-mask candidates to vertical angle", () => {
  const preprocess = {
    inputSize: 640,
    originalWidth: 860,
    originalHeight: 645,
    scaleX: 860 / 640,
    scaleY: 645 / 640,
    tensorData: new Float32Array(),
    tensorShape: [1, 3, 640, 640] as [1, 3, number, number],
  };

  const candidates = postprocessNailTextureDetections(
    {
      output0: {
        dims: [1, 1, 6],
        data: new Float32Array([320, 320, 78, 80, 0.91, 0]),
      },
    },
    preprocess
  );

  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].angle, 0);
  assert.ok(candidates[0].warnings?.includes("angle_defaulted_vertical"));
});
