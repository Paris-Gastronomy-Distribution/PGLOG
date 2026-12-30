import { spreadStart, type BookMode } from "./layout";
import { SheetRenderer, type SheetDraw } from "./sheetRenderer";

/**
 * Livre feuilletable.
 *
 * Les pages posées sont de simples éléments HTML ; seules les feuilles en train de
 * tourner sont dessinées par la carte graphique (voir sheetRenderer.ts). Une « position » compte les
 * feuilles déjà tournées : en double page, la position k montre les pages 2k-1 et 2k.
 *
 * Plusieurs feuilles peuvent tourner en même temps, et chacune peut être rattrapée
 * ou renvoyée en cours de route : le mouvement repart de sa vitesse du moment.
 */

/** Durée d'un tour de page complet, en ms : proche de --v-flip dans viewer.css. */
const TURN_MS = 1250;
/** Inclinaison du pli quand on soulève le coin, en radians ; il se redresse en avançant. */
const CORNER_ANGLE = 0.62;
/** Coin soulevé au survol. */
const PEEK = 0.075;
/** Temps que met la feuille à rejoindre la souris ou le doigt. */
const FOLLOW_MS = 45;
/** Attente maximale des images d'une feuille avant de changer de page sans animation. */
const WAIT_MS = 1500;
/** Relances de la 3D après une coupure par l'appareil. */
const MAX_RESTARTS = 5;
/** Au-delà, l'appareil peine (moins de 30 images par seconde). */
const SLOW_FRAME_MS = 36;
/** Au-delà, mieux vaut changer de page sans animation. */
const UNUSABLE_FRAME_MS = 140;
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
  /** Feuille prise à gauche : le pli part du bord gauche. */
  mirror: boolean;
  top: boolean;
  /** Inclinaison du pli, et celle demandée par la souris ou le doigt. */
  angle: number;
  heldAngle: number | null;
}

interface Options {
  container: HTMLElement;
  pages: HTMLElement[];
  mode: BookMode;
  pageW: number;
  pageH: number;
  start: number;
  mouse: boolean;
  /** Adresse de l'image à utiliser pour une page pendant l'animation. */
  imageUrl: (index: number) => string;
  /** Le livre part vers cette page (première de la double page). */
  onTarget: (index: number) => void;
  /** Plus rien ne bouge. */
  onSettle: (index: number) => void;
}

