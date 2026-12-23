import { NeuralOrb } from "./neuralOrb";
import { OrbParams, resolveOrbState, type HudPhase, type OrbState } from "./orbStates";

/** What the orb shows; read on every frame. */
export interface OrbSource {
  phase(): HudPhase;
  /** Loudness 0..1 of the user's voice, or of Ultron's own. */
  level(): number;
}

const SIZE = 190;
const GRAINS = 36_000; // enough to look solid at this size
const IDLE_FRAME_MS = 1000 / 24;

/** Draws the orb while it can be seen. It rests, with no cost, when nothing would change or nobody looks. */
export class OrbView {
  wakeAt = -Infinity;
  doneAt = -Infinity;
  errorAt = -Infinity;
  private orb: NeuralOrb | null = null;
  private params = new OrbParams();
  private state: OrbState = "idle";
  private since = performance.now();
  private last = performance.now();
  private drawn = false;
  private waiting = 0; // number of the next frame, 0 while it rests

  constructor(private canvas: HTMLCanvasElement, private source: OrbSource, size = SIZE, grains = GRAINS) {
    const px = Math.round(size * Math.min(devicePixelRatio || 1, 2));
    canvas.width = canvas.height = px;
    this.orb = NeuralOrb.create(canvas, grains);
    canvas.classList.toggle("plain", !this.orb); // CSS draws a simple ball instead
    for (const event of ["focus", "blur"]) window.addEventListener(event, () => this.wake());
    this.wake();
  }

  /** Something may look different now: the state, the focus, the effects, or the panel was opened. */
  wake() {
    if (this.orb) this.waiting ||= requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    this.waiting = 0;
    if (!this.canvas.offsetParent || !this.orb) return;
    const phase = this.source.phase();
    const state = resolveOrbState({ phase, effort: "normal", tools: 0, wakeAt: this.wakeAt, doneAt: this.doneAt, errorAt: this.errorAt, now });
    if (state !== this.state) {
      this.state = state;
      this.since = now;
    }
    if (state === "idle" && now - this.since > 1500) {
      const still = !document.hasFocus() || !document.body.classList.contains("fx") || matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (still && this.drawn) return;
      if (now - this.last < IDLE_FRAME_MS) return this.wake();
    }
    this.wake();
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    this.drawn = true;
    const level = this.source.level();
    this.orb.render({
      t: now / 1000,
      dt,
      params: this.params.step(state, dt),
      stateAge: (now - this.since) / 1000,
      amp: phase === "speaking" ? level : 0,
      listen: phase === "listening" ? level : 0,
      sinceWake: (now - this.wakeAt) / 1000,
      sinceDone: (now - this.doneAt) / 1000,
      accent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#3ef0ff",
    });
  };
}
