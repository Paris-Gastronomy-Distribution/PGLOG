import { spreadStart, type BookMode } from "./layout";
import { SheetRenderer, type SheetDraw } from "./sheetRenderer";

/**
 * Livre feuilletable.
 *
 * Les pages posées sont de simples éléments HTML ; seules les feuilles en train de
 * tourner sont dessinées en 3D (voir sheetRenderer.ts). Une « position » compte les
 * feuilles déjà tournées : en double page, la position k montre les pages 2k-1 et 2k.
 *
 * Plusieurs feuilles peuvent tourner en même temps, et chacune peut être rattrapée
 * ou renvoyée en cours de route : le mouvement repart de sa vitesse du moment.
 */

/** Durée d'un tour de page complet, en ms : proche de --v-flip dans viewer.css. */
const TURN_MS = 950;
/** Courbure maximale d'une feuille, en radians, et d'une couverture (plus rigide). */
const BEND = 0.88;
const COVER_BEND = 0.34;
/** Avance du coin par lequel on tourne. */
const TILT = 0.075;
/** Coin soulevé au survol. */
const PEEK = 0.1;
/** Temps que met la feuille à rejoindre la souris ou le doigt. */
const FOLLOW_MS = 45;
/** Attente maximale des images d'une feuille avant de changer de page sans animation. */
const WAIT_MS = 1500;
const MAX_FLYING = 6;

type Corner = "top" | "bottom";

interface Sheet {
  /** Positions du livre avant et après cette feuille. */
  a: number;
  b: number;
  t: number;
  /** Vitesse, en tours par ms. */
  v: number;
  goal: 0 | 1;
  move: { from: number; kick: number; elapsed: number; ms: number } | null;
  /** Avancement demandé par la souris ou le doigt. */
  held: number | null;
  /** Sens de la courbure, de -1 à 1, lissé quand la feuille repart dans l'autre sens. */
  lean: number;
  corner: 1 | -1;
}

