import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";

test("整组参考评分覆盖原图边缘、漏甲、身份及RAW保真", () => {
  const result = spawnSync("python", ["-X", "utf8", "tests/reference-nail-components_test.py"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran 12 tests/);
});
