import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { computeWindowScores } from "../src/lib/ar-image-motion-ncc.ts";

test("相关性内核在两类窗口上与原顺序双精度参考逐项一致", () => {
  for (const [side, search] of [[21, 6], [33, 12]]) for (const flat of [false, true]) {
    const values = Array.from({ length: 81 }, (_, i) => 70 + 25 * Math.sin(i * .31) + 11 * Math.cos(i * .27));
    const mean = values.reduce((a, b) => a + b, 0) / 81;
    for (let i = 0; i < values.length; i++) values[i] -= mean;
    const template = { values, norm: values.reduce((a, b) => a + b * b, 0), sum: values.reduce((a, b) => a + b, 0) };
    const pixels = Float64Array.from({ length: side * side }, (_, i) => flat ? 127 : 120 + 37 * Math.sin(i * .53) + 9 * Math.cos(i * .42));
    const scores = computeWindowScores(template, pixels, side, search);
    assert.ok(scores);assert.equal(scores.length, (search * 2 + 1) ** 2);
    let index = 0;
    for (let y = 0; y <= search * 2; y++) for (let x = 0; x <= search * 2; x++) {
      let sum = 0, square = 0, dot = 0, k = 0;
      for (let yy = 0; yy < 9; yy++) for (let xx = 0; xx < 9; xx++) {
        const value = pixels[(y + yy) * side + x + xx];sum += value;square += value * value;dot += value * values[k++];
      }
      const norm = square - sum * sum / 81;
      const expected = norm < 324 ? -Infinity : (dot - sum / 81 * template.sum) / Math.sqrt(norm * template.norm);
      assert.equal(scores[index++], expected);
    }
    const preserved = Float64Array.from(scores);
    computeWindowScores(template, new Float64Array(side * side).fill(128), side, search);
    assert.deepEqual(scores, preserved, "后续调用不能覆盖已返回的分数");
  }
});

test("相关性内核拒绝越界域，后端不可用时返回原JS路径", () => {
  assert.equal(computeWindowScores({ values: [1], norm: 1, sum: 1 }, new Float64Array(441)), null);
  const env = { ...process.env };delete env.NODE_TEST_CONTEXT;
  const source = `const { computeWindowScores } = await import('./src/lib/ar-image-motion-ncc.ts');
    globalThis.WebAssembly = undefined;
    const result = computeWindowScores({ values: new Array(81).fill(1), norm: 81, sum: 81 }, new Float64Array(441));
    if (result !== null) throw Error('必须回退');console.log('fallback_verified');`;
  const output = execFileSync(process.execPath, ["--no-warnings", "--experimental-strip-types", "--input-type=module", "-e", source], { env, encoding: "utf8" });
  assert.equal(output.trim(), "fallback_verified");
});

