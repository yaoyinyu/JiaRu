import assert from "node:assert/strict";
import test from "node:test";
import { bindMediaPipeHandsResults, initializeMediaPipeHands } from "../src/lib/mediapipe-hands-lifecycle.ts";

test("a disposed SDK result binding drops late callbacks while the next binding remains active", () => {
  const callbacks: ((result: number) => void)[] = [];
  const tracker = { onResults: (callback: (result: number) => void) => { callbacks.push(callback); } };
  const results: number[] = [];
  const disposeOld = bindMediaPipeHandsResults(tracker, result => { results.push(result); });
  callbacks[0](1);
  disposeOld();
  const disposeNew = bindMediaPipeHandsResults(tracker, result => { results.push(result * 10); });
  callbacks[0](2);
  callbacks[1](3);
  disposeOld();
  callbacks[1](4);
  disposeNew();
  callbacks[1](5);
  assert.deepEqual(results, [1, 30, 40]);
});

test("active result bindings preserve the original error", () => {
  let callback!: (result: number) => void;
  const failure = new Error("render failed");
  const dispose = bindMediaPipeHandsResults({ onResults: fn => { callback = fn; } }, () => { throw failure; });
  assert.throws(() => callback(1), error => error === failure);
  dispose();
  assert.doesNotThrow(() => callback(2));
});

function fixture() {
  const scripts: FakeScript[] = [];
  const observers: FakeObserver[] = [];
  class FakeScript extends EventTarget {
    nodeType = 1;
    tagName = "SCRIPT";
    removed = false;
    src: string;
    constructor(src: string) { super(); this.src = src; }
    remove() { this.removed = true; }
  }
  class FakeObserver {
    records: MutationRecord[] = [];
    disconnected = false;
    callback: MutationCallback;
    constructor(callback: MutationCallback) { this.callback = callback; observers.push(this); }
    observe(target: Node, options: MutationObserverInit) {
      assert.equal(target, doc.body);
      assert.deepEqual(options, { childList: true });
    }
    takeRecords() { return this.records.splice(0); }
    disconnect() { this.disconnected = true; }
    flush() { this.callback(this.takeRecords(), this as unknown as MutationObserver); }
  }
  const doc = {
    baseURI: "https://jiaru.example/ar-tryon",
    body: {},
    defaultView: { MutationObserver: FakeObserver },
  } as unknown as Document;
  const append = (name: string) => {
    const script = new FakeScript(new URL(name, doc.baseURI).href);
    scripts.push(script);
    for (const observer of observers.filter(o => !o.disconnected)) {
      observer.records.push({ addedNodes: [script] } as unknown as MutationRecord);
    }
    return script;
  };
  return { doc, scripts, observers, append, flush: () => observers.forEach(o => o.flush()) };
}

test("loaded SDK assets are released while initialization is still pending", async () => {
  const f = fixture();
  await initializeMediaPipeHands({ initialize: async () => {
    const script = f.append("/vendor/mediapipe/hands/hands_solution_simd_wasm_bin.js");
    f.flush();
    assert.equal(script.removed, false);
    script.dispatchEvent(new Event("load"));
    assert.equal(script.removed, true);
  } }, f.doc);
  assert(f.observers.every(o => o.disconnected));
});

test("unrelated origins, entry scripts and existing nodes are preserved", async () => {
  const f = fixture();
  const old = f.append("/vendor/mediapipe/hands/hands_solution_simd_wasm_bin.js");
  await initializeMediaPipeHands({ initialize: async () => {
    f.append("https://other.example/vendor/mediapipe/hands/hands_solution_simd_wasm_bin.js");
    f.append("/vendor/mediapipe/hands/hands.js");
    f.append("/unrelated.js");
    f.flush();
    for (const script of f.scripts) script.dispatchEvent(new Event("load"));
  } }, f.doc);
  assert.equal(old.removed, false);
  assert(f.scripts.every(s => !s.removed));
});

test("failed initialization preserves the error and releases other pending assets on completion", async () => {
  const f = fixture(), failure = new Error("asset failed");
  await assert.rejects(initializeMediaPipeHands({ initialize: async () => {
    f.append("/vendor/mediapipe/hands/hands_solution_packed_assets_loader.js");
    f.append("/vendor/mediapipe/hands/hands_solution_wasm_bin.js");
    throw failure;
  } }, f.doc), e => e === failure);
  assert(f.observers.every(o => o.disconnected));
  assert(f.scripts.every(s => !s.removed));
  f.scripts[0].dispatchEvent(new Event("error"));
  f.scripts[1].dispatchEvent(new Event("load"));
  assert(f.scripts.every(s => s.removed));
});

test("overlapping initializations can finish in reverse order", async () => {
  const f = fixture();
  let finish!: () => void;
  const first = initializeMediaPipeHands({ initialize: () => new Promise<void>(resolve => {
    finish = resolve;
    f.append("/vendor/mediapipe/hands/hands_solution_simd_wasm_bin.js");
  }) }, f.doc);
  await initializeMediaPipeHands({ initialize: async () => {
    f.append("/vendor/mediapipe/hands/hands_solution_packed_assets_loader.js");
    f.flush();
    f.scripts[1].dispatchEvent(new Event("load"));
    assert.equal(f.scripts[0].removed, false);
  } }, f.doc);
  f.scripts[0].dispatchEvent(new Event("load"));
  finish();
  await first;
  assert(f.scripts.every(s => s.removed));
  assert(f.observers.every(o => o.disconnected));
});
