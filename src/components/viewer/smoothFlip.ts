import type { PageFlip } from "page-flip";

/**
 * Affichage fluide pour StPageFlip 2.0.7.
 *
 * On garde du moteur sa géométrie (pli, angles, découpes) et ses événements, et
 * on remplace sa boucle d'affichage. D'origine, elle réécrit à chaque image tous
 * les styles de toutes les pages, même au repos, avance à vitesse constante et ne
 * prépare les pages suivantes qu'une fois le tour commencé. Ici :
 *   - rien ne tourne quand rien ne bouge ;
 *   - seules les propriétés qui changent sont écrites (transform, clip-path, opacity) ;
 *   - les pages voisines sont déjà peintes, invisibles, avant le tour ;
 *   - le mouvement accélère puis ralentit, et la page suit la souris en douceur.
 */

/* ---------- Parties internes de StPageFlip utilisées ici ---------- */

interface Point {
  x: number;
  y: number;
}

interface Page {
  state: { angle: number; area: (Point | null)[]; position: Point; hardDrawingAngle: number };
  orientation: number;
  temporaryCopy: Page | null;
  getElement(): HTMLElement;
  getDrawingDensity(): "hard" | "soft";
  getHardAngle(): number;
  setHardDrawingAngle(angle: number): void;
  setOrientation(orientation: number): void;
  newTemporaryCopy(): Page;
  hideTemporaryCopy(): void;
}

interface Calc {
  getPosition(): Point;
  getCorner(): "top" | "bottom";
  getDirection(): number;
}

interface Render {
  leftPage: Page | null;
  rightPage: Page | null;
  bottomPage: Page | null;
  flippingPage: Page | null;
  /** `pos` est null quand le pli est confondu avec un bord. */
  shadow: { pos: Point | null; angle: number; width: number; opacity: number; progress: number } | null;
  outerShadow: HTMLElement;
  innerShadow: HTMLElement;
  hardShadow: HTMLElement;
  hardInnerShadow: HTMLElement;
  getRect(): { left: number; top: number; width: number; height: number; pageWidth: number };
  getDirection(): number;
  getOrientation(): "portrait" | "landscape";
  convertToGlobal(p: Point): Point;
  isSafari(): boolean;
  finishAnimation(): void;
  clearShadow(): void;
}

interface Flip {
  calc: Calc | null;
  start(pos: Point): boolean;
  do(pos: Point): void;
  flip(pos: Point): void;
  stopMove(): void;
  animateFlippingTo(start: Point, dest: Point, isTurned: boolean, needReset?: boolean): void;
  setState(state: string): void;
  reset(): void;
}

interface Internals {
  getRender(): Render;
  getFlipController(): Flip;
  getPageCollection(): { getPages(): Page[] };
  turnToNextPage(): void;
  turnToPrevPage(): void;
}

const BACK = 1;
const LEFT = 0;
const RIGHT = 1;

/** Retard avec lequel la page rejoint la souris, en ms. */
const FOLLOW_MS = 32;
/** Au-delà, l'image est en retard : le mouvement ralentit au lieu de sauter. */
const MAX_STEP_MS = 50;

/** cubic-bezier(x1, y1, x2, y2), la même courbe que --v-ease dans viewer.css. */
function bezier(x1: number, y1: number, x2: number, y2: number) {
  const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  return (x: number) => {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (at(x1, x2, mid) < x) lo = mid;
      else hi = mid;
    }
    return at(y1, y2, (lo + hi) / 2);
  };
}

const turnEase = bezier(0.45, 0.05, 0.25, 1);
const releaseEase = (t: number) => 1 - (1 - t) ** 3;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const px = (n: number) => `${Math.round(n * 100) / 100}px`;

function rotated(p: Point, origin: Point, angle: number): Point {
  return {
    x: p.x * Math.cos(angle) + p.y * Math.sin(angle) + origin.x,
    y: p.y * Math.cos(angle) - p.x * Math.sin(angle) + origin.y,
  };
}

/**
 * Dégradé d'ombre, en image étirable. Un dégradé CSS oblige la carte graphique à
 * préparer un programme au premier pli, ce qui figeait l'écran une demi-seconde.
 */