interface Options {
  container: HTMLElement;
  pages: HTMLElement[];
  mode: BookMode;
  pageW: number;
  pageH: number;
  start: number;
  mouse: boolean;
  /** Mouvement réduit demandé dans le système : pages changées sans animation. */
  still: boolean;
  /** Adresse de l'image à utiliser pour une page pendant l'animation. */
  imageUrl: (index: number) => string;
  /** Le livre part vers cette page (première de la double page). */
  onTarget: (index: number) => void;
  /** Plus rien ne bouge. */
  onSettle: (index: number) => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class BookEngine {
  private o: Options;
  private count: number;
  private double: boolean;
  /** Dernière position possible. */
  private last: number;
  /** Position vers laquelle vont les feuilles. */
  private pos: number;
  /** Changements demandés, en attente de leurs images. */
  private queue: { to: number; corner: Corner; since: number }[] = [];
  /** Feuilles en mouvement, de la première à la dernière dans le livre, sans trou. */
  private flying: Sheet[] = [];
  private renderer: SheetRenderer | null = null;
  private textures = new Map<number, { texture: WebGLTexture | null; url: string }>();
  private generation = 0;
  private frame = 0;
  private lastTime = 0;
  private dead = false;
  private moving = false;
  private interactive = true;
  private warmed = false;
  private styles = new WeakMap<HTMLElement, string>();
  private drag: { sheet: Sheet; forward: boolean; x0: number; trail: { t: number; at: number }[] } | null = null;
  private peek: Sheet | null = null;
  /** Dernière position de la souris sur le livre. */
  private pointer: { clientX: number; clientY: number } | null = null;
  private press: { x: number; y: number; id: number } | null = null;
  private cleanup: (() => void)[] = [];

  constructor(options: Options) {
    this.o = options;
    this.count = options.pages.length;
    this.double = options.mode === "double";
    this.last = this.double ? Math.floor(this.count / 2) : this.count - 1;
    this.pos = this.positionOf(options.start);

    if (!options.still) {
      try {
        this.renderer = new SheetRenderer(!this.double, () => this.loseRenderer());
      } catch (err) {
        // Appareil sans 3D : les pages changent sans animation.
        console.warn("Animation 3D indisponible", err);
      }
    }
    options.container.append(...options.pages);
    if (this.renderer) options.container.append(this.renderer.canvas);
    this.fit();
    this.place();
    if (options.mouse) this.listenToMouse();
    void this.fillTextures();
  }

  /* ---------- Pages et positions ---------- */

  private positionOf(index: number) {
    return this.double ? Math.floor((clamp(index, 0, this.count - 1) + 1) / 2) : clamp(index, 0, this.count - 1);
  }
  private indexOf(position: number) {
    return spreadStart(this.double ? position * 2 - 1 : position, this.count, this.o.mode);
  }
  private leftPage(position: number) {
    return this.double && position > 0 ? position * 2 - 1 : -1;
  }
  private rightPage(position: number) {
    const i = this.double ? position * 2 : position;
    return i < this.count ? i : -1;
  }
  /** Position demandée, tours en attente compris. */
  private get wanted() {
    return this.queue.at(-1)?.to ?? this.pos;
  }

  /* ---------- Commandes ---------- */

  next(corner: Corner = "bottom") {
    this.go(this.wanted + 1, corner);
  }
  prev(corner: Corner = "bottom") {
    this.go(this.wanted - 1, corner);
  }
  goTo(index: number) {
    this.go(this.positionOf(index), "bottom");
  }

  private go(to: number, corner: Corner) {
    if (this.dead || this.drag || to < 0 || to > this.last || to === this.wanted) return;
    this.queue.push({ to, corner, since: performance.now() });
    this.moving = true;
    this.o.onTarget(this.indexOf(to));
    this.pump();
  }

  /** Lance les tours en attente dont les images sont prêtes. */
  private pump() {
    while (this.queue.length) {
      const { to, corner, since } = this.queue[0];
      const lo = Math.min(this.pos, to);
      const hi = Math.max(this.pos, to);
      const ready = this.ready(lo, hi);
      if (!ready && this.renderer) {
        this.sheetPages(lo, hi).forEach((i) => void this.loadTexture(i));
        if (performance.now() - since < WAIT_MS) {
          this.schedule();
          return;
        }
      }
      this.queue.shift();
      if (ready) this.launch(to, corner);
      else {
        this.flying = [];
        this.pos = to;
      }
    }
    this.schedule();
  }

  private launch(to: number, corner: Corner) {
    const forward = to > this.pos;
    this.dropPeek(forward);
    let edge = this.pos;
    // Feuilles déjà en l'air dans l'autre sens : elles font demi-tour.
    for (const s of forward ? this.flying : [...this.flying].reverse()) {
      if (forward ? s.a >= this.pos && s.b <= to : s.b <= this.pos && s.a >= to) {
        this.send(s, forward ? 1 : 0);
        edge = forward ? s.b : s.a;
      }
    }
    if (edge !== to) {
      // Grand saut en cours qui dépasse la destination : on l'abandonne.
      this.flying = this.flying.filter((s) => (forward ? s.b <= edge : s.a >= edge));
      const sheet = this.newSheet(Math.min(edge, to), Math.max(edge, to), forward, corner);
      this.send(sheet, forward ? 1 : 0);
    }
    this.pos = to;
    if (this.flying.length > MAX_FLYING) (forward ? this.flying[0] : this.flying.at(-1)!).move!.elapsed = 1e6;
  }

  private newSheet(a: number, b: number, forward: boolean, corner: Corner): Sheet {
    const sheet: Sheet = {
      a,
      b,
      t: forward ? 0 : 1,
      v: 0,
      goal: forward ? 0 : 1,
      move: null,
      held: null,
      lean: forward ? 1 : -1,
      corner: corner === "top" ? -1 : 1,
    };
    if (forward) this.flying.push(sheet);
    else this.flying.unshift(sheet);
    return sheet;
  }

  /** Envoie une feuille d'un côté, à partir de sa position et de sa vitesse actuelles. */
  private send(s: Sheet, goal: 0 | 1) {
    const way = goal ? 1 : -1;
    const distance = Math.abs(goal - s.t);
    const ms = TURN_MS * Math.max(0.35, Math.sqrt(distance));
    const speed = s.v * ms * way;
    // Petite impulsion de départ : la réponse au clic est immédiate. Une feuille
    // renvoyée en sens inverse finit d'abord son élan.
    const kick = (speed < -0.05 ? Math.max(speed, -0.8) : clamp(speed, 0.75 * distance, 2.2 * distance)) * way;
    s.goal = goal;
    s.held = null;
    s.move = { from: s.t, kick, elapsed: 0, ms };
  }

  /* ---------- Souris et doigt ---------- */

  /** Position du pointeur par rapport à la reliure, en largeurs de page. */
  private local(clientX: number, clientY: number) {
    const r = this.o.container.getBoundingClientRect();
    const scale = r.width / (this.o.pageW * (this.double ? 2 : 1)) || 1;
    return {
      x: (clientX - r.left) / scale / this.o.pageW - (this.double ? 1 : 0),
      y: (clientY - r.top) / scale / this.o.pageH,
    };
  }

  /** Prend une page. Renvoie false s'il n'y a rien à tourner de ce côté. */
  startDrag(forward: boolean, clientX: number, clientY: number): boolean {
    if (this.dead || this.drag || this.queue.length || !this.interactive || !this.renderer) return false;
    const p = this.local(clientX, clientY);
    if (this.double && forward !== p.x > 0) return false;
    const to = this.pos + (forward ? 1 : -1);
    if (to < 0 || to > this.last || !this.ready(Math.min(to, this.pos), Math.max(to, this.pos))) return false;

    this.dropPeek(forward);
    // Une feuille est peut-être encore en l'air de ce côté : on la rattrape.
    const caught = this.flying.find((s) => (forward ? s.a === this.pos : s.b === this.pos));
    const sheet = caught ?? this.newSheet(Math.min(to, this.pos), Math.max(to, this.pos), forward, p.y < 0.5 ? "top" : "bottom");
    sheet.move = null;
    sheet.held = sheet.t;
    this.drag = { sheet, forward, x0: p.x, trail: [] };
    this.moving = true;
    this.schedule();
    return true;
  }

  moveDrag(clientX: number) {
    const d = this.drag;
    if (!d) return;
    const { x } = this.local(clientX, 0);
    const travel = this.double ? Math.abs(d.x0) + 1 : 1.15;
    const u = clamp((d.forward ? d.x0 - x : x - d.x0) / travel, 0, 1);
    // Le bord de la page reste sous le pointeur : son abscisse suit un cosinus.
    const turned = Math.acos(1 - 2 * u) / Math.PI;
    d.sheet.held = d.forward ? turned : 1 - turned;
    d.trail.push({ t: d.sheet.held, at: performance.now() });
    if (d.trail.length > 6) d.trail.shift();
    this.schedule();
  }

  endDrag(cancel = false) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    const s = d.sheet;
    const now = performance.now();
    const first = d.trail.find((p) => now - p.at < 90);
    const end = d.trail.at(-1);
    s.v = first && end && end.at > first.at ? (end.t - first.t) / (end.at - first.at) : 0;
    // Un geste vif suffit, même court : on regarde où la page irait sur son élan.
    const aim = (s.held ?? s.t) + s.v * 180;
    const turn = !cancel && (d.forward ? aim > 0.42 : aim < 0.58);
    if (turn) {
      this.pos = d.forward ? s.b : s.a;
      this.o.onTarget(this.indexOf(this.pos));
    }
    this.send(s, turn === d.forward ? 1 : 0);
    this.schedule();
  }

