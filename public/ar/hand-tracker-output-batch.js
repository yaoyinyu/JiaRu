const expectedFragment="#version 300 es\nprecision highp int;\n#define MOD_MACRO(a, b) ((a) % (b))\n#define ABS_MACRO(a) abs(a)\n#define MAX_MACRO(a, b) max(a, b)\n#define MIN_MACRO(a, b) min(a, b)\n#define TANH_MACRO(a) tanh(a)\n#define INIT_FLOAT4(value) vec4(value)\n#define INIT_FLOAT(value) float(value)\n#define FLOAT4 highp vec4\n#define FLOAT highp float\n#define INIT_ACCUM_FLOAT4(value) vec4(value)\n#define INIT_ACCUM_FLOAT(value) float(value)\n#define ACCUM_FLOAT4 highp vec4\n#define ACCUM_FLOAT highp float\n#define float4_32b highp vec4\n#define float_32b highp float\n#define init_float4_32b(value) vec4(value)\n#define init_float_32b(value) float(value)\n#define int4_32b highp ivec4\n#define int_32b highp int\n#define init_int4_32b(value) ivec4(value)\n#define init_int_32b(value) int(value)\nlayout(location = 0) out highp vec4 dst_tensor_output_00;\nuniform mediump sampler2DArray src_tensor_tex2darr;\nuniform highp ivec4 shared_int4s[1];\nvoid main() {\n\n  int dst_c[3];\n  {\n  int temp_var;\n  int linear_x = int(gl_FragCoord.x);\n  int linear_y = int(gl_FragCoord.y);\n  temp_var = linear_x;\n  dst_c[2] = MOD_MACRO(temp_var, shared_int4s[0].x);\n  dst_c[0] = temp_var / shared_int4s[0].x;\n  dst_c[1] = linear_y;\n}\n;\n  FLOAT4 res_00 = INIT_FLOAT4(0.0); \n  int src_w_0 = dst_c[0] * 1 + 0; \n  int src_h_0 = dst_c[1] * 1 + 0; \n  int src_d = 0;\n  int src_s = dst_c[2];\n  int src_b = 0;\n{\n  int lindex = (((src_h_0) * shared_int4s[0].y + (src_s)) * shared_int4s[0].z + (src_w_0));\n  int xcoord = MOD_MACRO(lindex, 64);\n  int ycoord = lindex / 64;\n  res_00 = texelFetch(src_tensor_tex2darr, ivec3(xcoord, ycoord, 0), 0);\n}\n; \n  dst_tensor_output_00 = res_00;\n; \n}\n\n";
const expectedVertex="#version 300 es\n\nuniform highp vec2 positions[12];\n\nvoid main() {\n  highp vec2 pos = positions[gl_VertexID];\n  gl_Position = vec4(pos, 0.0, 1.0);\n}\n";
export function installGpuOutputBatch() {
  if (typeof WebGL2RenderingContext !== "function") return null;
  const prototype = WebGL2RenderingContext.prototype;
  const names = ["bindFramebuffer", "framebufferTexture2D", "viewport", "drawArrays", "drawElements", "readPixels", "getUniformLocation", "uniform2fv", "uniform4iv", "uniform1i", "useProgram", "deleteFramebuffer", "deleteProgram"];
  const native = Object.fromEntries(names.map(name => [name, prototype[name]]));
  const nativeGetContext = OffscreenCanvas.prototype.getContext;
  const contexts = new Map();
  const uniformLocations = new WeakMap();
  const uniforms = new WeakMap();
  const programs = new Map();
  let frame = null;
  let disposed = false;
  const call = (name, gl, args) => Reflect.apply(native[name], gl, args);

  OffscreenCanvas.prototype.getContext = function (type, ...options) {
    const gl = Reflect.apply(nativeGetContext, this, [type, ...options]);
    if (type === "webgl2" && gl && !contexts.has(gl)) {
      contexts.set(gl, { read: null, draw: null, program: null, viewport: [0, 0, gl.canvas.width, gl.canvas.height], attachments: new Map(), outputs: [], cache: null, atlas: null });
    }
    return gl;
  };
  prototype.bindFramebuffer = function (target, buffer) {
    const state = contexts.get(this);
    if (state) {
      if (target === this.FRAMEBUFFER || target === this.READ_FRAMEBUFFER) state.read = buffer;
      if (target === this.FRAMEBUFFER || target === this.DRAW_FRAMEBUFFER) state.draw = buffer;
    }
    return call("bindFramebuffer", this, arguments);
  };
  prototype.framebufferTexture2D = function (target, attachment, textureTarget, texture, level) {
    const state = contexts.get(this);
    if (state && attachment === this.COLOR_ATTACHMENT0 && level === 0) {
      state.attachments.set(target === this.READ_FRAMEBUFFER ? state.read : state.draw, texture);
    }
    return call("framebufferTexture2D", this, arguments);
  };
  prototype.viewport = function (x, y, width, height) {
    const state = contexts.get(this);
    if (state) state.viewport = [x, y, width, height];
    return call("viewport", this, arguments);
  };
  prototype.useProgram = function (program) {
    const state = contexts.get(this);
    if (state) state.program = program;
    return call("useProgram", this, arguments);
  };
  prototype.getUniformLocation = function (program, name) {
    const location = call("getUniformLocation", this, arguments);
    const baseName = name.replace(/\[0\]$/, "");
    if (location && ["positions", "shared_int4s", "src_tensor_tex2darr"].includes(baseName)) {
      uniformLocations.set(location, { program, name: baseName });
    }
    return location;
  };
  for (const name of ["uniform2fv", "uniform4iv", "uniform1i"]) {
    prototype[name] = function (location, values, sourceOffset = 0, sourceLength = 0) {
      const metadata = uniformLocations.get(location);
      if (metadata) {
        let valuesByName = uniforms.get(metadata.program);
        if (!valuesByName) uniforms.set(metadata.program, valuesByName = new Map());
        const copy = name === "uniform1i" ? values : Array.prototype.slice.call(values, sourceOffset, sourceLength ? sourceOffset + sourceLength : undefined);
        valuesByName.set(metadata.name, copy);
      }
      return call(name, this, arguments);
    };
  }

  prototype.deleteFramebuffer = function (buffer) {
    const state = contexts.get(this);
    if (state) {
      state.attachments.delete(buffer);
      if (state.read === buffer) state.read = null;
      if (state.draw === buffer) state.draw = null;
    }
    return call("deleteFramebuffer", this, arguments);
  };
  prototype.deleteProgram = function (program) {
    const copy = programs.get(program);
    if (copy) {
      call("deleteProgram", copy.gl, [copy.clone]);
      copy.gl.deleteShader(copy.vs);
      copy.gl.deleteShader(copy.fs);
    }
    programs.delete(program);
    uniforms.delete(program);
    return call("deleteProgram", this, arguments);
  };

  function copyProgram(gl, program) {
    if (programs.has(program)) return programs.get(program);
    const shaders = gl.getAttachedShaders(program);
    const fragment = shaders.find(shader => gl.getShaderParameter(shader, gl.SHADER_TYPE) === gl.FRAGMENT_SHADER);
    const vertex = shaders.find(shader => gl.getShaderParameter(shader, gl.SHADER_TYPE) === gl.VERTEX_SHADER);
    if (gl.getShaderSource(fragment) !== expectedFragment || gl.getShaderSource(vertex) !== expectedVertex) {
      programs.set(program, null);
      return null;
    }
    const vs = gl.createShader(gl.VERTEX_SHADER);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    const clone = gl.createProgram();
    try {
      gl.shaderSource(vs, expectedVertex);
      gl.shaderSource(fs, expectedFragment.replace("#version 300 es", "#version 300 es\nuniform highp int arAtlasRow;").replace("int linear_y = int(gl_FragCoord.y);", "int linear_y = int(gl_FragCoord.y) - arAtlasRow;"));
      gl.compileShader(vs);
      gl.compileShader(fs);
      if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS) || !gl.getShaderParameter(fs, gl.COMPILE_STATUS)) throw Error("GPU output shader compilation failed");
      gl.attachShader(clone, vs);
      gl.attachShader(clone, fs);
      gl.linkProgram(clone);
      if (!gl.getProgramParameter(clone, gl.LINK_STATUS)) throw Error("GPU output program link failed");
      const locations = Object.fromEntries(["positions", "shared_int4s", "src_tensor_tex2darr", "arAtlasRow"].map(name => [name, call("getUniformLocation", gl, [clone, name])]));
      const result = { gl, clone, vs, fs, locations };
      programs.set(program, result);
      return result;
    } catch (error) {
      gl.deleteProgram(clone);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw error;
    }
  }

  function createAtlas(gl, state) {
    const previous = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const texture = gl.createTexture();
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 16, 4);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    } finally { gl.bindTexture(gl.TEXTURE_2D, previous); }
    state.atlas = { texture, framebuffer: gl.createFramebuffer(), pixels: new Float32Array(256) };
  }

  for (const name of ["drawArrays", "drawElements"]) {
    function draw(gl, args) {
      const state = contexts.get(gl);
      if (!frame || !state) return call(name, gl, args);
      frame.draws++;
      // Initialization can emit unused output groups before the first inference.
      if (state.outputs.length === 4) {
        state.outputs = [];
        state.cache = null;
        frame.discardedGroups++;
      }
      const [x, y, width, height] = state.viewport;
      if (x !== 0 || y !== 0 || height !== 1 || ![1, 16].includes(width)) return call(name, gl, args);
      const program = copyProgram(gl, state.program);
      if (!program) return call(name, gl, args);
      const values = uniforms.get(state.program);
      const positions = values?.get("positions"), shape = values?.get("shared_int4s"), sampler = values?.get("src_tensor_tex2darr");
      if (!positions || !shape || sampler === undefined) throw Error("GPU output uniforms missing");
      if (!state.atlas) createAtlas(gl, state);
      const row = state.outputs.length;
      const texture = state.attachments.get(state.draw);
      const scissor = gl.isEnabled(gl.SCISSOR_TEST);
      try {
        if (scissor) gl.disable(gl.SCISSOR_TEST);
        call("bindFramebuffer", gl, [gl.DRAW_FRAMEBUFFER, state.atlas.framebuffer]);
        call("framebufferTexture2D", gl, [gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, state.atlas.texture, 0]);
        call("viewport", gl, [0, row, width, 1]);
        call("useProgram", gl, [program.clone]);
        call("uniform2fv", gl, [program.locations.positions, new Float32Array(positions)]);
        call("uniform4iv", gl, [program.locations.shared_int4s, new Int32Array(shape)]);
        call("uniform1i", gl, [program.locations.src_tensor_tex2darr, sampler]);
        call("uniform1i", gl, [program.locations.arAtlasRow, row]);
        const result = call(name, gl, args);
        state.outputs.push({ texture, width, row });
        frame.directDraws++;
        return result;
      } finally {
        call("bindFramebuffer", gl, [gl.DRAW_FRAMEBUFFER, state.draw]);
        call("viewport", gl, state.viewport);
        call("useProgram", gl, [state.program]);
        if (scissor) gl.enable(gl.SCISSOR_TEST);
      }
    }
    prototype[name] = function (...args) { return draw(this, args); };
  }

  function readBatch(gl, state) {
    if (state.outputs.length !== 4 || !state.outputs.every((output, i) => output.width === [16, 1, 1, 16][i])) throw Error("GPU output layout changed; discard this result");
    const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    try {
      call("bindFramebuffer", gl, [gl.READ_FRAMEBUFFER, state.atlas.framebuffer]);
      call("readPixels", gl, [0, 0, 16, 4, gl.RGBA, gl.FLOAT, state.atlas.pixels]);
      if (gl.getError() !== gl.NO_ERROR) throw Error("GPU output readback failed");
      state.cache = state.outputs.map(output => ({ ...output, pixels: state.atlas.pixels.slice(output.row * 64, output.row * 64 + output.width * 4) }));
      frame.batches++;
    } finally { call("bindFramebuffer", gl, [gl.READ_FRAMEBUFFER, previous]); }
  }
  prototype.readPixels = function (x, y, width, height, format, type, destination, offset = 0) {
    const state = contexts.get(this);
    if (frame && state) {
      const texture = state.attachments.get(state.read);
      const redirected = state.outputs.find(output => output.texture === texture);
      if (redirected) {
        if (x !== 0 || y !== 0 || height !== 1 || width !== redirected.width || format !== this.RGBA || type !== this.FLOAT || !(destination instanceof Float32Array)) throw Error("GPU output read layout changed; discard this result");
        if (!state.cache) readBatch(this, state);
        const output = state.cache.find(output => output.texture === texture && output.width === width);
        if (!output) throw Error("GPU output cache does not match the read");
        destination.set(output.pixels, offset);
        frame.cacheHits++;
        return;
      }
      frame.nativeReads++;
    }
    return call("readPixels", this, arguments);
  };

  return {
    beginFrame() {
      if (disposed || frame) throw Error("GPU output frame lifecycle is invalid");
      frame = { draws: 0, extraFlushes: 0, batches: 0, cacheHits: 0, nativeReads: 0, directDraws: 0, discardedGroups: 0 };
      for (const state of contexts.values()) { state.outputs = []; state.cache = null; }
    },
    endFrame() { const result = frame; frame = null; return result; },
    getDiagnostics() {
      return { contexts: contexts.size, framebuffers: [...contexts.values()].reduce((sum, state) => sum + state.attachments.size, 0), programs: programs.size, clones: [...programs.values()].filter(Boolean).length };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      frame = null;
      for (const program of programs.values()) if (program) {
        program.gl.deleteProgram(program.clone);
        program.gl.deleteShader(program.vs);
        program.gl.deleteShader(program.fs);
      }
      for (const [gl, state] of contexts) if (state.atlas) {
        gl.deleteTexture(state.atlas.texture);
        gl.deleteFramebuffer(state.atlas.framebuffer);
      }
      for (const name of names) prototype[name] = native[name];
      OffscreenCanvas.prototype.getContext = nativeGetContext;
      contexts.clear(); programs.clear();
    },
  };
}
