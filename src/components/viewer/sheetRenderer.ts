/**
 * Dessin (WebGL2) des feuilles en train de tourner.
 *
 * La page est prise par un coin et se replie : une ligne de pli balaie la feuille,
 * du coin jusqu'à la reliure, et la partie repliée se couche à plat de l'autre
 * côté. Le pli est arrondi, comme du papier souple. La carte graphique calcule
 * tout ; chaque image ne coûte que quelques nombres à envoyer.
 *
 * Repère d'une feuille : X va de la reliure vers le bord extérieur, Y vers le coin
 * tenu. Une feuille prise à gauche est la même, vue dans un miroir.
 */

export interface SheetPose {
  /** Avancement du pli : 0 à plat d'un côté, 1 à plat de l'autre. */
  fold: number;
  /** Inclinaison du pli, en radians ; 0 : parallèle à la reliure. */
  angle: number;
  /** Feuille prise à gauche. */
  mirror: boolean;
  /** Prise par le coin du haut. */
  top: boolean;
}

export interface SheetDraw extends SheetPose {
  /** Page de droite et page de gauche portées par la feuille. */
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

/** Marges du dessin autour du livre : le coin replié dépasse un peu. */
const MARGIN_X = 0.06;
const MARGIN_Y = 0.16;
/** Distance de l'œil, en hauteurs de page : grande, la page reste à plat sur le livre. */
const EYE = 12;
/** Rayon du pli au milieu du tour, en largeurs de page. */
const RADIUS = 0.075;
const COLS = 90;
const ROWS = 50;

const FOLD = /* glsl */ `
const float PI = 3.14159265;
uniform vec2 page;
uniform vec4 pose; // avancement, inclinaison, miroir (-1 ou 1), coin du haut (0 ou 1)
float raised() { return sin(PI * pose.x); }
float radius() { return RADIUS * page.x * raised() + 0.01; }
vec2 across() { return vec2(cos(pose.y), sin(pose.y)); }
// Distance au pli, positive du côté replié. La reliure n'est jamais dépassée : la page y reste attachée.
float beyond(vec2 p) {
  vec2 n = across();
  return dot(p, n) - max(0.0, page.y * n.y) - page.x * n.x * (1.0 - pose.x);
}
// Ombre de la partie repliée sur ce qui est dessous.
float shadow(vec2 p) {
  float d = beyond(p), r = radius(), away = d - r;
  if (away < 0.0) {
    // Point de la feuille qui se trouve au-dessus de p, et distance au bord de la feuille.
    vec2 over = p + (PI * r - 2.0 * d) * across();
    vec2 q = abs(over - 0.5 * page) - 0.5 * page;
    away = length(max(q, 0.0));
  }
  float soft = page.x * (0.02 + 0.13 * raised());
  float k = clamp(1.0 - away / soft, 0.0, 1.0);
  return 0.34 * k * k * smoothstep(0.0, 0.25, raised());
}`.replace("RADIUS", String(RADIUS));

const SHEET_VERTEX = /* glsl */ `#version 300 es
precision highp float;
in vec2 grid;
uniform vec2 view;
uniform float eye, lift;
out vec2 at;
out vec2 flat_;
out float past;
${FOLD}
void main() {
  at = grid;
  vec2 p = vec2(grid.x, pose.w > 0.5 ? 1.0 - grid.y : grid.y) * page;
  float d = beyond(p), r = radius(), z = 0.0;
  flat_ = p;
  past = d;
  if (d > 0.0) {
    // La feuille s'enroule sur un demi-cylindre, puis repart à plat dans l'autre sens.
    float turn = min(d / r, PI);
    float along = r * sin(turn) - max(d - PI * r, 0.0);
    z = r * (1.0 - cos(turn));
    p += (along - d) * across();
  }
  float y = pose.w > 0.5 ? page.y - p.y : p.y;
  z += lift;
  float w = 1.0 - z / eye;
  gl_Position = vec4(pose.z * p.x / view.x, (0.5 * page.y - y) / view.y, -z / (2.0 * eye) * w, w);
}`;

const SHEET_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 at;
in vec2 flat_;
in float past;
uniform sampler2D front, back;
uniform bool paperBack;
uniform float opacity;
out vec4 color;
${FOLD}
void main() {
  float r = radius(), turn = clamp(past / r, 0.0, PI);
  bool folded = turn > 0.5 * PI;
  vec3 ink;
  if ((pose.z > 0.0) != folded) ink = texture(front, at).rgb;
  else if (paperBack) ink = mix(vec3(0.965, 0.957, 0.94), texture(front, at).rgb, 0.1);
  else ink = texture(back, vec2(1.0 - at.x, at.y)).rgb;

  // Volume du pli : la page fonce en se redressant, un reflet court le long de l'arrondi.
  float strength = smoothstep(0.0, 0.3, raised());
  float light = 1.0 - 0.3 * strength * pow(1.0 - abs(cos(turn)), 1.3);
  float after = past - PI * r;
  if (folded) {
    light -= 0.1 * strength * exp(-max(after, 0.0) / (0.1 * page.x));
    light += 0.07 * strength * exp(-pow((after - 0.05 * page.x) / (0.045 * page.x), 2.0));
  } else {
    light *= 1.0 - shadow(flat_) * step(past, 0.0);
  }
  // Même ombre de reliure que les pages posées (.fb-page__gutter).
  float g = at.x / GUTTER;
  float gutter = g < 0.38 ? mix(0.2, 0.06, g / 0.38) : mix(0.06, 0.0, clamp((g - 0.38) / 0.62, 0.0, 1.0));
  gutter *= GUTTER_OPACITY;

  color = vec4(min(ink * light, 1.0) * (1.0 - gutter), 1.0) * opacity;
}`;

const SHADOW_VERTEX = /* glsl */ `#version 300 es
precision highp float;
in vec2 grid;
uniform vec2 page, view;
out vec2 at;
void main() {
  at = vec2((grid.x * 2.0 - 1.0) * page.x, grid.y * page.y);
  gl_Position = vec4(at.x / view.x, (0.5 * page.y - at.y) / view.y, 0.0, 1.0);
}`;

/** Ombre portée sur les pages posées. */
const SHADOW_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 at;
uniform vec2 sides;
uniform float opacity;
out vec4 color;
${FOLD}
void main() {
  vec2 p = vec2(at.x * pose.z, pose.w > 0.5 ? page.y - at.y : at.y);
  color = vec4(0.0, 0.0, 0.0, shadow(p) * opacity * (at.x < 0.0 ? sides.x : sides.y));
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

    const setPose = (at: WebGLUniformLocation | null, s: SheetPose) =>
      gl.uniform4f(at, s.fold, s.angle, s.mirror ? -1 : 1, s.top ? 1 : 0);

    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(shadow.p);
    gl.uniform2f(shadow.at("page"), size.pageW, size.pageH);
    gl.uniform2f(shadow.at("view"), view.x, view.y);
    gl.uniform2f(shadow.at("sides"), sides.left ? 1 : 0, sides.right ? 1 : 0);
    for (const s of sheets) {
      setPose(shadow.at("pose"), s);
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
      setPose(sheet.at("pose"), s);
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
