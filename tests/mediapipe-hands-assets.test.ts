import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  MEDIAPIPE_HANDS_ASSET_BASE_PATH,
  resolveMediaPipeHandsAsset,
} from "../src/lib/mediapipe-hands-assets.ts";

const requiredAssets = [
  "hands.js",
  "hands.binarypb",
  "hand_landmark_full.tflite",
  "hand_landmark_lite.tflite",
  "hands_solution_packed_assets_loader.js",
  "hands_solution_packed_assets.data",
  "hands_solution_simd_wasm_bin.js",
  "hands_solution_simd_wasm_bin.wasm",
  "hands_solution_wasm_bin.js",
  "hands_solution_wasm_bin.wasm",
] as const;

async function withOwnedPacketsFlag(value: string | undefined, action: () => void | Promise<void>) {
  const previous = process.env.NEXT_PUBLIC_MEDIAPIPE_HANDS_OWNED_PACKETS;
  try {
    if (value === undefined) delete process.env.NEXT_PUBLIC_MEDIAPIPE_HANDS_OWNED_PACKETS;
    else process.env.NEXT_PUBLIC_MEDIAPIPE_HANDS_OWNED_PACKETS = value;
    await action();
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_MEDIAPIPE_HANDS_OWNED_PACKETS;
    else process.env.NEXT_PUBLIC_MEDIAPIPE_HANDS_OWNED_PACKETS = previous;
  }
}

test("MediaPipe Hands browser runtime is self-hosted under public", async () => {
  assert.equal(MEDIAPIPE_HANDS_ASSET_BASE_PATH, "/vendor/mediapipe/hands");

  await withOwnedPacketsFlag(undefined, async () => {
    for (const fileName of requiredAssets) {
      assert.equal(
        resolveMediaPipeHandsAsset(fileName),
        `/vendor/mediapipe/hands/${fileName}`
      );
      const asset = await stat(path.resolve("public/vendor/mediapipe/hands", fileName));
      assert.ok(asset.isFile(), `${fileName} must be a file`);
      assert.ok(asset.size > 0, `${fileName} must not be empty`);
    }
  });
});

test("owned-packet runtime selection requires its explicit build flag", async () => {
  for (const flag of [undefined, "0", "false", "true"]) {
    await withOwnedPacketsFlag(flag, () => {
      for (const fileName of requiredAssets) {
        assert.equal(resolveMediaPipeHandsAsset(fileName), `/vendor/mediapipe/hands/${fileName}`);
      }
    });
  }
});

test("owned packets select only the two JavaScript runtimes and preserve SDK locateFile arguments", async () => {
  await withOwnedPacketsFlag("1", async () => {
    for (const fileName of requiredAssets) {
      const owned = fileName === "hands_solution_simd_wasm_bin.js" || fileName === "hands_solution_wasm_bin.js";
      const expected = `/vendor/mediapipe/hands/${owned ? "owned-v1/" : ""}${fileName}`;
      assert.equal(resolveMediaPipeHandsAsset(fileName), expected);
      assert.equal(Reflect.apply(resolveMediaPipeHandsAsset, undefined, [fileName, "/ignored-sdk-directory/"]), expected);
      assert((await stat(path.resolve("public" + expected))).isFile());
    }
  });
});

test("owned runtime assets reproduce from the unchanged installed SDK", () => {
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["scripts/prepare-mediapipe-hands-owned-runtime.mjs", "--check"], {
    cwd: process.cwd(), env: environment, encoding: "utf8", windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as { ok: boolean; checkOnly: boolean; files: { path: string }[] };
  assert(report.ok && report.checkOnly);
  assert.equal(report.files.length, 3);
  assert(report.files.every(file => file.path.startsWith("public/vendor/mediapipe/hands/owned-v1/")));
});

test("static image detection and live AR do not depend on a MediaPipe CDN", async () => {
  const [detectorSource, arSource] = await Promise.all([
    readFile(path.resolve("src/lib/nail-hand-geometry-detection.ts"), "utf8"),
    readFile(path.resolve("src/components/ArView.tsx"), "utf8"),
  ]);

  for (const source of [detectorSource, arSource]) {
    assert.doesNotMatch(source, /cdn\.jsdelivr\.net.*mediapipe\/hands/);
    assert.match(source, /resolveMediaPipeHandsAsset/);
  }
  assert.match(arSource, /modelComplexity:\s*1/);
});
