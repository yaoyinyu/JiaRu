interface MotionNccKernel { memory: WebAssembly.Memory; correlate: (side: number, search: number, norm: number, sum: number) => void }
let motionNccKernel: MotionNccKernel | null | undefined;
const motionNccBytes = new Uint8Array([0,97,115,109,1,0,0,0,1,8,1,96,4,127,127,124,124,0,3,2,1,0,5,3,1,0,1,7,22,2,6,109,101,109,111,114,121,2,0,9,99,111,114,114,101,108,97,116,101,0,0,10,203,2,1,200,2,2,7,127,7,124,65,0,33,4,2,64,3,64,32,4,32,1,65,2,108,65,1,106,78,13,1,65,0,33,5,2,64,3,64,32,5,32,1,65,2,108,65,1,106,78,13,1,68,0,0,0,0,0,0,0,0,33,11,68,0,0,0,0,0,0,0,0,33,12,68,0,0,0,0,0,0,0,0,33,13,65,0,33,8,65,0,33,6,2,64,3,64,32,6,65,9,78,13,1,65,0,33,7,2,64,3,64,32,7,65,9,78,13,1,65,136,5,32,4,32,6,106,32,0,108,32,5,32,7,106,106,65,8,108,106,43,3,0,33,14,32,8,65,8,108,43,3,0,33,15,32,11,32,14,160,33,11,32,12,32,14,32,14,162,160,33,12,32,13,32,14,32,15,162,160,33,13,32,8,65,1,106,33,8,32,7,65,1,106,33,7,12,0,11,11,32,6,65,1,106,33,6,12,0,11,11,32,12,32,11,32,11,162,68,0,0,0,0,0,64,84,64,163,161,33,16,32,16,68,0,0,0,0,0,64,116,64,99,4,124,68,0,0,0,0,0,0,240,255,5,32,13,32,11,68,0,0,0,0,0,64,84,64,163,32,3,162,161,32,16,32,2,162,159,163,11,33,17,65,128,128,1,32,4,32,1,65,2,108,65,1,106,108,32,5,106,65,8,108,106,32,17,57,3,0,32,5,65,1,106,33,5,12,0,11,11,32,4,65,1,106,33,4,12,0,11,11,11]);
/** 小型标量f64内核仅加速固定窗口求和；不可用时保留原JS算法。 */
export function computeWindowScores(template: { values: readonly number[]; norm: number; sum: number }, window: Float64Array, side = 21, search = 6): Float64Array | null {
    if (!((side === 21 && search === 6) || (side === 33 && search === 12)) || window.length !== side * side ||
        template.values.length !== 81 || !Number.isFinite(template.norm) || template.norm <= 0 || !Number.isFinite(template.sum)) return null;
    if (motionNccKernel === undefined) {
        try { motionNccKernel = new WebAssembly.Instance(new WebAssembly.Module(motionNccBytes)).exports as unknown as MotionNccKernel; }
        catch { motionNccKernel = null; }
    }
    if (!motionNccKernel) return null;
    const input = new Float64Array(motionNccKernel.memory.buffer);
    input.set(template.values, 0); input.set(window, 81);
    motionNccKernel.correlate(side, search, template.norm, template.sum);
    return input.slice(2048, 2048 + (search * 2 + 1) ** 2);
}
