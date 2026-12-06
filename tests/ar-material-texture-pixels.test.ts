import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

interface Texture {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

function harness() {
  const jobs: (() => void)[] = [];
  const canvases: { width: number; height: number }[] = [];
  const settings = { noContext: false, drawError: false, readError: false };
  let draws = 0, reads = 0, analyses = 0;
  class Canvas {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
      canvases.push(this);
    }
    getContext() {
      if (settings.noContext) return null;
      let texture: Texture | undefined;
      return {
        drawImage(input: Texture) {
          draws++;
          if (settings.drawError) throw new Error("draw_failed");
          texture = input;
        },
        getImageData() {
          reads++;
          if (settings.readError) throw new Error("read_failed");
          assert.ok(texture);
          return { data: new Uint8ClampedArray(texture.pixels) };
        },
      };
    }
  }
  const source = readFileSync("src/lib/ar-material-painter.ts", "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const globals = {
    exports: {}, OffscreenCanvas: Canvas,
    queueMicrotask: (job: () => void) => jobs.push(job),
    require: () => ({
      measureTextureAlphaFrame(_data: Uint8ClampedArray, width: number, height: number) {
        analyses++;
        return { left: 0, top: 0, width, height, bodyWidth: width, shaped: true };
      },
    }),
    pixelApi: undefined as undefined | {
      readTexturePixels(texture: Texture): Uint8ClampedArray | null;
      getTextureFrame(texture: Texture): { width: number; height: number };
    },
  };
  runInNewContext(compiled + "\nglobalThis.pixelApi = { readTexturePixels, getTextureFrame };", globals);
  assert.ok(globals.pixelApi);
  return {
    api: globals.pixelApi, jobs, settings, canvases,
    counts: () => ({ draws, reads, analyses }),
    flush() { while (jobs.length) jobs.shift()!(); },
    released() { return canvases.every(canvas => canvas.width === 1 && canvas.height === 1); },
  };
}

function texture(value = 1): Texture {
  return { width: 2, height: 2, pixels: new Uint8ClampedArray(16).fill(value) };
}

test("alpha analysis and same-turn material preparation share one source readback", () => {
  const h = harness(), input = texture();
  h.api.getTextureFrame(input);
  const pixels = h.api.readTexturePixels(input);
  assert.deepEqual(pixels, input.pixels);
  assert.deepEqual(h.counts(), { draws: 1, reads: 1, analyses: 1 });
  assert.ok(h.released());
});

test("the pixel cache expires at the next microtask while alpha metadata stays cached", () => {
  const h = harness(), input = texture();
  const frame = h.api.getTextureFrame(input);
  const first = h.api.readTexturePixels(input);
  h.flush();
  assert.equal(h.api.getTextureFrame(input), frame);
  assert.notEqual(h.api.readTexturePixels(input), first);
  assert.deepEqual(h.counts(), { draws: 2, reads: 2, analyses: 1 });
});

test("different bitmap identities never share pixels even when dimensions match", () => {
  const h = harness(), first = texture(17), second = texture(203);
  assert.deepEqual(h.api.readTexturePixels(first), first.pixels);
  assert.deepEqual(h.api.readTexturePixels(second), second.pixels);
  assert.deepEqual(h.api.readTexturePixels(first), first.pixels);
  assert.equal(h.counts().reads, 3);
});

test("an older release callback leaves the latest same-turn entry available", () => {
  const h = harness(), first = texture(9), second = texture(27);
  h.api.readTexturePixels(first);
  const pixels = h.api.readTexturePixels(second);
  h.jobs.shift()!();
  assert.equal(h.api.readTexturePixels(second), pixels);
  assert.equal(h.counts().reads, 2);
  h.flush();
  assert.notEqual(h.api.readTexturePixels(second), pixels);
  assert.equal(h.counts().reads, 3);
});

test("source-sized scratch canvases are released before pixel consumers return", () => {
  const h = harness(), input = texture();
  const pixels = h.api.readTexturePixels(input)!;
  assert.ok(h.released());
  assert.deepEqual(pixels, input.pixels);
  assert.notEqual(pixels, input.pixels);
});

test("missing canvas contexts remain recoverable and release the scratch canvas", () => {
  const h = harness(), input = texture();
  h.settings.noContext = true;
  assert.equal(h.api.readTexturePixels(input), null);
  assert.throws(() => h.api.getTextureFrame(input), /texture_frame_canvas_unavailable/u);
  assert.ok(h.released());
  h.settings.noContext = false;
  assert.deepEqual(h.api.readTexturePixels(input), input.pixels);
  assert.equal(h.counts().reads, 1);
});

for (const phase of ["drawError", "readError"] as const) {
  test(`${phase} releases the scratch canvas and never caches failed input`, () => {
    const h = harness(), input = texture();
    h.settings[phase] = true;
    assert.throws(() => h.api.readTexturePixels(input), /failed/u);
    assert.ok(h.released());
    h.settings[phase] = false;
    assert.deepEqual(h.api.readTexturePixels(input), input.pixels);
    assert.ok(h.released());
  });
}

test("source pixels stay unchanged after alpha analysis and cache release", () => {
  const h = harness(), input = texture(173), before = input.pixels.slice();
  h.api.getTextureFrame(input);
  h.api.readTexturePixels(input);
  h.flush();
  assert.deepEqual(input.pixels, before);
});
