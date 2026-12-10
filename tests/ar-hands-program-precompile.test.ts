import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import vm from "node:vm";
import test from "node:test";

const library = { shaders: [{ type: 35633, source: "vertex" }, { type: 35632, source: "fragment" }], programs: [{ shaders: [0, 1], attributes: [{ index: 0, name: "position" }] }] };
type Shader = { type: number; source: string; deleted: number };
type Program = { attached: Shader[]; executable: string[]; attributes: { index: number; name: string }[]; deleted: number };
interface Controller {
  prepare(): Promise<void>; finish(): void; dispose(): void;
  stats: { matched: number; fallback: number; discarded: number; reason: string; prepared: number };
}
function fixture({ extension = true, complete = true, link = true, timeoutMs = 50 } = {}) {
  const programs: Program[] = [], shaders: Shader[] = [];
  let current: Program | null = null, lost = false;
  const gl = {
    CURRENT_PROGRAM: 1, LINK_STATUS: 2,
    isContextLost: () => lost,
    getExtension: () => extension ? { COMPLETION_STATUS_KHR: 3 } : null,
    getParameter: () => current,
    getProgramParameter: (_: Program, name: number) => name === 3 ? complete : link,
    createProgram() { const p: Program = { attached: [], executable: [], attributes: [], deleted: 0 }; programs.push(p); return p; },
    createShader(type: number): Shader | null { const s = { type, source: "", deleted: 0 }; shaders.push(s); return s; },
    shaderSource(shader: Shader, source: string) { shader.source = source; },
    compileShader() {},
    attachShader(program: Program, shader: Shader) { program.attached.push(shader); },
    detachShader(program: Program, shader: Shader) { const i = program.attached.indexOf(shader); assert(i >= 0); program.attached.splice(i, 1); },
    getAttachedShaders(program: Program) { return [...program.attached]; },
    bindAttribLocation(program: Program, index: number, name: string) { program.attributes.push({ index, name }); },
    linkProgram(program: Program) { program.executable = program.attached.map(s => s.source); },
    useProgram(program: Program | null) { current = program; },
    deleteProgram(program: Program) { program.deleted++; },
    deleteShader(shader: Shader) { shader.deleted++; },
  };
  class Canvas { getContext(kind: string) { assert.equal(kind, "webgl2"); return gl; } }
  const originalGetContext = Canvas.prototype.getContext, originalCreate = gl.createProgram;
  const self = {} as { createHandsProgramPrecompile(library: unknown, options: { timeoutMs: number }): Controller };
  vm.runInNewContext(readFileSync("public/ar/hands-program-precompile.js", "utf8"), { self, OffscreenCanvas: Canvas, performance, setTimeout });
  const controller = self.createHandsProgramPrecompile(library, { timeoutMs });
  new Canvas().getContext("webgl2");
  function createSdkProgram(fragment = "fragment", name = "position") {
    const p = gl.createProgram();
    for (const [type, source] of [[35633, "vertex"], [35632, fragment]] as const) {
      const s = gl.createShader(type)!; gl.shaderSource(s, source); gl.compileShader(); gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, name); gl.linkProgram(p); return p;
  }
  return { gl, programs, shaders, Canvas, originalGetContext, originalCreate, controller, createSdkProgram, loseContext() { lost = true; } };
}

test("matched programs keep compiled executable and restore actual SDK shader ownership", async () => {
  const f = fixture(); await f.controller.prepare();
  const program = f.createSdkProgram();
  assert.equal(program, f.programs[0]);
  assert.deepEqual(program.executable, ["vertex", "fragment"]);
  assert.deepEqual(f.gl.getAttachedShaders(program), f.shaders.slice(2));
  assert.equal(f.controller.stats.matched, 1);
  assert.equal(f.controller.stats.fallback, 0);
  f.controller.finish();
  assert.equal(f.gl.createProgram, f.originalCreate);
  assert.equal(f.Canvas.prototype.getContext, f.originalGetContext);
  assert.equal(program.deleted, 0);
  // 预备后再改源码并重新链接时，原生 API 仍使用 SDK 真正持有的 shader。
  f.gl.shaderSource(program.attached[1], "changed later"); f.gl.linkProgram(program);
  assert.deepEqual(program.executable, ["vertex", "changed later"]);
  assert(f.shaders.slice(0, 2).every(s => s.deleted === 1));
});

for (const mismatch of ["source", "attribute"]) test("mismatched " + mismatch + " rebuilds original executable", async () => {
  const f = fixture(); await f.controller.prepare();
  const p = f.createSdkProgram(mismatch === "source" ? "new fragment" : "fragment", mismatch === "attribute" ? "other" : "position");
  assert.deepEqual(p.executable, ["vertex", mismatch === "source" ? "new fragment" : "fragment"]);
  assert.equal(f.controller.stats.matched, 0); assert.equal(f.controller.stats.fallback, 1);
  assert.deepEqual(p.attached, f.shaders.slice(2)); f.controller.finish();
});

test("extension absence keeps all original GL methods and creates no resources", async () => {
  const f = fixture({ extension: false }); await f.controller.prepare(); f.controller.finish();
  assert.equal(f.controller.stats.reason, "extension-unavailable"); assert.equal(f.programs.length, 0);
  assert.equal(f.gl.createProgram, f.originalCreate); assert.equal(f.Canvas.prototype.getContext, f.originalGetContext);
});

for (const fault of ["link", "timeout", "context"]) test("precompile " + fault + " releases every unclaimed resource", async () => {
  const f = fixture({ link: fault !== "link", complete: fault !== "timeout", timeoutMs: 1 });
  if (fault === "context") f.loseContext();
  await f.controller.prepare(); f.controller.finish(); f.controller.dispose();
  assert(f.programs.every(p => p.deleted === 1)); assert(f.shaders.every(s => s.deleted === 1));
  assert.equal(f.gl.createProgram, f.originalCreate); assert.notEqual(f.controller.stats.reason, "ready");
});

test("cancellation while compilation waits frees resources once and installs no hooks", async () => {
  const f = fixture({ complete: false }); const work = f.controller.prepare(); f.controller.dispose(); await work;
  assert.equal(f.controller.stats.reason, "cancelled");
  assert(f.programs.every(p => p.deleted === 1)); assert(f.shaders.every(s => s.deleted === 1));
  assert.equal(f.gl.createProgram, f.originalCreate);
});

test("unused preparation is discarded once; a second prepare allocates nothing", async () => {
  const f = fixture(); await f.controller.prepare(); f.controller.finish(); f.controller.finish(); await f.controller.prepare();
  assert.equal(f.programs.length, 1); assert.equal(f.programs[0].deleted, 1); assert.equal(f.controller.stats.discarded, 1);
});

test("partial shader allocation failure also releases its program", async () => {
  const f = fixture(), original = f.gl.createShader; let allocations = 0;
  f.gl.createShader = type => ++allocations === 2 ? null : original(type);
  await f.controller.prepare(); f.controller.finish();
  assert.equal(f.controller.stats.reason, "shader-allocation");
  assert.equal(f.programs[0].deleted, 1); assert.equal(f.shaders[0].deleted, 1);
});

test("tracked program library verifies all current runtime asset bytes", () => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const checked = spawnSync(process.execPath, ["scripts/check-ar-hands-program-library.mjs"], { env, encoding: "utf8", windowsHide: true });
  assert.equal(checked.status, 0, checked.stderr); const result = JSON.parse(checked.stdout);
  assert(result.ok); assert.equal(result.programs, 60); assert.equal(result.assets, 8);
});
