// Compact WebGL preview of the part: Z-up orbit camera, pan, zoom to cursor, fit, orthographic or
// perspective projection, a print-bed grid at Z = 0, feature edges and a small axis gizmo.
// Everything is local; there are no libraries and nothing is loaded from the network.
(function (root) {
  'use strict';
  const DEG = Math.PI / 180;
  const FOV = 30 * DEG;
  const EDGE_COS = Math.cos(32 * DEG);

  // --- small vector and matrix helpers (column-major 4x4 like WebGL) ---
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  function multiply(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
    return o;
  }
  function viewMatrix(eye, basis) {
    const { r, u, f } = basis; // f points from the eye into the scene
    return new Float32Array([
      r[0], u[0], -f[0], 0,
      r[1], u[1], -f[1], 0,
      r[2], u[2], -f[2], 0,
      -dot(r, eye), -dot(u, eye), dot(f, eye), 1,
    ]);
  }
  function orthographic(halfW, halfH, near, far) {
    return new Float32Array([1 / halfW, 0, 0, 0, 0, 1 / halfH, 0, 0, 0, 0, -2 / (far - near), 0, 0, 0, -(far + near) / (far - near), 1]);
  }
  function perspective(fovY, aspect, near, far) {
    const f = 1 / Math.tan(fovY / 2);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]);
  }

  const MESH_VS = 'attribute vec3 aPos;attribute vec3 aNormal;uniform mat4 uMVP;uniform mat4 uView;varying vec3 vN;' +
    'void main(){vN=(uView*vec4(aNormal,0.0)).xyz;gl_Position=uMVP*vec4(aPos,1.0);}';
  const MESH_FS = 'precision mediump float;varying vec3 vN;uniform vec3 uColor;uniform vec3 uBg;uniform float uStale;' +
    'void main(){vec3 n=normalize(vN);if(!gl_FrontFacing)n=-n;' +
    'float key=max(dot(n,normalize(vec3(0.35,0.55,0.76))),0.0);float fill=max(dot(n,normalize(vec3(-0.55,-0.25,0.6))),0.0);' +
    'float rim=pow(1.0-abs(n.z),3.0)*0.10;vec3 c=uColor*(0.38+0.55*key+0.20*fill)+vec3(rim);' +
    'c=mix(c,uBg,uStale*0.55);gl_FragColor=vec4(c,1.0);}';
  const LINE_VS = 'attribute vec3 aPos;uniform mat4 uMVP;void main(){gl_Position=uMVP*vec4(aPos,1.0);}';
  const LINE_FS = 'precision mediump float;uniform vec4 uColor;void main(){gl_FragColor=uColor;}';

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    const n = m ? parseInt(m[1], 16) : 0x808080;
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
  }

  // Flat-shaded triangles plus the edges where faces meet at a crease (or open edges).
  function prepareMesh(positions, indices) {
    const triCount = indices.length / 3;
    const tri = new Float32Array(triCount * 9), nor = new Float32Array(triCount * 9);
    const faceNormals = new Float32Array(triCount * 3);
    // Weld coincident vertices so edge detection works even for unshared vertex lists.
    const weld = new Uint32Array(positions.length / 3), keyMap = new Map();
    for (let v = 0; v < weld.length; v++) {
      const key = Math.round(positions[v * 3] * 1e4) + ',' + Math.round(positions[v * 3 + 1] * 1e4) + ',' + Math.round(positions[v * 3 + 2] * 1e4);
      let id = keyMap.get(key);
      if (id === undefined) { id = v; keyMap.set(key, v); }
      weld[v] = id;
    }
    for (let t = 0; t < triCount; t++) {
      const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
      const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
      const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      faceNormals[t * 3] = nx; faceNormals[t * 3 + 1] = ny; faceNormals[t * 3 + 2] = nz;
      const corners = [a, b, c];
      for (let k = 0; k < 3; k++) {
        const o = t * 9 + k * 3, p = corners[k];
        tri[o] = positions[p]; tri[o + 1] = positions[p + 1]; tri[o + 2] = positions[p + 2];
        nor[o] = nx; nor[o + 1] = ny; nor[o + 2] = nz;
      }
    }
    const edges = new Map();
    for (let t = 0; t < triCount; t++) {
      for (let k = 0; k < 3; k++) {
        const i = weld[indices[t * 3 + k]], j = weld[indices[t * 3 + (k + 1) % 3]];
        if (i === j) continue;
        const key = i < j ? i * 4294967296 + j : j * 4294967296 + i;
        const seen = edges.get(key);
        if (seen === undefined) edges.set(key, t);
        else if (seen >= 0) {
          const d = faceNormals[seen * 3] * faceNormals[t * 3] + faceNormals[seen * 3 + 1] * faceNormals[t * 3 + 1] + faceNormals[seen * 3 + 2] * faceNormals[t * 3 + 2];
          edges.set(key, d < EDGE_COS ? -2 : -1); // -2: crease, -1: smooth
        }
      }
    }
    const lines = [];
    for (const [key, value] of edges) {
      if (value === -1) continue; // smooth join
      const i = Math.floor(key / 4294967296), j = key - i * 4294967296;
      lines.push(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], positions[j * 3], positions[j * 3 + 1], positions[j * 3 + 2]);
    }
    return { tri, nor, lines: new Float32Array(lines), triCount };
  }

  class Viewer {
    constructor(canvas, { gizmo, onView } = {}) {
      this.canvas = canvas; this.gizmo = gizmo; this.onView = onView || (() => {});
      this.yaw = 62 * DEG; this.pitch = 24 * DEG; this.target = [0, 0, 0]; this.viewHeight = 100;
      this.projection = 'orthographic'; this.mode = 'rotate';
      this.part = null; this.bbox = null; this.stale = false; this.raf = 0;
      this.colors = { bg: '#e9eef5', part: '#6f8fbf', edge: '#26354f', grid: '#c8d1de', gridMajor: '#a9b5c6', axis: ['#d9363e', '#2a9d55', '#3a63d8'] };
      this.pointers = new Map(); this.drag = null;
      this.gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: false }) ||
        canvas.getContext('webgl', { antialias: true, alpha: false, preserveDrawingBuffer: false });
      this.renderer = this.gl ? (typeof WebGL2RenderingContext !== 'undefined' && this.gl instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl') : 'none';
      canvas.dataset.renderer = this.renderer;
      if (this.gl) this.initGL();
      canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true; });
      canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.initGL(); if (this.mesh) this.upload(this.mesh); this.redraw(); });
      this.bindInput();
      new ResizeObserver(() => this.redraw()).observe(canvas.parentElement || canvas);
    }
    initGL() {
      const gl = this.gl;
      const compile = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s)); return s; };
      const link = (vs, fs) => { const p = gl.createProgram(); gl.attachShader(p, compile(gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p)); return p; };
      this.meshProg = link(MESH_VS, MESH_FS); this.lineProg = link(LINE_VS, LINE_FS);
      this.loc = {
        mPos: gl.getAttribLocation(this.meshProg, 'aPos'), mNor: gl.getAttribLocation(this.meshProg, 'aNormal'),
        mMVP: gl.getUniformLocation(this.meshProg, 'uMVP'), mView: gl.getUniformLocation(this.meshProg, 'uView'),
        mColor: gl.getUniformLocation(this.meshProg, 'uColor'), mBg: gl.getUniformLocation(this.meshProg, 'uBg'), mStale: gl.getUniformLocation(this.meshProg, 'uStale'),
        lPos: gl.getAttribLocation(this.lineProg, 'aPos'), lMVP: gl.getUniformLocation(this.lineProg, 'uMVP'), lColor: gl.getUniformLocation(this.lineProg, 'uColor'),
      };
      this.buffers = { tri: gl.createBuffer(), nor: gl.createBuffer(), lines: gl.createBuffer(), grid: gl.createBuffer(), major: gl.createBuffer() };
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    }
    setTheme(colors) { Object.assign(this.colors, colors); this.redraw(); }
    setStale(stale) { if (this.stale !== !!stale) { this.stale = !!stale; this.redraw(); } }
    // part: { positions: Float32Array, indices: Uint32Array, bbox: { min, max } }
    setPart(part, { fit = false } = {}) {
      const first = !this.part;
      const changed = !this.bbox || part.bbox.min.some((v, i) => Math.abs(v - this.bbox.min[i]) > 25) || part.bbox.max.some((v, i) => Math.abs(v - this.bbox.max[i]) > 25);
      this.part = part; this.bbox = { min: part.bbox.min.slice(), max: part.bbox.max.slice() };
      this.mesh = prepareMesh(part.positions, part.indices);
      this.grid = this.makeGrid();
      if (this.gl) this.upload(this.mesh);
      if (first || fit || changed) this.fit(); else this.redraw();
    }
    makeGrid() {
      const b = this.bbox, cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2;
      const half = Math.ceil((Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 2 + 40) / 10) * 10;
      const x0 = Math.round(cx / 10) * 10 - half, y0 = Math.round(cy / 10) * 10 - half;
      const minor = [], major = [];
      for (let i = 0; i <= half * 2; i += 10) {
        const list = ((x0 + i) % 50 === 0) ? major : minor;
        list.push(x0 + i, y0, 0, x0 + i, y0 + half * 2, 0);
        const list2 = ((y0 + i) % 50 === 0) ? major : minor;
        list2.push(x0, y0 + i, 0, x0 + half * 2, y0 + i, 0);
      }
      return { minor: new Float32Array(minor), major: new Float32Array(major), half };
    }
    upload(mesh) {
      const gl = this.gl, B = this.buffers;
      gl.bindBuffer(gl.ARRAY_BUFFER, B.tri); gl.bufferData(gl.ARRAY_BUFFER, mesh.tri, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, B.nor); gl.bufferData(gl.ARRAY_BUFFER, mesh.nor, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, B.lines); gl.bufferData(gl.ARRAY_BUFFER, mesh.lines, gl.STATIC_DRAW);
      if (this.grid) {
        gl.bindBuffer(gl.ARRAY_BUFFER, B.grid); gl.bufferData(gl.ARRAY_BUFFER, this.grid.minor, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, B.major); gl.bufferData(gl.ARRAY_BUFFER, this.grid.major, gl.STATIC_DRAW);
      }
    }
    basis() {
      const cp = Math.cos(this.pitch), back = [cp * Math.cos(this.yaw), cp * Math.sin(this.yaw), Math.sin(this.pitch)];
      const f = scale(back, -1);
      let r = cross(f, [0, 0, 1]);
      if (Math.hypot(...r) < 1e-6) r = [Math.sin(this.yaw), -Math.cos(this.yaw), 0];
      r = norm(r);
      const u = cross(r, f);
      return { r, u, f, back };
    }
    size() {
      const rect = this.canvas.getBoundingClientRect();
      return { w: Math.max(1, rect.width), h: Math.max(1, rect.height) };
    }
    corners() {
      const b = this.bbox; if (!b) return [];
      const out = [];
      for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) out.push([x, y, z]);
      return out;
    }
    radius() {
      if (!this.bbox) return 50;
      return Math.hypot(this.bbox.max[0] - this.bbox.min[0], this.bbox.max[1] - this.bbox.min[1], this.bbox.max[2] - this.bbox.min[2]) / 2 || 50;
    }
    fit() {
      if (!this.bbox) { this.redraw(); return; }
      const { w, h } = this.size(), aspect = w / h, { r, u, back } = this.basis();
      const c = [0, 1, 2].map(i => (this.bbox.min[i] + this.bbox.max[i]) / 2);
      let ex = 0, ey = 0;
      const pts = this.corners().map(p => sub(p, c));
      for (const p of pts) { ex = Math.max(ex, Math.abs(dot(p, r))); ey = Math.max(ey, Math.abs(dot(p, u))); }
      const margin = 1.28; // room for the toolbar and size card
      if (this.projection === 'orthographic') {
        this.viewHeight = 2 * Math.max(ey, ex / aspect) * margin;
      } else {
        const t = Math.tan(FOV / 2);
        let dist = 0;
        for (const p of pts) {
          const depth = dot(p, back);
          dist = Math.max(dist, Math.abs(dot(p, u)) * margin / t + depth, Math.abs(dot(p, r)) * margin / (t * aspect) + depth);
        }
        this.viewHeight = 2 * dist * t;
      }
      this.viewHeight = Math.max(this.viewHeight, 4);
      this.target = c;
      this.redraw();
    }
    setView(name) {
      const views = { iso: [62, 24], front: [90, 0], top: [90, 89.9], end: [0, 0], back: [-90, 0] };
      const v = views[name] || views.iso;
      this.yaw = v[0] * DEG; this.pitch = v[1] * DEG;
      this.fit();
    }
    setProjection(p) {
      if (p !== 'orthographic' && p !== 'perspective') return;
      this.projection = p; this.canvas.dataset.projection = p; this.onView(this.state()); this.redraw();
    }
    setMode(m) { if (m === 'rotate' || m === 'pan') { this.mode = m; this.canvas.dataset.mode = m; this.onView(this.state()); } }
    worldPerPixel() { return this.viewHeight / this.size().h; }
    panBy(dx, dy) {
      const { r, u } = this.basis(), k = this.worldPerPixel();
      this.target = add(this.target, add(scale(r, -dx * k), scale(u, dy * k)));
      this.redraw();
    }
    zoomBy(factor, clientX, clientY) {
      const next = Math.min(Math.max(this.viewHeight / factor, 2), Math.max(4000, this.radius() * 40));
      const k = this.viewHeight / next;
      if (clientX !== undefined) {
        const rect = this.canvas.getBoundingClientRect(), { r, u } = this.basis(), wpp = this.worldPerPixel();
        const ox = (clientX - rect.left - rect.width / 2) * wpp, oy = -(clientY - rect.top - rect.height / 2) * wpp;
        this.target = add(this.target, scale(add(scale(r, ox), scale(u, oy)), 1 - 1 / k));
      }
      this.viewHeight = next; this.redraw();
    }
    orbit(dx, dy) {
      this.yaw -= dx * 0.008;
      this.pitch = Math.max(-89.9 * DEG, Math.min(89.9 * DEG, this.pitch + dy * 0.008));
      this.redraw();
    }
    matrices() {
      const { w, h } = this.size(), aspect = w / h, basis = this.basis();
      // Near and far planes come from the part and grid corners, so nothing is clipped after panning.
      const pts = this.corners();
      if (this.grid && this.bbox) {
        const b = this.bbox, cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2, g = this.grid.half + 10;
        pts.push([cx - g, cy - g, 0], [cx + g, cy - g, 0], [cx - g, cy + g, 0], [cx + g, cy + g, 0]);
      }
      if (!pts.length) pts.push(this.target);
      const spread = Math.max(10, ...pts.map(p => Math.hypot(...sub(p, this.target))));
      let eye, proj;
      const range = e => {
        const depths = pts.map(p => dot(sub(p, e), basis.f));
        return [Math.min(...depths) - 2, Math.max(...depths) + 2];
      };
      if (this.projection === 'orthographic') {
        eye = add(this.target, scale(basis.back, spread * 2 + 20));
        const [near, far] = range(eye);
        proj = orthographic(this.viewHeight / 2 * aspect, this.viewHeight / 2, Math.max(0.1, near), Math.max(near + 1, far));
      } else {
        const dist = this.viewHeight / 2 / Math.tan(FOV / 2);
        eye = add(this.target, scale(basis.back, dist));
        const [near, far] = range(eye);
        const n = Math.max(0.5, near, far / 5000);
        proj = perspective(FOV, aspect, n, Math.max(n + 1, far));
      }
      const view = viewMatrix(eye, basis);
      return { view, proj, mvp: multiply(proj, view), basis };
    }
    redraw() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }
    paint() {
      const { w, h } = this.size(), dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
      if (this.canvas.width !== pw) this.canvas.width = pw;
      if (this.canvas.height !== ph) this.canvas.height = ph;
      const m = this.matrices();
      this.paintGizmo(m.basis);
      const gl = this.gl;
      if (!gl || this.lost) return;
      const bg = hexToRgb(this.colors.bg);
      gl.viewport(0, 0, pw, ph);
      gl.clearColor(bg[0], bg[1], bg[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (!this.mesh) return;
      const L = this.loc, B = this.buffers;
      // Grid first, without writing depth, so the part always draws over it.
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(L.lMVP, false, m.mvp);
      gl.enableVertexAttribArray(L.lPos);
      gl.depthMask(false);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (const [buffer, data, color] of [[B.grid, this.grid.minor, this.colors.grid], [B.major, this.grid.major, this.colors.gridMajor]]) {
        const c = hexToRgb(color);
        gl.uniform4f(L.lColor, c[0], c[1], c[2], 1);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.vertexAttribPointer(L.lPos, 3, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.LINES, 0, data.length / 3);
      }
      gl.depthMask(true); gl.disable(gl.BLEND);
      // The part, pushed back slightly so its crease lines draw cleanly on top.
      gl.useProgram(this.meshProg);
      gl.uniformMatrix4fv(L.mMVP, false, m.mvp);
      gl.uniformMatrix4fv(L.mView, false, m.view);
      const pc = hexToRgb(this.colors.part);
      gl.uniform3f(L.mColor, pc[0], pc[1], pc[2]);
      gl.uniform3f(L.mBg, bg[0], bg[1], bg[2]);
      gl.uniform1f(L.mStale, this.stale ? 1 : 0);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, B.tri); gl.enableVertexAttribArray(L.mPos); gl.vertexAttribPointer(L.mPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, B.nor); gl.enableVertexAttribArray(L.mNor); gl.vertexAttribPointer(L.mNor, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, this.mesh.triCount * 3);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.disableVertexAttribArray(L.mNor);
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(L.lMVP, false, m.mvp);
      const ec = hexToRgb(this.colors.edge);
      gl.uniform4f(L.lColor, ec[0], ec[1], ec[2], 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, B.lines); gl.enableVertexAttribArray(L.lPos); gl.vertexAttribPointer(L.lPos, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.LINES, 0, this.mesh.lines.length / 3);
    }
    paintGizmo(basis) {
      const c = this.gizmo; if (!c) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2), size = c.clientWidth || 76;
      if (c.width !== Math.round(size * dpr)) { c.width = Math.round(size * dpr); c.height = Math.round(size * dpr); }
      const ctx = c.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, size, size);
      const mid = size / 2, len = size * 0.32;
      const axes = [['X', [1, 0, 0], this.colors.axis[0]], ['Y', [0, 1, 0], this.colors.axis[1]], ['Z', [0, 0, 1], this.colors.axis[2]]]
        .map(([name, v, color]) => ({ name, color, x: dot(v, basis.r), y: dot(v, basis.u), z: dot(v, basis.back) }))
        .sort((a, b) => a.z - b.z);
      ctx.lineCap = 'round'; ctx.font = '600 11px "Segoe UI", system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const a of axes) {
        const ex = mid + a.x * len, ey = mid - a.y * len;
        ctx.globalAlpha = a.z < -0.2 ? 0.45 : 1;
        ctx.strokeStyle = a.color; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(mid, mid); ctx.lineTo(ex, ey); ctx.stroke();
        ctx.fillStyle = a.color;
        ctx.fillText(a.name, mid + a.x * (len + 11), mid - a.y * (len + 11));
      }
      ctx.globalAlpha = 1;
    }
    bindInput() {
      const c = this.canvas;
      const startGesture = () => {
        const pts = [...this.pointers.values()];
        if (!pts.length) { this.drag = null; c.classList.remove('dragging'); return; }
        c.classList.add('dragging');
        if (pts.length >= 2) {
          const [a, b] = pts;
          this.drag = { kind: 'pinch', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
        } else {
          const p = pts[0];
          this.drag = { kind: p.button === 1 || p.button === 2 || p.shift || this.mode === 'pan' ? 'pan' : 'rotate', x: p.x, y: p.y };
        }
      };
      c.addEventListener('pointerdown', e => {
        if (e.pointerType === 'mouse' && ![0, 1, 2].includes(e.button)) return;
        e.preventDefault(); c.focus({ preventScroll: true });
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button, shift: e.shiftKey });
        c.setPointerCapture(e.pointerId); startGesture();
      });
      c.addEventListener('pointermove', e => {
        if (!this.pointers.has(e.pointerId) || !this.drag) return;
        e.preventDefault();
        const prev = this.pointers.get(e.pointerId);
        this.pointers.set(e.pointerId, { ...prev, x: e.clientX, y: e.clientY });
        const pts = [...this.pointers.values()];
        if (this.drag.kind === 'pinch' && pts.length >= 2) {
          const [a, b] = pts, x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
          this.panBy(x - this.drag.x, y - this.drag.y);
          this.zoomBy(d / this.drag.d, x, y);
          Object.assign(this.drag, { x, y, d });
        } else {
          const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
          this.drag.x = e.clientX; this.drag.y = e.clientY;
          if (this.drag.kind === 'pan') this.panBy(dx, dy); else this.orbit(dx, dy);
        }
      });
      const end = e => {
        if (!this.pointers.has(e.pointerId)) return;
        this.pointers.delete(e.pointerId);
        if (c.hasPointerCapture(e.pointerId)) c.releasePointerCapture(e.pointerId);
        startGesture();
      };
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) c.addEventListener(type, end);
      c.addEventListener('contextmenu', e => e.preventDefault());
      c.addEventListener('auxclick', e => e.preventDefault());
      c.addEventListener('wheel', e => {
        e.preventDefault();
        const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
        this.zoomBy(Math.exp(-delta * 0.0015), e.clientX, e.clientY);
      }, { passive: false });
      c.addEventListener('keydown', e => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const key = e.key.toLowerCase(), step = e.shiftKey ? 60 : 24;
        let handled = true;
        if (key === 'arrowleft') this.panBy(step, 0);
        else if (key === 'arrowright') this.panBy(-step, 0);
        else if (key === 'arrowup') this.panBy(0, step);
        else if (key === 'arrowdown') this.panBy(0, -step);
        else if (key === '+' || key === '=') this.zoomBy(1.15);
        else if (key === '-' || key === '_') this.zoomBy(1 / 1.15);
        else if (key === 'f' || key === '0') this.fit();
        else if (key === 'r') this.setMode('rotate');
        else if (key === 'p') this.setMode('pan');
        else if (key === 'o') this.setProjection(this.projection === 'orthographic' ? 'perspective' : 'orthographic');
        else if (key === 'home') this.setView('iso');
        else handled = false;
        if (handled) e.preventDefault();
      });
    }
    state() {
      return {
        renderer: this.renderer, projection: this.projection, mode: this.mode,
        hasPart: !!this.part, triangles: this.mesh ? this.mesh.triCount : 0, edges: this.mesh ? this.mesh.lines.length / 6 : 0,
        yaw: this.yaw / DEG, pitch: this.pitch / DEG, viewHeight: this.viewHeight, target: this.target.slice(), stale: this.stale,
      };
    }
  }
  root.RMBViewer = Viewer;
})(window);
