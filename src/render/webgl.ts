/**
 * WebGL2 preview compositor. Draws a FramePlan, layer by layer, bottom to top.
 *
 * Per layer (texture coordinates equal layer coordinates: (0,0) = top-left):
 *   - fast path (no sharpen/blur): the composite pass samples the source
 *     directly through the crop/flip rectangle and applies the colour stages;
 *   - filter path: a prep pass renders the cropped, flipped, colour-corrected
 *     layer into an FBO at its output size, then sharpen (3×3) and a separable
 *     Gaussian blur run as extra passes, then the composite pass draws it.
 * The composite pass handles position/scale/rotation, opacity, vignette,
 * glitch and wipe (visible rect), blending premultiplied colour.
 *
 * The same operations, in the same order, make up the FFmpeg graph of the
 * final renderer (src-tauri/src/services/render.rs).
 */
import type { Mat3 } from "./color";
import type { FramePlan, LayerPlan } from "./plan";

export type LayerSource =
  | { dynamic: true; el: TexImageSource; width: number; height: number }
  | { dynamic: false; key: string; el: TexImageSource; width: number; height: number };

const VERT = `#version 300 es
in vec2 a_pos;
uniform vec2 u_p0, u_p1, u_p2, u_p3; // clip-space corners: TL, TR, BL, BR
uniform vec4 u_vis;                   // visible part of the layer (uv)
out vec2 v_uv;
void main() {
  vec2 uv = mix(u_vis.xy, u_vis.zw, a_pos);
  vec2 top = mix(u_p0, u_p1, uv.x);
  vec2 bot = mix(u_p2, u_p3, uv.x);
  gl_Position = vec4(mix(top, bot, uv.y), 0.0, 1.0);
  v_uv = uv;
}`;

const COLOR_FNS = `
uniform vec4 u_src;     // texture rect (x0, y0, x1, y1); x0 > x1 flips
uniform bool u_straight; // source alpha is straight: apply colour, then premultiply
uniform vec3 u_gain;
uniform float u_contrast, u_bright;
uniform mat3 u_mat;
uniform sampler2D u_tex;
vec4 colorize(vec4 c) {
  vec3 s1 = clamp((c.rgb * u_gain - 0.5) * u_contrast + 0.5 + u_bright, 0.0, 1.0);
  return vec4(clamp(u_mat * s1, 0.0, 1.0) * c.a, c.a);
}
vec4 fetch(vec2 uv) {
  vec4 c = texture(u_tex, mix(u_src.xy, u_src.zw, uv));
  return u_straight ? colorize(c) : c;
}`;

const PREP_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
${COLOR_FNS}
void main() { o = fetch(v_uv); }`;

const SHARPEN_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_amount;
void main() {
  vec4 c = texture(u_tex, v_uv);
  vec4 n = texture(u_tex, v_uv + vec2(0.0, -u_texel.y)) + texture(u_tex, v_uv + vec2(0.0, u_texel.y))
         + texture(u_tex, v_uv + vec2(-u_texel.x, 0.0)) + texture(u_tex, v_uv + vec2(u_texel.x, 0.0));
  o = clamp(c * (1.0 + 4.0 * u_amount) - n * u_amount, 0.0, 1.0);
  o.rgb = min(o.rgb, vec3(o.a));
}`;

const BLUR_TAPS = 64;
const BLUR_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_dir;      // texel step along the blur axis
uniform float u_w0;
uniform float u_off[${BLUR_TAPS}];
uniform float u_w[${BLUR_TAPS}];
uniform int u_n;
void main() {
  vec4 acc = texture(u_tex, v_uv) * u_w0;
  for (int i = 0; i < ${BLUR_TAPS}; i++) {
    if (i >= u_n) break;
    vec2 d = u_dir * u_off[i];
    acc += (texture(u_tex, v_uv + d) + texture(u_tex, v_uv - d)) * u_w[i];
  }
  o = acc;
}`;

const COMPOSITE_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
${COLOR_FNS}
uniform float u_opacity;
uniform vec2 u_vignette; // amount, size
uniform bool u_glitch;
uniform float u_bands[12];
uniform float u_split;
vec4 at(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0) return vec4(0.0);
  return fetch(uv);
}
void main() {
  vec4 c;
  if (u_glitch) {
    int band = clamp(int(floor(v_uv.y * 12.0)), 0, 11);
    vec2 uv = vec2(v_uv.x + u_bands[band], v_uv.y);
    vec4 g = at(uv);
    vec4 r = at(uv + vec2(u_split, 0.0));
    vec4 b = at(uv - vec2(u_split, 0.0));
    c = vec4(r.r, g.g, b.b, max(g.a, max(r.a, b.a)));
    c.rgb = min(c.rgb, vec3(c.a));
  } else {
    c = fetch(v_uv);
  }
  if (u_vignette.x > 0.0) {
    float d = length((v_uv - 0.5) * 2.0) / sqrt(2.0);
    float k = clamp((d - u_vignette.y) / max(1.0 - u_vignette.y, 0.001), 0.0, 1.0);
    c.rgb *= 1.0 - u_vignette.x * k * k;
  }
  o = c * u_opacity;
}`;

