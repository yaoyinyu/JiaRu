/* MediaPipe Hands 的可选图形程序预备；仅在所属 Worker 内安装。 */
self.createHandsProgramPrecompile = function (library, { timeoutMs = 3000 } = {}) {
  const stats = { supported: false, prepared: 0, matched: 0, fallback: 0, discarded: 0, reason: "pending" };
  const originalGetContext = OffscreenCanvas.prototype.getContext;
  const programs = [];
  const shaders = [];
  let gl, restoreMethods, prepared = false, disposed = false, finished = false;
  const capture = function (...args) {
    const value = Reflect.apply(originalGetContext, this, args);
    if (value && args[0] === "webgl2") gl = value;
    return value;
  };
  OffscreenCanvas.prototype.getContext = capture;

  function stopCapture() {
    if (OffscreenCanvas.prototype.getContext === capture) OffscreenCanvas.prototype.getContext = originalGetContext;
  }

  function discardUnclaimed() {
    for (const row of programs) if (!row.claimed && !row.deleted) {
      gl.deleteProgram(row.program); row.deleted = true; stats.discarded++;
    }
  }

  function finish() {
    if (finished) return;
    finished = true;
    stopCapture();
    restoreMethods?.(); restoreMethods = undefined;
    if (gl) discardUnclaimed();
  }

  function dispose() { disposed = true; finish(); }

  async function prepare() {
    if (prepared || disposed) return;
    prepared = true; stopCapture();
    if (!gl || gl.isContextLost()) { stats.reason = "context-unavailable"; return; }
    const extension = gl.getExtension("KHR_parallel_shader_compile");
    if (!extension) { stats.reason = "extension-unavailable"; return; }
    stats.supported = true;
    const previous = gl.getParameter(gl.CURRENT_PROGRAM);
    const begin = performance.now();
    try {
      for (const expected of library.programs) {
        const program = gl.createProgram();
        if (!program) throw new Error("program-allocation");
        programs.push({ program, expected, claimed: false, deleted: false });
        for (const id of expected.shaders) {
          const source = library.shaders[id], shader = gl.createShader(source.type);
          if (!shader) throw new Error("shader-allocation");
          shaders.push(shader); gl.shaderSource(shader, source.source); gl.compileShader(shader); gl.attachShader(program, shader);
        }
        for (const { index, name } of expected.attributes) gl.bindAttribLocation(program, index, name);
        gl.linkProgram(program);
      }
      while (!programs.every(row => gl.getProgramParameter(row.program, extension.COMPLETION_STATUS_KHR))) {
        if (disposed) throw new Error("cancelled");
        if (gl.isContextLost()) throw new Error("context-lost");
        if (performance.now() - begin >= timeoutMs) throw new Error("compile-timeout");
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      if (disposed) throw new Error("cancelled");
      for (const { program } of programs) {
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("link-failed");
        gl.useProgram(program);
      }
      stats.prepared = programs.length;
    } catch (error) {
      stats.reason = error instanceof Error ? error.message : "compile-failed";
      discardUnclaimed(); return;
    } finally {
      gl.useProgram(previous);
      for (const shader of shaders) gl.deleteShader(shader);
    }
    stats.prepareMs = performance.now() - begin;
    const names = ["createProgram", "createShader", "shaderSource", "attachShader", "bindAttribLocation", "linkProgram"];
    const descriptors = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(gl, name)]));
    const native = Object.fromEntries(names.map(name => [name, gl[name].bind(gl)]));
    const attached = gl.getAttachedShaders.bind(gl), detach = gl.detachShader.bind(gl);
    const shaderSources = new WeakMap(), claims = new WeakMap();
    let next = 0;
    restoreMethods = () => {
      for (const name of names) {
        const descriptor = descriptors.get(name);
        if (descriptor) Object.defineProperty(gl, name, descriptor); else delete gl[name];
      }
    };
    gl.createProgram = () => {
      const row = programs[next++];
      if (!row) return native.createProgram();
      row.claimed = true; claims.set(row.program, { row, shaders: [], attributes: [], linked: false }); return row.program;
    };
    gl.createShader = type => {
      const shader = native.createShader(type); if (shader) shaderSources.set(shader, { type }); return shader;
    };
    gl.shaderSource = (shader, source) => {
      const record = shaderSources.get(shader); if (record) record.source = source; return native.shaderSource(shader, source);
    };
    gl.attachShader = (program, shader) => {
      const claim = claims.get(program);
      if (claim && !claim.linked) claim.shaders.push(shader); else return native.attachShader(program, shader);
    };
    gl.bindAttribLocation = (program, index, name) => {
      const claim = claims.get(program);
      if (claim && !claim.linked) claim.attributes.push({ index, name }); else return native.bindAttribLocation(program, index, name);
    };
    gl.linkProgram = program => {
      const claim = claims.get(program);
      if (!claim || claim.linked) return native.linkProgram(program);
      const expected = claim.row.expected;
      const matches = claim.shaders.length === expected.shaders.length && claim.shaders.every((shader, i) => {
        const actual = shaderSources.get(shader), source = library.shaders[expected.shaders[i]];
        return actual?.type === source.type && actual.source === source.source;
      }) && JSON.stringify(claim.attributes) === JSON.stringify(expected.attributes);
      claim.linked = true;
      // 附着对象仍交回 SDK，保留已链接的可执行程序；后续查询、分离和重新链接沿原生语义。
      for (const shader of attached(program)) detach(program, shader);
      for (const shader of claim.shaders) native.attachShader(program, shader);
      for (const { index, name } of claim.attributes) native.bindAttribLocation(program, index, name);
      if (matches) { stats.matched++; return; }
      stats.fallback++; return native.linkProgram(program);
    };
    stats.reason = "ready";
  }
  return { prepare, finish, dispose, stats };
};
