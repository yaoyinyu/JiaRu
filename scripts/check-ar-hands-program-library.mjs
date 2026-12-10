import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 用途：核对当前 Hands 运行时与预编译程序库；只读，无模型调用。
// 命令：node scripts/check-ar-hands-program-library.mjs
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const text = fs.readFileSync(path.join(root, "public/ar/hands-program-library-v1.js"), "utf8");
const prefix = "self.handsProgramLibrary = ";
assert(text.startsWith(prefix) && text.endsWith(";\n"));
const library = JSON.parse(text.slice(prefix.length, -2));
assert.equal(library.schema, 1);
assert.equal(library.programs.length, 60);
assert.equal(sha(JSON.stringify({ shaders: library.shaders, programs: library.programs })), library.programsSha256);
for (const asset of library.runtimeAssets) {
  assert(asset.path.startsWith("public/vendor/mediapipe/hands/") && !asset.path.includes(".."));
  assert.equal(sha(fs.readFileSync(path.join(root, asset.path))), asset.sha256, asset.path + " runtime drift");
}
for (const program of library.programs) {
  assert.equal(program.shaders.length, 2);
  assert.deepEqual(program.shaders.map(id => library.shaders[id].type), [35633, 35632]);
  assert(program.shaders.every(id => library.shaders[id].source.length > 0));
}
console.log(JSON.stringify({ ok: true, programs: library.programs.length, shaders: library.shaders.length, assets: library.runtimeAssets.length, programsSha256: library.programsSha256, librarySha256: sha(text) }));