type Program = { prog: WebGLProgram; loc: Map<string, WebGLUniformLocation | null> };
interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  width: number;
  height: number;
}

const IDENTITY_MAT: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const STATIC_CACHE = 32;

export class GlRenderer {
  readonly gl: WebGL2RenderingContext;
  private readonly quad: WebGLVertexArrayObject;
  private readonly prep: Program;
  private readonly sharpen: Program;
  private readonly blur: Program;
  private readonly composite: Program;
  private readonly dynamicTex: WebGLTexture[] = [];
  private readonly staticTex = new Map<string, { tex: WebGLTexture; used: number }>();
  private readonly targets: Target[] = [];
  private frame = 0;
  readonly maxTexture: number;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      // Kept so the frame can be read back (tests, "Export frame" comparison).
      preserveDrawingBuffer: true,
      powerPreference: "low-power",
    });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.quad = vao;
    this.prep = this.program(PREP_FRAG);
    this.sharpen = this.program(SHARPEN_FRAG);
    this.blur = this.program(BLUR_FRAG);
    this.composite = this.program(COMPOSITE_FRAG);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }

  destroy(): void {
    const gl = this.gl;
    for (const t of this.dynamicTex) gl.deleteTexture(t);
    for (const t of this.staticTex.values()) gl.deleteTexture(t.tex);
    for (const t of this.targets) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    for (const p of [this.prep, this.sharpen, this.blur, this.composite]) gl.deleteProgram(p.prog);
  }

  private program(frag: string): Program {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type) as WebGLShader;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? "shader error");
      return sh;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, frag));
    gl.bindAttribLocation(prog, 0, "a_pos");
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? "link error");
    return { prog, loc: new Map() };
  }

  private u(p: Program, name: string): WebGLUniformLocation | null {
    let l = p.loc.get(name);
    if (l === undefined) {
      l = this.gl.getUniformLocation(p.prog, name);
      p.loc.set(name, l);
    }
    return l;
  }

  private newTexture(): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /** Uploads (dynamic: every frame; static: once, LRU cached) and binds to unit 0. */
  private sourceTexture(src: LayerSource, index: number): WebGLTexture {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    if (!src.dynamic) {
      const hit = this.staticTex.get(src.key);
      if (hit) {
        hit.used = this.frame;
        gl.bindTexture(gl.TEXTURE_2D, hit.tex);
        return hit.tex;
      }
      const tex = this.newTexture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src.el);
      this.staticTex.set(src.key, { tex, used: this.frame });
      if (this.staticTex.size > STATIC_CACHE) {
        const oldest = [...this.staticTex].sort((a, b) => a[1].used - b[1].used)[0];
        if (oldest && oldest[1].used !== this.frame) {
          gl.deleteTexture(oldest[1].tex);
          this.staticTex.delete(oldest[0]);
        }
      }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      return tex;
    }
    while (this.dynamicTex.length <= index) this.dynamicTex.push(this.newTexture());
    const tex = this.dynamicTex[index] as WebGLTexture;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src.el);
    return tex;
  }

  private acquire(width: number, height: number, used: Set<Target>): Target {
    const gl = this.gl;
    let t = this.targets.find((x) => !used.has(x) && x.width === width && x.height === height);
    if (!t) {
      const tex = this.newTexture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      t = { tex, fbo, width, height };
      this.targets.push(t);
      // Keep the pool bounded: drop targets of other sizes beyond a handful.
      while (this.targets.length > 8) {
        const i = this.targets.findIndex((x) => !used.has(x) && x !== t);
        if (i < 0) break;
        const [old] = this.targets.splice(i, 1);
        if (old) {
          gl.deleteTexture(old.tex);
          gl.deleteFramebuffer(old.fbo);
        }
      }
    }
    used.add(t);
    return t;
  }

  /** Full-target pass: corners map uv (0,0) to the FBO's first row. */
  private fullPass(p: Program): void {
    const gl = this.gl;
    gl.uniform2f(this.u(p, "u_p0"), -1, -1);
    gl.uniform2f(this.u(p, "u_p1"), 1, -1);
    gl.uniform2f(this.u(p, "u_p2"), -1, 1);
    gl.uniform2f(this.u(p, "u_p3"), 1, 1);
    gl.uniform4f(this.u(p, "u_vis"), 0, 0, 1, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private setColor(p: Program, l: LayerPlan | null, src: [number, number, number, number], straight: boolean): void {
    const gl = this.gl;
    gl.uniform1i(this.u(p, "u_tex"), 0);
    gl.uniform4f(this.u(p, "u_src"), ...src);
    gl.uniform1i(this.u(p, "u_straight"), straight ? 1 : 0);
    const c = l?.color;
    gl.uniform3f(this.u(p, "u_gain"), ...(c?.gain ?? [1, 1, 1]));
    gl.uniform1f(this.u(p, "u_contrast"), c?.contrast ?? 1);
    gl.uniform1f(this.u(p, "u_bright"), c?.brightness ?? 0);
    gl.uniformMatrix3fv(this.u(p, "u_mat"), true, c?.matrix ?? IDENTITY_MAT);
  }

  render(plan: FramePlan, resolve: (layer: LayerPlan) => LayerSource | null): void {
    const gl = this.gl;
    const W = plan.width;
    const H = plan.height;
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    this.frame++;
    gl.bindVertexArray(this.quad);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const maxSide = Math.min(this.maxTexture, 2 * Math.max(W, H));
    let dyn = 0;
    for (const l of plan.layers) {
      const src = resolve(l);
      if (!src || src.width <= 0 || src.height <= 0) continue;
      const crop = l.crop;
      let rect: [number, number, number, number] = [crop.left, crop.top, 1 - crop.right, 1 - crop.bottom];
      if (l.flipH) rect = [rect[2], rect[1], rect[0], rect[3]];
      if (l.flipV) rect = [rect[0], rect[3], rect[2], rect[1]];
      const tex = this.sourceTexture(src, src.dynamic ? dyn++ : 0);
      let straight = true;
      let layerTex = tex;

      if (l.sharpen > 0 || l.blur > 0) {
        const used = new Set<Target>();
        const fw = Math.max(1, Math.min(maxSide, Math.round(l.width)));
        const fh = Math.max(1, Math.min(maxSide, Math.round(l.height)));
        const factor = fw / Math.max(1, l.width);
        let cur = this.acquire(fw, fh, used);
        gl.bindFramebuffer(gl.FRAMEBUFFER, cur.fbo);
        gl.viewport(0, 0, fw, fh);
        gl.useProgram(this.prep.prog);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        this.setColor(this.prep, l, rect, true);
        this.fullPass(this.prep);
        if (l.sharpen > 0) {
          const next = this.acquire(fw, fh, used);
          gl.bindFramebuffer(gl.FRAMEBUFFER, next.fbo);
          gl.useProgram(this.sharpen.prog);
          gl.bindTexture(gl.TEXTURE_2D, cur.tex);
          gl.uniform1i(this.u(this.sharpen, "u_tex"), 0);
          gl.uniform2f(this.u(this.sharpen, "u_texel"), 1 / fw, 1 / fh);
          gl.uniform1f(this.u(this.sharpen, "u_amount"), l.sharpen);
          this.fullPass(this.sharpen);
          used.delete(cur);
          cur = next;
        }
        if (l.blur > 0) {
          const kernel = gaussian(l.blur * factor);
          for (const dir of [
            [1 / fw, 0],
            [0, 1 / fh],
          ] as const) {
            const next = this.acquire(fw, fh, used);
            gl.bindFramebuffer(gl.FRAMEBUFFER, next.fbo);
            gl.useProgram(this.blur.prog);
            gl.bindTexture(gl.TEXTURE_2D, cur.tex);
            gl.uniform1i(this.u(this.blur, "u_tex"), 0);
            gl.uniform2f(this.u(this.blur, "u_dir"), dir[0], dir[1]);
            gl.uniform1f(this.u(this.blur, "u_w0"), kernel.w0);
            gl.uniform1fv(this.u(this.blur, "u_off"), kernel.off);
            gl.uniform1fv(this.u(this.blur, "u_w"), kernel.w);
            gl.uniform1i(this.u(this.blur, "u_n"), kernel.n);
            this.fullPass(this.blur);
            used.delete(cur);
            cur = next;
          }
        }
        layerTex = cur.tex;
        straight = false;
        rect = [0, 0, 1, 1];
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, W, H);
      }

      // Composite.
      const p = this.composite;
      gl.useProgram(p.prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, layerTex);
      this.setColor(p, straight ? l : null, rect, straight);
      const [tl, tr, bl, br] = layerCorners(l, W, H);
      gl.uniform2f(this.u(p, "u_p0"), tl[0], tl[1]);
      gl.uniform2f(this.u(p, "u_p1"), tr[0], tr[1]);
      gl.uniform2f(this.u(p, "u_p2"), bl[0], bl[1]);
      gl.uniform2f(this.u(p, "u_p3"), br[0], br[1]);
      gl.uniform4f(this.u(p, "u_vis"), l.visible.x0, l.visible.y0, l.visible.x1, l.visible.y1);
      gl.uniform1f(this.u(p, "u_opacity"), l.opacity);
      gl.uniform2f(this.u(p, "u_vignette"), l.vignette.amount, l.vignette.size);
      gl.uniform1i(this.u(p, "u_glitch"), l.glitch ? 1 : 0);
      if (l.glitch) {
        gl.uniform1fv(this.u(p, "u_bands"), l.glitch.bands);
        gl.uniform1f(this.u(p, "u_split"), l.glitch.split);
      }
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disable(gl.BLEND);
    }
  }

  /** RGBA of canvas pixels (top-left origin), for tests and diagnostics. */
  readPixels(points: [number, number][]): [number, number, number, number][] {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const px = new Uint8Array(4);
    return points.map(([x, y]) => {
      gl.readPixels(Math.round(x), this.canvas.height - 1 - Math.round(y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return [px[0] ?? 0, px[1] ?? 0, px[2] ?? 0, px[3] ?? 0];
    });
  }
}

/** Clip-space corners (TL, TR, BL, BR) of a layer after scale, rotation and position. */
type Pt = [number, number];
export function layerCorners(l: LayerPlan, W: number, H: number): [Pt, Pt, Pt, Pt] {
  const a = (l.rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const hw = l.width / 2;
  const hh = l.height / 2;
  const at = (x: number, y: number): Pt => {
    const px = l.cx + x * cos - y * sin;
    const py = l.cy + x * sin + y * cos;
    return [(px / W) * 2 - 1, 1 - (py / H) * 2];
  };
  return [at(-hw, -hh), at(hw, -hh), at(-hw, hh), at(hw, hh)];
}

/**
 * Gaussian kernel (radius 3σ) folded into bilinear tap pairs: two adjacent
 * texels are read with one sample placed between them by weight.
 */
export function gaussian(sigma: number): { w0: number; off: Float32Array; w: Float32Array; n: number } {
  const r = Math.min(BLUR_TAPS * 2, Math.max(1, Math.ceil(sigma * 3)));
  const raw: number[] = [];
  let sum = 0;
  for (let i = 0; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    raw.push(v);
    sum += i === 0 ? v : 2 * v;
  }
  const norm = raw.map((v) => v / sum);
  const off = new Float32Array(BLUR_TAPS);
  const w = new Float32Array(BLUR_TAPS);
  let n = 0;
  for (let i = 1; i <= r && n < BLUR_TAPS; i += 2) {
    const a = norm[i] ?? 0;
    const b = norm[i + 1] ?? 0;
    w[n] = a + b;
    off[n] = a + b > 0 ? (i * a + (i + 1) * b) / (a + b) : i;
    n++;
  }
  return { w0: norm[0] ?? 1, off, w, n };
}
