import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("WeVis 合成图片解码、HTTP 入口与任务容量回收", () => {
  const result = spawnSync(process.env.PYTHON ?? "python", ["-B", "tests/wevis-image-ingress_test.py"], {
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8" },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /Ran \d+ tests/);
});