function shadowImage(stops: [offset: number, opacity: number][]): string {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 8;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "none";
  const gradient = ctx.createLinearGradient(0, 0, 256, 0);
  for (const [offset, opacity] of stops) gradient.addColorStop(offset, `rgba(0,0,0,${opacity})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 256, 8);
  return `url(${canvas.toDataURL()})`;
}

/* ---------- Installation ---------- */

/**
 * Charge les pages dans `instance` et prend en charge son affichage.
 * Renvoie la fonction qui arrête tout.
 */
export function loadSmoothly(instance: PageFlip, els: HTMLElement[], duration: number): () => void {
  // StPageFlip lance ici une boucle qu'il ne sait pas arrêter : on l'empêche de démarrer.
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = () => 0;
  try {
    instance.loadFromHTML(els);
  } finally {
    window.requestAnimationFrame = raf;
  }

  const pf = instance as unknown as Internals;
  const render = pf.getRender();
  const flip = pf.getFlipController();
  const pages = pf.getPageCollection().getPages();

  let frameId = 0;
  let stopped = false;
  let lastTime = 0;

  /** Position du coin tenu, telle qu'affichée. */
  let shown: Point | null = null;
  /** Position à rejoindre (souris sur la page). */
  let follow: Point | null = null;
  let anim: { elapsed: number; duration: number; at: (t: number) => Point; end: () => void } | null = null;

  const schedule = () => {
    if (!frameId && !stopped) frameId = requestAnimationFrame(tick);
  };

  /* ----- Écriture des styles, seulement s'ils changent ----- */

  const written = new WeakMap<HTMLElement, { base: string; live: Record<string, string> }>();

  function apply(el: HTMLElement, base: string, live: Record<string, string> = {}) {
    let w = written.get(el);
    if (!w || w.base !== base) {
      el.style.cssText = base;
      w = { base, live: {} };
      written.set(el, w);
    }
    for (const name in live) {
      if (w.live[name] === live[name]) continue;
      el.style.setProperty(name, live[name]);
      if (name === "clip-path") el.style.setProperty("-webkit-clip-path", live[name]);
      w.live[name] = live[name];
    }
  }

  const hide = (el: HTMLElement) => apply(el, "display:none");

  function orient(page: Page) {
    const original = page.setOrientation;
    page.setOrientation = function (value) {
      if (this.orientation !== value || !this.getElement().classList.contains(value === LEFT ? "--left" : "--right")) {
        original.call(this, value);
      }
    };
  }
  for (const page of pages) {
    orient(page);
    const copy = page.newTemporaryCopy;
    page.newTemporaryCopy = function () {
      const isNew = this.temporaryCopy === null;
      const result = copy.call(this);
      if (isNew && result !== this) orient(result);
      return result;
    };
  }

  /* ----- Dessin ----- */

  const box = (z: number) => {
    const r = render.getRect();
    return `display:block;left:0;top:0;width:${r.pageWidth}px;height:${r.height}px;z-index:${z};transform-origin:0 0;`;
  };

  function drawFlat(page: Page, side: number, visible = true) {
    const r = render.getRect();
    const x = side === RIGHT ? r.left + r.pageWidth : r.left;
    apply(page.getElement(), box(visible ? 1 : 0) + (visible ? "" : "opacity:0;pointer-events:none;"), {
      transform: `translate3d(${px(x)},${px(r.top)},0)`,
    });
  }

  function drawSoft(page: Page, z: number) {
    const { angle, area, position } = page.state;
    const back = render.getDirection() === BACK;
    const at = render.convertToGlobal(position);
    const points = area
      .filter((p): p is Point => p !== null)
      .map((p) => rotated({ x: back ? position.x - p.x : p.x - position.x, y: p.y - position.y }, { x: 0, y: 0 }, angle))
      .map((p) => `${px(p.x)} ${px(p.y)}`);
    const move =
      render.isSafari() && angle === 0
        ? `translate(${px(at.x)},${px(at.y)})`
        : `translate3d(${px(at.x)},${px(at.y)},0) rotate(${angle.toFixed(5)}rad)`;
    apply(page.getElement(), `${box(z)}will-change:transform;`, {
      transform: move,
      "clip-path": `polygon(${points.join(",")})`,
    });
  }

  function drawHard(page: Page, z: number) {
    const r = render.getRect();
    const left = page.orientation === LEFT;
    const x = left ? r.left : r.left + r.pageWidth;
    apply(
      page.getElement(),
      `${box(z)}transform-origin:${left ? r.pageWidth : 0}px 0;` +
        "will-change:transform;backface-visibility:hidden;-webkit-backface-visibility:hidden;",
      { transform: `translate3d(${px(x)},${px(r.top)},0) rotateY(${page.state.hardDrawingAngle.toFixed(3)}deg)` },
    );
  }

  const castShadow = shadowImage([
    [0, 1],
    [1, 0],
  ]);
  const foldShadow = shadowImage([
    [0, 0.7],
    [0.12, 0.15],
    [0.35, 0.6],
    [1, 0],
  ]);

  /**
   * Ombre d'une page souple, placée dans la page qui la reçoit : elle profite de
   * sa découpe. Sa largeur change vraiment : étirée par scaleX, le navigateur la
   * garderait à sa définition du début, un pixel de large, donc en aplat.
   */
  function drawSoftShadow(el: HTMLElement, page: Page, inner: boolean) {
    const s = render.shadow!;
    const r = render.getRect();
    const back = render.getDirection() === BACK;
    const width = Math.max(inner ? s.width * 0.75 : s.width, 1);
    // L'ombre part du pli, vers la droite ou vers la gauche.
    const flipX = inner !== back ? -1 : 1;

    const at = render.convertToGlobal(s.pos!);
    let origin = { x: r.left + r.pageWidth, y: r.top };
    let tilt = 0;
    if (page === render.flippingPage || page === render.bottomPage) {
      origin = render.convertToGlobal(page.state.position);
      tilt = page.state.angle;
    }
    const p = rotated({ x: at.x - origin.x, y: at.y - origin.y }, { x: 0, y: 0 }, tilt);
    const angle = s.angle + (3 * Math.PI) / 2 - tilt;

    const host = page.getElement();
    if (el.parentElement !== host) host.appendChild(el);
    apply(
      el,
      `position:absolute;display:block;left:0;top:-100px;height:${r.height * 2}px;will-change:opacity;` +
        `transform-origin:0 100px;background:${inner ? foldShadow : castShadow} 0 0/100% 100%;`,
      {
        transform: `translate3d(${px(p.x)},${px(p.y)},0) rotate(${angle.toFixed(5)}rad) scaleX(${flipX})`,
        width: px(width),
        opacity: s.opacity.toFixed(3),
      },
    );
  }

  /** Ombre d'une couverture rigide : dense à la reliure, fondue vers le bord. */
  function drawHardShadow(el: HTMLElement, inner: boolean) {
    const s = render.shadow!;
    const r = render.getRect();
    const progress = s.progress > 100 ? 200 - s.progress : s.progress;
    const width = Math.min(((100 - progress) * 2.5 * r.pageWidth) / 100 + 20, r.pageWidth);
    const onRight = (render.getDirection() !== BACK) === s.progress > 100;
    const flipX = inner === onRight ? 1 : -1;
    apply(
      el,
      `display:block;left:0;top:0;z-index:${inner ? 5 : 4};height:${r.height}px;` +
        "will-change:opacity;transform-origin:0 0;" +
        `background:${castShadow} 0 0/100% 100%;`,
      {
        transform: `translate3d(${px(r.left + r.pageWidth)},${px(r.top)},0) scaleX(${flipX})`,
        width: px(width),
        opacity: (inner ? (s.opacity * progress) / 100 : s.opacity).toFixed(3),
      },
    );
  }

  /** Pages voisines gardées peintes, invisibles, entre deux tours. */
  let warm = new Map<Page, number>();

  function pickWarm() {
    warm = new Map();
    const portrait = render.getOrientation() === "portrait";
    const first = pages.indexOf((render.leftPage ?? render.rightPage) as Page);
    if (first < 0) return;
    for (let i = first - (portrait ? 1 : 2); i <= first + (portrait ? 1 : 3); i++) {
      const page = pages[i];
      if (!page || page === render.leftPage || page === render.rightPage) continue;
      const side = portrait || i % 2 === 0 ? RIGHT : LEFT;
      page.setOrientation(side);
      warm.set(page, side);
    }
    // Page seule : StPageFlip plie une copie de la page courante, créée ici à l'avance.
    const current = render.rightPage;
    if (portrait && current?.getElement().dataset.state === "loaded" && first < pages.length - 1) {
      warm.set(current.newTemporaryCopy(), RIGHT);
    }
  }

  function draw() {
    const { leftPage, rightPage, bottomPage, flippingPage } = render;
    const portrait = render.getOrientation() === "portrait";
    const hard = flippingPage?.getDrawingDensity() === "hard";
    const back = render.getDirection() === BACK;
    if (!flippingPage) pickWarm();

    const drawn = new Set<Page>();
    const still = (page: Page | null, side: number, turning: boolean) => {
      if (!page || page === bottomPage || page === flippingPage) return;
      drawn.add(page);
      if (turning) {
        page.setHardDrawingAngle(180 + flippingPage!.getHardAngle());
        drawHard(page, 5);
      } else drawFlat(page, side);
    };
    const bottom = portrait && back ? null : bottomPage;
    if (!portrait) still(leftPage, LEFT, hard && back);
    if (rightPage && rightPage === bottomPage && !bottom) {
      drawn.add(rightPage);
      drawFlat(rightPage, RIGHT);
    } else still(rightPage, RIGHT, hard && !back);

    if (bottom) {
      drawn.add(bottom);
      if (hard) drawHard(bottom, 3);
      else drawSoft(bottom, 3);
    }
    if (flippingPage) {
      drawn.add(flippingPage);
      if (hard) drawHard(flippingPage, 5);
      else drawSoft(flippingPage, 5);
    }

    for (const page of pages) {
      const copy = page.temporaryCopy;
      if (copy && !drawn.has(copy)) {
        if (warm.has(copy)) drawFlat(copy, RIGHT, false);
        else page.hideTemporaryCopy();
      }
      if (drawn.has(page)) continue;
      const side = warm.get(page);
      if (side === undefined) hide(page.getElement());
      else drawFlat(page, side, false);
    }

    if (render.shadow?.pos && flippingPage && !hard) {
      const under = bottom ?? rightPage;
      if (under) drawSoftShadow(render.outerShadow, under, false);
      drawSoftShadow(render.innerShadow, flippingPage, true);
    } else {
      render.outerShadow.remove();
      render.innerShadow.remove();
    }
    if (render.shadow && flippingPage && hard) {
      drawHardShadow(render.hardShadow, false);
      drawHardShadow(render.hardInnerShadow, true);
    } else {
      hide(render.hardShadow);
      hide(render.hardInnerShadow);
    }
  }

  /* ----- Mouvement ----- */

  const fold = flip.do.bind(flip);
  /** false : position limite que StPageFlip ne sait pas calculer (page à plat). */
  const moveTo = (p: Point) => {
    shown = p;
    try {
      fold(p);
      return true;
    } catch {
      return false;
    }
  };

  function tick(time: number) {
    frameId = 0;
    if (stopped) return;
    let drawable = true;
    const dt = lastTime ? Math.min(time - lastTime, MAX_STEP_MS) : 0;

    if (anim) {
      anim.elapsed += dt;
      if (anim.elapsed >= anim.duration) {
        const { end } = anim;
        anim = null;
        end();
      } else drawable = moveTo(anim.at(anim.elapsed / anim.duration));
    } else if (follow && shown) {
      const k = 1 - Math.exp(-dt / FOLLOW_MS);
      const next = { x: mix(shown.x, follow.x, k), y: mix(shown.y, follow.y, k) };
      if (Math.hypot(follow.x - next.x, follow.y - next.y) < 0.3) {
        drawable = moveTo(follow);
        follow = null;
      } else drawable = moveTo(next);
    }

    const moving = anim !== null || follow !== null;
    lastTime = moving ? time : 0;
    if (moving) schedule();
    // Sinon l'image précédente reste affichée une image de plus.
    if (drawable) draw();
  }

  render.finishAnimation = () => {
    follow = null;
    if (!anim) return;
    const { at, end } = anim;
    anim = null;
    moveTo(at(1));
    end();
  };

  const width = () => render.getRect().pageWidth;
  /** Le coin de la page posée à plat. */
  const restingCorner = (): Point => ({
    x: width() - 1,
    y: flip.calc?.getCorner() === "bottom" ? render.getRect().height - 1 : 1,
  });

  const start = flip.start.bind(flip);
  flip.start = (pos) => {
    shown = null;
    follow = null;
    return start(pos);
  };

  // Page tenue à la souris, ou coin survolé : elle rejoint la position au lieu d'y sauter.
  flip.do = (pos) => {
    if (!flip.calc) return;
    anim = null;
    if (!shown) moveTo(restingCorner());
    follow = pos;
    schedule();
  };

  let turning = false;
  let from: { at: Point; direction: number; corner: string } | null = null;
  const turn = flip.flip.bind(flip);
  flip.flip = (pos) => {
    // Coin déjà soulevé par le survol : le tour part de là.
    from =
      !anim && shown && flip.calc
        ? { at: shown, direction: flip.calc.getDirection(), corner: flip.calc.getCorner() }
        : null;
    turning = true;
    try {
      turn(pos);
    } finally {
      turning = false;
      from = null;
    }
  };

  flip.stopMove = () => {
    if (!flip.calc) return;
    const aim = follow ?? shown ?? flip.calc.getPosition();
    const y = flip.calc.getCorner() === "bottom" ? render.getRect().height : 0;
    flip.animateFlippingTo(shown ?? aim, { x: aim.x <= 0 ? -width() : width(), y }, aim.x <= 0);
  };

  flip.animateFlippingTo = (startAt, dest, isTurned, needReset = true) => {
    const calc = flip.calc;
    if (!calc) return;

    // Coin survolé : simple suivi, la souris reprend la main à tout moment.
    if (!needReset) {
      flip.do(dest);
      return;
    }

    let a = startAt;
    let lift = 0;
    let ease = releaseEase;
    let time = Math.max(240, duration * Math.min(1, Math.abs(dest.x - startAt.x) / (2 * width())));
    if (turning) {
      const same = from && from.direction === calc.getDirection() && from.corner === calc.getCorner();
      a = same ? from!.at : restingCorner();
      // Le coin se soulève en arc au milieu du tour, comme une vraie page.
      lift = render.getRect().height * 0.1 * (calc.getCorner() === "bottom" ? -1 : 1);
      ease = turnEase;
      time = duration;
    }

    follow = null;
    lastTime = 0;
    anim = {
      elapsed: 0,
      duration: duration <= 1 ? 1 : time,
      at: (t) => {
        const e = ease(t);
        return { x: mix(a.x, dest.x, e), y: mix(a.y, dest.y, e) + lift * Math.sin(Math.PI * e) };
      },
      end: () => {
        if (!flip.calc) return;
        if (isTurned) {
          if (flip.calc.getDirection() === BACK) pf.turnToPrevPage();
          else pf.turnToNextPage();
        }
        render.bottomPage = null;
        render.flippingPage = null;
        render.clearShadow();
        shown = null;
        flip.setState("read");
        flip.reset();
      },
    };
    schedule();
  };

  // Tout changement de page ou de taille redessine le livre.
  render.clearShadow = () => {
    render.shadow = null;
    schedule();
  };
  for (const name of ["setLeftPage", "setRightPage", "update", "reload"] as const) {
    const target = render as unknown as Record<string, (...args: unknown[]) => unknown>;
    const original = target[name].bind(render);
    target[name] = (...args) => {
      schedule();
      return original(...args);
    };
  }
  schedule();

  return () => {
    stopped = true;
    cancelAnimationFrame(frameId);
  };
}
