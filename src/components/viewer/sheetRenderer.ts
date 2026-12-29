/**
 * Dessin 3D (WebGL2) des feuilles en train de tourner.
 *
 * Une feuille est une grille souple attachée à la reliure. Sa coupe est un arc de
 * cercle : l'angle passe régulièrement de sa valeur à la reliure à celle du bord
 * libre, ce qui donne la courbure d'une vraie page. La carte graphique calcule
 * tout ; chaque image ne coûte que quelques nombres à envoyer.
 *
 * Repère : origine au milieu de la reliure, x vers la droite, z vers le lecteur.
 */

export interface SheetPose {
  /** 0 : à plat à droite ; 1 : à plat à gauche. */
  t: number;
  /** Courbure en radians ; positive quand le bord libre est en avance vers la gauche. */
  bend: number;
  /** Avance du bas (positive) ou du haut (négative) de la page. */
  tilt: number;
}

export interface SheetDraw extends SheetPose {
  front: WebGLTexture | null;
  /** null : dos de papier blanc (mode une page). */
  back: WebGLTexture | null;
  paperBack: boolean;
  /** Hauteur dans la pile, en px, pour que les feuilles ne se confondent pas. */
  lift: number;
  opacity: number;
}

interface Size {
  pageW: number;
  pageH: number;
  dpr: number;
}

/** Marges du dessin autour du livre : une page levée paraît plus grande. */
const MARGIN_X = 0.06;
const MARGIN_Y = 0.16;
/** Distance de l'œil, en hauteurs de page. */
const EYE = 3.6;
const COLS = 56;
const ROWS = 14;

const CURVE = /* glsl */ `
const float PI = 3.14159265;
// Angle, x et z d'un point à la distance s (0 à 1) de la reliure.
vec3 curve(float s, float y, vec3 pose) {
  float t = clamp(pose.x + pose.z * (2.0 * y - 1.0) * sin(PI * pose.x), 0.0, 1.0);
  float e = pose.y * sin(PI * t);
  float a = clamp(PI * t - e, 0.0, PI);
  float k = clamp(PI * t + e, 0.0, PI) - a;
  float phi = a + k * s;
  if (abs(k) < 0.002) return vec3(phi, s * cos(a), s * sin(a));
  return vec3(phi, (sin(phi) - sin(a)) / k, (cos(a) - cos(phi)) / k);
}`;

const SHEET_VERTEX = /* glsl */ `#version 300 es
precision highp float;
in vec2 grid;
uniform vec2 page, view;
uniform float eye, lift;
uniform vec3 pose;
out vec2 at;
out vec3 surface;
${CURVE}
void main() {
  vec3 c = curve(grid.x, grid.y, pose);
  float x = c.y * page.x, z = c.z * page.x + lift, w = 1.0 - z / eye;
  at = grid;
  surface = vec3(c.x, x, z);
  gl_Position = vec4(x / view.x, (0.5 - grid.y) * page.y / view.y, -z / (2.0 * eye) * w, w);
}`;

const SHEET_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 at;
in vec3 surface;
uniform sampler2D front, back;
uniform bool paperBack;
uniform float eye, opacity;
uniform vec3 pose;
out vec4 color;
void main() {
  float phi = surface.x;
  // Côté visible : la normale de la feuille regarde-t-elle le lecteur ?
  bool isFront = sin(phi) * surface.y + cos(phi) * (eye - surface.z) > 0.0;
  vec3 ink = isFront
    ? texture(front, at).rgb
    : paperBack
      ? mix(vec3(0.965, 0.957, 0.94), texture(front, at).rgb, 0.1)
      : texture(back, vec2(1.0 - at.x, at.y)).rgb;

  // Lumière venant d'en haut : la page s'assombrit en se redressant.
  float facing = clamp(isFront ? cos(phi) : -cos(phi), 0.0, 1.0);
  float light = 1.0 - 0.42 * pow(1.0 - facing, 1.35);
  // Reflet doux du papier, qui glisse sur la courbure.
  float raised = sin(3.14159265 * pose.x);
  float tilt = isFront ? phi : 3.14159265 - phi;
  float sheen = 0.1 * raised * exp(-pow((tilt - 0.5) / 0.22, 2.0));
  // Même ombre de reliure que les pages posées (.fb-page__gutter).
  float g = at.x / GUTTER;
  float gutter = g < 0.38 ? mix(0.2, 0.06, g / 0.38) : mix(0.06, 0.0, clamp((g - 0.38) / 0.62, 0.0, 1.0));
  gutter *= GUTTER_OPACITY;

  color = vec4((ink * light + sheen) * (1.0 - gutter), 1.0) * opacity;
}`;

const SHADOW_VERTEX = /* glsl */ `#version 300 es
precision highp float;
in vec2 grid;
uniform vec2 page, view;
out vec2 at;
void main() {
  at = vec2((grid.x * 2.0 - 1.0) * page.x, grid.y);
  gl_Position = vec4(at.x / view.x, (0.5 - grid.y) * page.y / view.y, 0.0, 1.0);
}`;

/** Ombre portée sur les pages posées : nette près de la feuille, large quand elle est haute. */
const SHADOW_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 at;
uniform vec2 page;
uniform vec3 pose;
uniform vec2 sides;
uniform float opacity;
out vec4 color;
${CURVE}
void main() {
  float reach = 0.0, height = 0.0;
  float side = at.x < 0.0 ? -1.0 : 1.0;
  for (int i = 1; i <= 8; i++) {
    vec3 c = curve(float(i) / 8.0, at.y, pose);
    reach = max(reach, c.y * side);
    height = max(height, c.z);
  }
  float x = abs(at.x) / page.x;
  float raised = sin(PI * pose.x);
  float blur = 0.03 + 0.55 * height;
  float d = clamp((x - reach) / blur, 0.0, 1.0);
  float near = smoothstep(0.0, 0.12, reach);
  float dark = 0.34 * near * pow(1.0 - d, 2.2) + 0.1 * (1.0 - x);
  color = vec4(0.0, 0.0, 0.0, dark * raised * opacity * (side < 0.0 ? sides.x : sides.y));
}`;

