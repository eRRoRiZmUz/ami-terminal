import { invoke } from "@tauri-apps/api/core";

// Loudness (RMS) that counts as speech. shortcut: a fixed floor plus a multiple of the room's
// noise, switch to a real voice detector if quiet microphones are missed.
const SPEECH_MIN = 0.012;
const SPEECH_OVER_NOISE = 3;
const END_SILENCE_MS = 1100;
const MAX_CLIP_MS = 20_000;
const TICK_MS = 40;
/** Playback speed of the voice: slower is also deeper. */
export const DEEPER = 0.92;

const format = (clip: Blob) => (clip.type.includes("webm") ? "webm" : "mp4");

/** The microphone, and Ultron's voice: a calm voice made a little deeper. */
export class Voice {
  /** Loudness 0..1 of what is being heard or said right now. */
  level = 0;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private meter: AnalyserNode | null = null;
  private finish: (() => void) | null = null;
  private playing: AudioBufferSourceNode | null = null;
  private turn = 0; // changes when speech is hushed
  private samples = new Float32Array(1024);

  private async context() {
    this.ctx ??= new AudioContext();
    if (this.ctx.state !== "running") await this.ctx.resume();
    return this.ctx;
  }

  private rms(node: AnalyserNode) {
    node.getFloatTimeDomainData(this.samples);
    return Math.sqrt(this.samples.reduce((sum, v) => sum + v * v, 0) / this.samples.length);
  }

  private async openMic() {
    if (this.stream) return;
    const ctx = await this.context();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = this.samples.length;
    ctx.createMediaStreamSource(this.stream).connect(this.meter);
  }

  /** Turn the microphone off, which also puts out the system's microphone light. */
  closeMic() {
    this.finish?.();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = this.meter = null;
    this.level = 0;
  }

  /** Record one sentence: until a pause, or null when nobody speaks for `wait` ms. */
  async listen(wait: number): Promise<Blob | null> {
    await this.openMic();
    const meter = this.meter;
    if (!meter || !this.stream) return null;
    const recorder = new MediaRecorder(this.stream);
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => parts.push(e.data);
    const stopped = new Promise((done) => (recorder.onstop = done));
    recorder.start();
    const began = performance.now();
    let noise = 1;
    let heardAt = 0;
    await new Promise<void>((done) => {
      const timer = setInterval(() => {
        const now = performance.now();
        const loud = this.rms(meter);
        noise = Math.min(loud, noise * 1.01 + 0.00001); // follows the quietest moments, slowly up
        this.level = Math.min(1, loud * 8);
        if (loud > Math.max(SPEECH_MIN, noise * SPEECH_OVER_NOISE)) heardAt = now;
        const over = heardAt ? now - heardAt > END_SILENCE_MS || now - began > MAX_CLIP_MS : now - began > wait;
        if (over) this.finish?.();
      }, TICK_MS);
      this.finish = () => {
        clearInterval(timer);
        this.finish = null;
        done();
      };
    });
    this.level = 0;
    if (recorder.state !== "inactive") recorder.stop();
    await stopped;
    // Closing the microphone drops the recording.
    return heardAt && this.stream ? new Blob(parts, { type: recorder.mimeType }) : null;
  }

  /** What was said. Runs on this computer. */
  async transcribe(clip: Blob): Promise<string> {
    return invoke<string>("ultron_transcribe", new Uint8Array(await clip.arrayBuffer()), { headers: { format: format(clip) } });
  }

  /** Remember who said these clips, so that other voices are ignored. */
  async learn(clips: Blob[]) {
    const headers = { format: format(clips[0]), sizes: clips.map((c) => c.size).join() };
    await invoke("ultron_learn_voice", new Uint8Array(await new Blob(clips).arrayBuffer()), { headers });
  }

  /** Say `text`; resolves when it ends or `hush` is called. */
  async speak(text: string) {
    this.hush();
    const turn = this.turn;
    const ctx = await this.context();
    const sound = await ctx.decodeAudioData(await invoke<ArrayBuffer>("speak", { text }));
    if (turn !== this.turn) return;
    const source = ctx.createBufferSource();
    source.buffer = sound;
    source.playbackRate.value = DEEPER;
    const meter = ctx.createAnalyser();
    meter.fftSize = this.samples.length;
    deepen(ctx, source, meter);
    meter.connect(ctx.destination);
    this.playing = source;
    const timer = setInterval(() => (this.level = Math.min(1, this.rms(meter) * 5)), TICK_MS);
    await new Promise<void>((done) => {
      source.onended = () => done();
      source.start();
    });
    clearInterval(timer);
    meter.disconnect();
    this.level = 0;
    if (this.playing === source) this.playing = null;
  }

  hush() {
    this.turn++;
    this.playing?.stop();
    this.playing = null;
  }
}

/** A touch of depth: more bass, and a faint second voice just behind the first. */
export function deepen(ctx: BaseAudioContext, source: AudioNode, out: AudioNode) {
  const master = ctx.createDynamicsCompressor();
  const gain = (value: number, to: AudioNode) => {
    const g = ctx.createGain();
    g.gain.value = value;
    g.connect(to);
    return g;
  };
  master.connect(gain(0.8, out));
  source.connect(gain(0.85, master));
  const late = ctx.createDelay(0.1);
  late.delayTime.value = 0.018;
  source.connect(late);
  late.connect(gain(0.12, master));
  const low = ctx.createBiquadFilter();
  low.type = "lowpass";
  low.frequency.value = 240;
  source.connect(low);
  low.connect(gain(0.35, master));
}
