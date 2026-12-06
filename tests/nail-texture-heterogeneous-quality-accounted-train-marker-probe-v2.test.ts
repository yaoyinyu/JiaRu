import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";

test("纯原图组输入预检保持完整分母、保护角色与配对失败", () => {
  const result = spawnSync("python", ["-X", "utf8", "tests/heterogeneous-quality-accounted-train-marker-probe-v2_test.py"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran 14 tests/);
});
