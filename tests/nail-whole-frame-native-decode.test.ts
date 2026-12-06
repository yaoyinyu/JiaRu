import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("完整原图解码保留实际留边、独立缩放和空输出", () => {
  const result = spawnSync("python", ["-X", "utf8", "tests/whole-frame-native-decode_test.py"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran 5 tests/);
});
