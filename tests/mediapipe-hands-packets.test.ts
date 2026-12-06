import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

interface Point { x: number; y: number; z: number }
interface PacketList { size(): number; get(index: number): Uint8Array; delete(): void }
interface Converter {
  decode(packets: Uint8Array[]): Point[][];
  convert(runtime: object, packets: object, outputs: object): Promise<{ landmarks: Point[][] }>;
}
interface ViewCodec { fromWireType(handle: number): Uint8Array | Float32Array }

function converter(): Converter {
  const source = readFileSync(path.resolve("public/vendor/mediapipe/hands/hands.js"), "utf8");
  const ending = "}).call(this);";
  assert.equal(source.split(ending).length, 2);
  const context = vm.createContext({ Uint8Array, ArrayBuffer, Promise, TextDecoder, TextEncoder, performance });
  vm.runInContext(source.replace(ending,
    "globalThis.packetConverter={convert:ld,decode:Wc};" + ending), context);
  return context.packetConverter as Converter;
}

function memoryViews(file: string, typeIndex = 1) {
  const source = readFileSync(path.resolve(file), "utf8");
  const start = source.indexOf("function __embind_register_memory_view(");
  const end = source.indexOf("function __embind_register_std_string(", start);
  assert(start >= 0 && end > start, "installed runtime decoder must be present");
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
  let codec: ViewCodec | undefined;
  const context = vm.createContext({
    buffer: memory.buffer, HEAPU32: new Uint32Array(memory.buffer),
    Int8Array, Uint8Array, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array,
    readLatin1String: () => "packet-memory-view",
    registerType: (_id: number, value: ViewCodec) => { codec = value; },
  });
  // Use the actual shipped decoder instead of a copy of its implementation.
  vm.runInContext(source.slice(start, end) +
    `;__embind_register_memory_view(1,${typeIndex},0);`, context);
  assert(codec);
  const decoder: ViewCodec = codec;
  return {
    memory,
    read(bytes: Uint8Array, offset = 64): Uint8Array {
      const heap = new Uint32Array(memory.buffer);
      heap[0] = bytes.length; heap[1] = offset;
      new Uint8Array(memory.buffer, offset, bytes.length).set(bytes);
      const value = decoder.fromWireType(0);
      assert(value instanceof Uint8Array);
      return value;
    },
    raw: decoder.fromWireType,
    grow() {
      memory.grow(1);
      context.buffer = memory.buffer;
      context.HEAPU32 = new Uint32Array(memory.buffer);
    },
  };
}

function encodedHand(offset = 0): { bytes: Uint8Array; points: Point[] } {
  const chunks: Buffer[] = [], points: Point[] = [];
  for (let index = 0; index < 21; index++) {
    const point = { x: Math.fround(0.3 + index * 0.01 + offset),
      y: Math.fround(0.6 - index * 0.005), z: index === 0 ? 0 : Math.fround(-index * 0.001) };
    const message = Buffer.alloc(17);
    message[0] = 10; message[1] = 15;
    message[2] = 13; message.writeFloatLE(point.x, 3);
    message[7] = 21; message.writeFloatLE(point.y, 8);
    message[12] = 29; message.writeFloatLE(point.z, 13);
    chunks.push(message); points.push(point);
  }
  return { bytes: new Uint8Array(Buffer.concat(chunks)), points };
}

async function decodePackets(packets: PacketList): Promise<Point[][]> {
  const api = converter();
  const result = await api.convert({}, { packet: packets }, {
    landmarks: { type: "proto_list", stream: "packet", transform: api.decode },
  });
  return JSON.parse(JSON.stringify(result.landmarks)) as Point[][];
}

for (const file of [
  "public/vendor/mediapipe/hands/owned-v1/hands_solution_simd_wasm_bin.js",
  "public/vendor/mediapipe/hands/owned-v1/hands_solution_wasm_bin.js",
]) {
  const label = path.basename(file);
  test(`${label}: complete landmark values and single owner deletion are preserved`, async () => {
    const hand = encodedHand(), runtime = memoryViews(file), packet = runtime.read(hand.bytes);
    let deletes = 0;
    assert.deepEqual(await decodePackets({ size: () => 1, get: () => packet, delete: () => { deletes++; } }), [hand.points]);
    assert.equal(deletes, 1);
  });
  test(`${label}: cached packet survives heap growth before its first getter`, async () => {
    const hand = encodedHand(), runtime = memoryViews(file), packet = runtime.read(hand.bytes);
    const borrowed = new Uint8Array(runtime.memory.buffer, 64, hand.bytes.length);
    runtime.grow(); assert.equal(borrowed.byteLength, 0);
    let reads = 0;
    assert.deepEqual(await decodePackets({ size: () => 1, get: () => { reads++; return packet; }, delete: () => {} }), [hand.points]);
    assert.equal(reads, 1, "owned packets need no retry");
  });
  test(`${label}: owner memory reuse preserves all packet bytes`, async () => {
    const hand = encodedHand(), runtime = memoryViews(file), packet = runtime.read(hand.bytes);
    new Uint8Array(runtime.memory.buffer, 64, hand.bytes.length).fill(0);
    assert.deepEqual(await decodePackets({ size: () => 1, get: () => packet, delete: () => {} }), [hand.points]);
  });
  test(`${label}: heap growth during owner deletion preserves both hands`, async () => {
    const first = encodedHand(), second = encodedHand(0.2), runtime = memoryViews(file);
    const packets = [runtime.read(first.bytes), runtime.read(second.bytes, 1024)];
    assert.deepEqual(await decodePackets({ size: () => 2, get: index => packets[index], delete: () => runtime.grow() }), [first.points, second.points]);
  });
  test(`${label}: creating another hand after growth preserves earlier packets`, async () => {
    const first = encodedHand(), second = encodedHand(0.2), runtime = memoryViews(file);
    const packets = [runtime.read(first.bytes)]; runtime.grow(); packets.push(runtime.read(second.bytes, 1024));
    assert.deepEqual(await decodePackets({ size: () => 2, get: index => packets[index], delete: () => {} }), [first.points, second.points]);
  });
  test(`${label}: real empty packets remain empty for caller validation`, async () => {
    const runtime = memoryViews(file), packet = runtime.read(new Uint8Array());
    assert.deepEqual(await decodePackets({ size: () => 1, get: () => packet, delete: () => {} }), [[]]);
    assert.deepEqual(await decodePackets({ size: () => 0, get: () => { throw Error("no packet"); }, delete: () => {} }), []);
  });
  test(`${label}: non-byte memory views retain their existing shared-memory behavior`, () => {
    const runtime = memoryViews(file, 6), heap = new Uint32Array(runtime.memory.buffer);
    heap[0] = 1; heap[1] = 64;
    const borrowed = new Float32Array(runtime.memory.buffer, 64, 1); borrowed[0] = 3.25;
    const decoded = runtime.raw(0); assert(decoded instanceof Float32Array);
    borrowed[0] = 4.5; assert.equal(decoded[0], 4.5);
  });
  test(`${label}: invalid packet bounds still reject instead of producing landmarks`, () => {
    const runtime = memoryViews(file), heap = new Uint32Array(runtime.memory.buffer);
    heap[0] = 70000; heap[1] = 64;
    assert.throws(() => runtime.raw(0), RangeError);
  });
}