function program(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const p = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("WebGL indisponible");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(p, shader);
  }
  gl.bindAttribLocation(p, 0, "grid");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "Programme WebGL invalide");
  const cache = new Map<string, WebGLUniformLocation | null>();
  const at = (name: string) => {
    if (!cache.has(name)) cache.set(name, gl.getUniformLocation(p, name));
    return cache.get(name) ?? null;
  };
  return { p, at };
}

export class SheetRenderer {
  readonly canvas = document.createElement("canvas");
  private gl: WebGL2RenderingContext;
  private sheet;
  private shadow;
  private count: number;
  private anisotropy: { ext: EXT_texture_filter_anisotropic; max: number } | null = null;
  private view = { x: 1, y: 1 };
  private size: Size = { pageW: 1, pageH: 1, dpr: 1 };
  private blank = true;

  /** Lève une erreur si l'appareil ne sait pas faire de WebGL2. */
  constructor(single: boolean, onLost: () => void) {
    this.canvas.className = "fb-sheets";
    this.canvas.setAttribute("aria-hidden", "true");
    const gl = this.canvas.getContext("webgl2", { alpha: true, antialias: true, premultipliedAlpha: true });
    if (!gl) throw new Error("WebGL2 indisponible");
    this.gl = gl;
    this.canvas.addEventListener("webglcontextlost", onLost, { once: true });

    const gutter = (source: string) =>
      source.replace("GUTTER_OPACITY", single ? "0.55" : "1.0").replace(/GUTTER\b/g, single ? "0.03" : "0.07");
    this.sheet = program(gl, SHEET_VERTEX, gutter(SHEET_FRAGMENT));
    this.shadow = program(gl, SHADOW_VERTEX, SHADOW_FRAGMENT);

    const points: number[] = [];
    for (let r = 0; r <= ROWS; r++) for (let c = 0; c <= COLS; c++) points.push(c / COLS, r / ROWS);
    const index: number[] = [];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const i = r * (COLS + 1) + c;
        index.push(i, i + 1, i + COLS + 1, i + 1, i + COLS + 2, i + COLS + 1);
      }
    }
    this.count = index.length;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(index), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const ext = gl.getExtension("EXT_texture_filter_anisotropic");
    if (ext) this.anisotropy = { ext, max: Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) };

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  }

  /** `hinge` : position de la reliure dans le livre, en px. */
  resize(size: Size, hinge: number) {
    this.size = size;
    const { pageW, pageH, dpr } = size;
    // Dimensions paires en pixels réels : le centre du dessin tombe pile sur la reliure.
    const even = (v: number) => Math.ceil((v * dpr) / 2) * 2;
    const w = even(pageW * 2 * (1 + MARGIN_X));
    const h = even(pageH * (1 + 2 * MARGIN_Y));
    this.canvas.width = w;
    this.canvas.height = h;
    this.view = { x: w / dpr / 2, y: h / dpr / 2 };
    this.canvas.style.cssText =
      `width:${w / dpr}px;height:${h / dpr}px;` + `left:${hinge - this.view.x}px;top:${pageH / 2 - this.view.y}px;`;
    this.blank = true;
  }

  createTexture(image: ImageBitmap): WebGLTexture | null {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.anisotropy) gl.texParameterf(gl.TEXTURE_2D, this.anisotropy.ext.TEXTURE_MAX_ANISOTROPY_EXT, this.anisotropy.max);
    return texture;
  }

  deleteTexture(texture: WebGLTexture | null) {
    this.gl.deleteTexture(texture);
  }

  /** `sides` : y a-t-il une page posée à gauche, à droite, pour recevoir l'ombre ? */
  draw(sheets: SheetDraw[], sides: { left: boolean; right: boolean }) {
    const { gl, sheet, shadow, size, view } = this;
    if (!sheets.length && this.blank) return;
    this.blank = !sheets.length;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!sheets.length) return;

    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(shadow.p);
    gl.uniform2f(shadow.at("page"), size.pageW, size.pageH);
    gl.uniform2f(shadow.at("view"), view.x, view.y);
    gl.uniform2f(shadow.at("sides"), sides.left ? 1 : 0, sides.right ? 1 : 0);
    for (const s of sheets) {
      gl.uniform3f(shadow.at("pose"), s.t, s.bend, s.tilt);
      gl.uniform1f(shadow.at("opacity"), s.opacity);
      gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);
    }

    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(sheet.p);
    gl.uniform2f(sheet.at("page"), size.pageW, size.pageH);
    gl.uniform2f(sheet.at("view"), view.x, view.y);
    gl.uniform1f(sheet.at("eye"), size.pageH * EYE);
    gl.uniform1i(sheet.at("front"), 0);
    gl.uniform1i(sheet.at("back"), 1);
    for (const s of sheets) {
      gl.uniform3f(sheet.at("pose"), s.t, s.bend, s.tilt);
      gl.uniform1f(sheet.at("lift"), s.lift);
      gl.uniform1f(sheet.at("opacity"), s.opacity);
      gl.uniform1i(sheet.at("paperBack"), s.paperBack ? 1 : 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, s.back);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, s.front);
      gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);
    }
  }

  destroy() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.canvas.remove();
  }
}
