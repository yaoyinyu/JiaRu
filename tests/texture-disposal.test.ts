import assert from "node:assert/strict";
import test from "node:test";
import { disposeAllTextures } from "../src/lib/texture.ts";

test("退出试戴时五指共享纹理只释放一次，独立纹理分别释放", () => {
  let sharedCloses = 0;
  let otherCloses = 0;
  const shared = { close: () => { sharedCloses++; } } as ImageBitmap;
  const other = { close: () => { otherCloses++; } } as ImageBitmap;
  disposeAllTextures([shared, shared, shared, shared, shared, null, other, undefined]);
  assert.equal(sharedCloses, 1);
  assert.equal(otherCloses, 1);
});