/** Inclinaison naturelle du pli selon son avancement. */
const naturalAngle = (fold: number) => CORNER_ANGLE * (1 - fold) ** 1.6;
const foldOf = (s: Sheet) => (s.mirror ? 1 - s.t : s.t);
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
  private restarts = 0;
  /** Durée moyenne d'une image pendant les tours. */
  private pace = { frames: 0, ms: 0 };
  private late = false;
  private maxDpr = 2;
  private styles = new WeakMap<HTMLElement, string>();
  private drag: { sheet: Sheet; forward: boolean; x0: number; y0: number; trail: { t: number; at: number }[] } | null = null;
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

    options.container.append(...options.pages);
    // Le tour de page est joué même si le système demande moins d'animations : beaucoup de PC
    // Windows ont ce réglage, et la page ne bouge que lorsque le lecteur la tourne.
    this.startRenderer();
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
  /** Page affichée une fois les tours en cours terminés. */
  get targetIndex() {
    return this.indexOf(this.wanted);
  }
  /** Position demandée, tours en attente compris. */
  private get wanted() {
    return this.queue.at(-1)?.to ?? this.pos;
  }

  /* ---------- Commandes ---------- */

  /** Page visée par la rubrique de sommaire sous ce point de l'écran, ou null. */
  linkAt(clientX: number, clientY: number): number | null {
    // Pendant un tour, la feuille en mouvement passe devant le sommaire.
    if (this.flying.some((s) => s !== this.peek)) return null;
    const link = document.elementsFromPoint(clientX, clientY).find((el) => el.classList.contains("fb-link"));
    return link instanceof HTMLElement && this.o.container.contains(link) ? Number(link.dataset.target) : null;
  }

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
      mirror: !forward,
      top: corner === "top",
      angle: CORNER_ANGLE,
      heldAngle: null,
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
    const kick = (speed < -0.05 ? Math.max(speed, -0.8) : clamp(speed, 0.45 * distance, 2.2 * distance)) * way;
    s.goal = goal;
    s.held = null;
    s.heldAngle = null;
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
    // Le pointeur emmène le coin, à partir de là où celui-ci se trouve déjà.
    const shift = 2 * foldOf(sheet) * (sheet.mirror ? 1 : -1);
    this.drag = { sheet, forward, x0: p.x - shift, y0: p.y, trail: [] };
    this.moving = true;
    this.schedule();
    return true;
  }

  moveDrag(clientX: number, clientY: number) {
    const d = this.drag;
    if (!d) return;
    const s = d.sheet;
    const { x, y } = this.local(clientX, clientY);
    // En page seule, il n'y a pas la place de tirer sur deux largeurs : le coin va plus vite que le doigt.
    const gain = this.double ? 1 : 1.7;
    const dx = Math.max(0, (s.mirror ? x - d.x0 : d.x0 - x) * gain);
    const height = this.o.pageH / this.o.pageW;
    const dy = (s.top ? y - d.y0 : d.y0 - y) * height;
    // Le pli est à mi-chemin entre le coin et l'endroit où on l'emmène.
    const angle = clamp(Math.atan2(dy + dx * 0.12, Math.max(dx, 0.05)), -0.35, 0.85);
    const reach = Math.hypot(dx, dy) / 2 + Math.max(0, -height * Math.sin(angle));
    const fold = dx ? clamp(reach / Math.cos(angle), 0, 1) : 0;
    s.held = s.mirror ? 1 - fold : fold;
    s.heldAngle = angle;
    d.trail.push({ t: s.held, at: performance.now() });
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
      if (this.drag) this.moveDrag(e.clientX, e.clientY);
      else if (this.press) {
        const dx = e.clientX - this.press.x;
        if (Math.abs(dx) > 5 && this.startDrag(dx < 0, this.press.x, this.press.y)) this.moveDrag(e.clientX, e.clientY);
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
        const link = this.linkAt(e.clientX, e.clientY);
        if (link !== null) this.goTo(link);
        else if (p.x > (this.double ? 0 : 0.4)) this.next(corner);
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

  /** Le décodage et l'envoi à la carte graphique bloquent certains navigateurs : jamais pendant un tour, sauf si un tour les attend. */
  private async betweenTurns() {
    while (!this.dead && !this.queue.length && (this.drag || this.flying.some((s) => s.move))) {
      await new Promise((r) => setTimeout(r, 60));
    }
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
      await this.betweenTurns();
      if (this.dead || generation !== this.generation) return;
      // Image mise à la taille exacte de la page.
      const size = {
        resizeWidth: Math.round(this.o.pageW * this.dpr),
        resizeHeight: Math.round(this.o.pageH * this.dpr),
      };
      const bitmap = await createImageBitmap(blob, { ...size, resizeQuality: "high" }).catch(() => createImageBitmap(blob));
      await this.betweenTurns();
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

  private startRenderer() {
    try {
      this.renderer = new SheetRenderer(!this.double, () => this.loseRenderer());
      this.o.container.append(this.renderer.canvas);
    } catch (err) {
      // Appareil sans 3D : les pages changent sans animation.
      console.warn("Animation 3D indisponible", err);
    }
  }

  /** L'appareil a coupé la 3D (mémoire, longue mise en veille) : le livre reste lisible, puis elle est relancée. */
  private loseRenderer() {
    if (this.dead) return;
    this.renderer?.canvas.remove();
    this.renderer = null;
    this.generation++;
    this.textures.clear();
    this.drag = null;
    this.peek = null;
    this.flying = [];
    this.schedule();
    if (this.restarts++ < MAX_RESTARTS) setTimeout(() => this.restartRenderer(), 1000);
  }

  private restartRenderer() {
    if (this.dead || this.renderer) return;
    if (document.hidden) {
      document.addEventListener("visibilitychange", () => this.restartRenderer(), { once: true });
      return;
    }
    this.startRenderer();
    this.warmed = false;
    this.fit();
    void this.fillTextures();
    this.schedule();
  }

  /* ---------- Taille ---------- */

  private get dpr() {
    return Math.min(this.maxDpr, window.devicePixelRatio || 1);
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
    // Une image en retard isolée ralentit le mouvement au lieu de le faire sauter ;
    // sur un appareil lent, il garde sa durée normale.
    const elapsed = this.lastTime ? time - this.lastTime : 0;
    const dt = Math.min(elapsed, this.late ? 250 : 50);
    this.late = elapsed > 50;
    if (elapsed && elapsed < 1000 && this.renderer) {
      this.pace.frames++;
      this.pace.ms += (elapsed - this.pace.ms) / Math.min(this.pace.frames, 12);
    }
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
    const active = this.queue.length > 0 || this.flying.some((s) => s.move || ((s.held !== null && Math.abs(s.held - s.t) > 0.0004) || (s.heldAngle !== null && Math.abs(s.heldAngle - s.angle) > 0.002)));
    this.lastTime = active ? time : 0;
    if (active) this.schedule();
    if (this.moving && !this.queue.length && !this.drag && this.flying.every((s) => s === this.peek)) {
      this.moving = false;
      this.adaptQuality();
      this.o.onSettle(this.indexOf(this.pos));
      void this.fillTextures();
    }
    // La souris attendait sur un bord : la page suivante se soulève à son tour.
    if (wasFlying && !active && !this.flying.length && !this.press) this.hover();
  };

  /** Entre deux tours : dessin moins fin si l'appareil peine, puis plus d'animation s'il ne suit vraiment pas. */
  private adaptQuality() {
    const { frames, ms } = this.pace;
    if (!this.renderer || frames < 6 || ms < SLOW_FRAME_MS) return;
    this.pace = { frames: 0, ms: 0 };
    if (this.dpr > 1) {
      this.maxDpr = Math.max(1, this.dpr - 0.5);
      this.fit();
      this.warmed = false;
    } else if (ms > UNUSABLE_FRAME_MS) {
      this.restarts = MAX_RESTARTS;
      this.renderer.destroy();
      this.loseRenderer();
    }
  }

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
    } else if (s.held !== null) {
      s.t += (s.held - s.t) * (1 - Math.exp(-dt / FOLLOW_MS));
      if (Math.abs(s.held - s.t) <= 0.0004) s.t = s.held;
    }
    if (dt) s.v = (s.t - before) / dt;
    const fold = foldOf(s);
    s.angle += ((s.heldAngle ?? naturalAngle(fold)) - s.angle) * (1 - Math.exp(-dt / (s.heldAngle === null ? 140 : FOLLOW_MS)));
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
    return { a: 0, b: 1, t: 0.5, v: 0, goal: 1, move: null, held: null, mirror: false, top: false, angle: 0.2, heldAngle: null };
  }

  private toDraw(s: Sheet, i: number): SheetDraw {
    const [front, back] = this.sheetPages(s.a, s.b);
    const fold = foldOf(s);
    return {
      fold,
      // Le pli finit toujours parallèle à la reliure.
      angle: clamp(s.angle, -3 * (1 - fold), 3 * (1 - fold)),
      mirror: s.mirror,
      top: s.top,
      front: this.textures.get(front)?.texture ?? null,
      back: this.textures.get(back)?.texture ?? null,
      paperBack: !this.double,
      // À droite la première feuille est au-dessus, à gauche la dernière.
      lift: 0.4 * ((1 - s.t) * (this.flying.length - i) + s.t * (i + 1)),
      // Page seule : la feuille tournée sort du livre par la gauche.
      opacity: this.double ? 1 : 1 - clamp((s.t - 0.82) / 0.18, 0, 1),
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
      // Les rubriques d'un sommaire caché ne doivent pas recevoir le clavier.
      el.inert = !shown;
      el.classList.toggle("fb-page--open", shown && !this.flying.some((s) => s !== this.peek));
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