  private dropPeek(forward: boolean) {
    const s = this.peek;
    this.peek = null;
    if (!s) return;
    // Même côté : la feuille soulevée sert de départ. Sinon elle retombe.
    const sameSide = forward ? s.a === this.pos : s.b === this.pos;
    if (!sameSide) this.flying = this.flying.filter((f) => f !== s);
    else s.held = null;
  }

  private listenToMouse() {
    const el = this.o.container;
    const listen = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      el.addEventListener(type, fn);
      this.cleanup.push(() => el.removeEventListener(type, fn));
    };
    listen("pointerdown", (e) => {
      if (e.button !== 0 || !e.isPrimary || !this.interactive) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      this.press = { x: e.clientX, y: e.clientY, id: e.pointerId };
    });
    listen("pointermove", (e) => {
      if (this.drag) this.moveDrag(e.clientX);
      else if (this.press) {
        const dx = e.clientX - this.press.x;
        if (Math.abs(dx) > 5 && this.startDrag(dx < 0, this.press.x, this.press.y)) this.moveDrag(e.clientX);
      } else if (e.pointerType === "mouse") {
        this.pointer = { clientX: e.clientX, clientY: e.clientY };
        this.hover();
      }
    });
    const release = (e: PointerEvent) => {
      const press = this.press;
      this.press = null;
      if (!press || press.id !== e.pointerId) return;
      if (this.drag) this.endDrag(e.type === "pointercancel");
      else if (e.type === "pointerup" && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 5) {
        const p = this.local(e.clientX, e.clientY);
        const corner = p.y < 0.5 ? "top" : "bottom";
        if (p.x > (this.double ? 0 : 0.4)) this.next(corner);
        else this.prev(corner);
      }
    };
    listen("pointerup", release);
    listen("pointercancel", release);
    listen("pointerleave", () => {
      this.pointer = null;
      this.endPeek();
    });
  }

  /** Survol du bord extérieur : la page se soulève un peu, pour inviter à la tourner. */
  private hover() {
    if (!this.pointer) return;
    const p = this.local(this.pointer.clientX, this.pointer.clientY);
    const forward = p.x > 0.5;
    const onEdge = this.interactive && (forward ? p.x > 0.86 : this.double ? p.x < -0.86 : false);
    if (!onEdge) {
      this.endPeek();
      return;
    }
    if (this.peek || this.flying.length || this.queue.length) return;
    const to = this.pos + (forward ? 1 : -1);
    if (to < 0 || to > this.last || !this.ready(Math.min(to, this.pos), Math.max(to, this.pos))) return;
    const sheet = this.newSheet(Math.min(to, this.pos), Math.max(to, this.pos), forward, p.y < 0.5 ? "top" : "bottom");
    sheet.held = forward ? PEEK : 1 - PEEK;
    this.peek = sheet;
    this.schedule();
  }

  private endPeek() {
    const s = this.peek;
    if (!s) return;
    this.peek = null;
    this.send(s, s.t < 0.5 ? 0 : 1);
    this.schedule();
  }

  /** Souris active ou non (désactivée pendant le zoom). */
  setInteractive(value: boolean) {
    this.interactive = value;
    if (!value) {
      this.endPeek();
      this.endDrag(true);
    }
  }

  /* ---------- Images des feuilles ---------- */

  /** Recto et verso de la feuille qui mène de la position a à la position b. */
  private sheetPages(a: number, b: number) {
    return this.double ? [this.rightPage(a), this.leftPage(b)] : [this.rightPage(a)];
  }

  private ready(a: number, b: number) {
    return this.renderer !== null && this.sheetPages(a, b).every((i) => this.textures.get(i)?.texture);
  }

  private async loadTexture(i: number) {
    const url = i >= 0 ? this.o.imageUrl(i) : "";
    if (!url || this.textures.get(i)?.url === url) return;
    const generation = this.generation;
    const previous = this.textures.get(i)?.texture ?? null;
    this.textures.set(i, { texture: previous, url });
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(String(response.status));
      const blob = await response.blob();
      // Décodage et mise à la taille exacte hors du fil principal.
      const size = {
        resizeWidth: Math.round(this.o.pageW * this.dpr),
        resizeHeight: Math.round(this.o.pageH * this.dpr),
      };
      const bitmap = await createImageBitmap(blob, { ...size, resizeQuality: "high" }).catch(() => createImageBitmap(blob));
      // Envoi à la carte graphique entre deux tours, sauf si un tour attend cette image.
      while (!this.dead && !this.queue.length && (this.drag || this.flying.some((s) => s.move))) {
        await new Promise((r) => setTimeout(r, 60));
      }
      if (!this.dead && generation === this.generation && this.renderer) {
        if (previous) this.renderer.deleteTexture(previous);
        this.textures.set(i, { texture: this.renderer.createTexture(bitmap), url });
        this.schedule();
      }
      bitmap.close();
    } catch {
      // Image illisible : nouvel essai possible un peu plus tard.
      setTimeout(() => {
        const entry = this.textures.get(i);
        if (entry?.url === url && !entry.texture) this.textures.delete(i);
      }, 1000);
    }
  }

  /** Prépare les feuilles voisines, les plus probables d'abord, et libère les autres. */
  private async fillTextures() {
    if (!this.renderer) return;
    const p = this.pos;
    const near = [
      [p, p + 1],
      [p - 1, p],
      [p + 1, p + 2],
      [p - 2, p - 1],
    ].flatMap(([a, b]) => (a >= 0 && b <= this.last ? this.sheetPages(a, b) : []));
    const keep = new Set(near);
    for (const [i, { texture }] of this.textures) {
      if (keep.has(i)) continue;
      this.renderer.deleteTexture(texture);
      this.textures.delete(i);
    }
    // Recto et verso en parallèle, feuille après feuille.
    for (let i = 0; i < near.length; i += 2) await Promise.all(near.slice(i, i + 2).map((n) => this.loadTexture(n)));
  }

  private loseRenderer() {
    if (this.dead) return;
    this.renderer?.canvas.remove();
    this.renderer = null;
    this.textures.clear();
    this.drag = null;
    this.peek = null;
    this.flying = [];
    this.schedule();
  }

  /* ---------- Taille ---------- */

  private get dpr() {
    return Math.min(2, window.devicePixelRatio || 1);
  }

  private fit() {
    const { pageW, pageH } = this.o;
    this.renderer?.resize({ pageW, pageH, dpr: this.dpr }, this.double ? pageW : 0);
  }

  resize(pageW: number, pageH: number) {
    Object.assign(this.o, { pageW, pageH });
    this.fit();
    this.refreshImages();
    this.schedule();
  }

  /** Les images voulues ont changé (taille, haute définition) : on les recharge. */
  refreshImages() {
    this.generation++;
    for (const [i, { texture }] of this.textures) {
      if (texture) this.textures.set(i, { texture, url: "" });
      else this.textures.delete(i);
    }
    void this.fillTextures();
  }

  /* ---------- Affichage ---------- */

  private schedule() {
    if (!this.frame && !this.dead) this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (time: number) => {
    this.frame = 0;
    // Après une image en retard, le mouvement ralentit au lieu de sauter.
    const dt = this.lastTime ? Math.min(time - this.lastTime, 50) : 0;
    if (this.queue.length) this.pump();
    for (const s of this.flying) this.advance(s, dt);
    while (this.flying[0] && !this.flying[0].move && this.flying[0].held === null && this.flying[0].t === 1) this.flying.shift();
    while (this.flying.length) {
      const s = this.flying.at(-1)!;
      if (s.move || s.held !== null || s.t !== 0) break;
      this.flying.pop();
    }

    this.place();
    this.drawSheets();

    const wasFlying = this.lastTime > 0;
    const active = this.queue.length > 0 || this.flying.some((s) => s.move || (s.held !== null && Math.abs(s.held - s.t) > 0.0004));
    this.lastTime = active ? time : 0;
    if (active) this.schedule();
    if (this.moving && !this.queue.length && !this.drag && this.flying.every((s) => s === this.peek)) {
      this.moving = false;
      this.o.onSettle(this.indexOf(this.pos));
      void this.fillTextures();
    }
    // La souris attendait sur un bord : la page suivante se soulève à son tour.
    if (wasFlying && !active && !this.flying.length && !this.press) this.hover();
  };

  private advance(s: Sheet, dt: number) {
    const before = s.t;
    if (s.move) {
      const m = s.move;
      m.elapsed += dt;
      const u = Math.min(1, m.elapsed / m.ms);
      const d = s.goal - m.from;
      // Accélération et arrêt sans à-coup, à partir de la vitesse de départ.
      const p = m.from + m.kick * u + (10 * d - 6 * m.kick) * u ** 3 + (8 * m.kick - 15 * d) * u ** 4 + (6 * d - 3 * m.kick) * u ** 5;
      s.t = u >= 1 ? s.goal : clamp(p, 0, 1);
      if (u >= 1) s.move = null;
      const way = s.goal ? 1 : -1;
      s.lean += (way - s.lean) * (1 - Math.exp(-dt / 130));
    } else if (s.held !== null) {
      s.t += (s.held - s.t) * (1 - Math.exp(-dt / FOLLOW_MS));
      if (Math.abs(s.held - s.t) <= 0.0004) s.t = s.held;
    }
    if (dt) s.v = (s.t - before) / dt;
  }

  private drawSheets() {
    const r = this.renderer;
    if (!r) return;
    if (!this.warmed && this.ready(this.pos, this.pos + 1)) {
      // Premier dessin à blanc, effacé aussitôt : la carte graphique est prête avant le premier tour.
      this.warmed = true;
      r.draw([this.toDraw({ ...this.blankSheet(), a: this.pos, b: this.pos + 1 }, 0)], { left: true, right: true });
    }
    r.draw(
      this.flying.map((s, i) => this.toDraw(s, i)),
      { left: this.leftPage(this.flying[0]?.a ?? 0) >= 0, right: this.rightPage(this.flying.at(-1)?.b ?? 0) >= 0 },
    );
  }

  private blankSheet(): Sheet {
    return { a: 0, b: 1, t: 0.5, v: 0, goal: 1, move: null, held: null, lean: 1, corner: 1 };
  }

  private toDraw(s: Sheet, i: number): SheetDraw {
    const [front, back] = this.sheetPages(s.a, s.b);
    const cover = this.double && (s.a === 0 || (s.b === this.last && this.rightPage(s.b) < 0));
    return {
      t: s.t,
      bend: (cover ? COVER_BEND : BEND) * s.lean,
      tilt: (cover ? 0 : TILT) * s.lean * s.corner,
      front: this.textures.get(front)?.texture ?? null,
      back: this.textures.get(back)?.texture ?? null,
      paperBack: !this.double,
      // À droite la première feuille est au-dessus, à gauche la dernière.
      lift: 0.4 * ((1 - s.t) * (this.flying.length - i) + s.t * (i + 1)),
      // Page seule : la feuille tournée sort du livre par la gauche.
      opacity: this.double ? 1 : 1 - clamp((s.t - 0.72) / 0.26, 0, 1),
    };
  }

  /** Place les pages posées ; garde les voisines peintes et invisibles, prêtes à servir. */
  private place() {
    const { pages, pageW, pageH } = this.o;
    const from = this.flying[0]?.a ?? this.pos;
    const to = this.flying.at(-1)?.b ?? this.pos;
    const left = this.leftPage(from);
    const right = this.rightPage(to);
    const near = new Set<number>();
    for (let p = Math.min(from, this.pos) - 1; p <= Math.max(to, this.pos) + 1; p++) {
      if (p < 0 || p > this.last || Math.abs(p - this.pos) > 2) continue;
      near.add(this.leftPage(p)).add(this.rightPage(p));
    }
    pages.forEach((el, i) => {
      const shown = i === left || i === right;
      if (!shown && !near.has(i)) {
        this.style(el, "display:none");
        return;
      }
      const onLeft = this.double && i % 2 === 1;
      el.classList.toggle("fb-page--left", onLeft);
      el.classList.toggle("fb-page--right", !onLeft);
      const x = this.double && !onLeft ? pageW : 0;
      this.style(
        el,
        `width:${pageW}px;height:${pageH}px;transform:translate3d(${x}px,0,0);` + (shown ? "z-index:1" : "opacity:0;pointer-events:none"),
      );
    });
  }

  private style(el: HTMLElement, css: string) {
    if (this.styles.get(el) === css) return;
    this.styles.set(el, css);
    el.style.cssText = css;
  }

  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.frame);
    this.cleanup.forEach((fn) => fn());
    this.renderer?.destroy();
    this.renderer = null;
  }
}
