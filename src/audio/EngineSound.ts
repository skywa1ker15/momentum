import type { Vehicle, VehicleKind } from "../vehicles/types";
import type { SoundEngine } from "./SoundEngine";

/** Firing frequency (Hz) at idle and flat out, and loudness. */
const ENGINES: Record<VehicleKind, { idle: number; full: number; gain: number }> = {
  buggy: { idle: 38, full: 215, gain: 0.16 },
  truck: { idle: 24, full: 96, gain: 0.24 },
};
/** Seconds the controls take to follow, which hides the steps between frames. */
const GLIDE = 0.05;

interface Voice {
  context: AudioContext;
  tones: OscillatorNode[];
  filter: BiquadFilterNode;
  engine: GainNode;
  skid: GainNode;
  sources: AudioScheduledSourceNode[];
  output: GainNode;
}

/**
 * The driven vehicle's engine and tyres, synthesised: two saw waves an octave apart and a
 * square wave below, through a filter that opens with the load, plus filtered noise for a
 * slide. Audio is feedback only and has no effect on the simulation.
 */
export class EngineSound {
  private voice: Voice | null = null;

  constructor(private readonly sound: SoundEngine) {}

  /** Call every frame. Null (nobody driving, or paused) fades the sound out. */
  update(v: (Vehicle & { readonly load?: number }) | null): void {
    if (!v) {
      this.stop();
      return;
    }
    const voice = (this.voice ??= this.start());
    if (!voice) return;
    const { idle, full, gain } = ENGINES[v.kind];
    const now = voice.context.currentTime;
    const load = v.load ?? 0;
    const pitch = idle + (full - idle) * v.rpm;
    const multiples = [1, 2.01, 0.5]; // slightly out of tune, so that the tones beat like cylinders
    voice.tones.forEach((o, i) => {
      o.frequency.setTargetAtTime(pitch * multiples[i], now, GLIDE);
    });
    voice.filter.frequency.setTargetAtTime(180 + pitch * (2.5 + 5 * load), now, GLIDE);
    voice.engine.gain.setTargetAtTime(gain * (0.35 + 0.25 * v.rpm + 0.4 * load), now, GLIDE);
    voice.skid.gain.setTargetAtTime(v.wheelsOnGround > 0 ? 0.22 * Math.max(0, v.slip - 0.1) : 0, now, GLIDE);
  }

  private start(): Voice | null {
    const out = this.sound.voice();
    if (!out) return null;
    const { context } = out;
    const gain = (value: number): GainNode => {
      const g = context.createGain();
      g.gain.value = value;
      return g;
    };
    const output = gain(0);
    output.gain.setTargetAtTime(1, context.currentTime, 0.12);
    output.connect(out.output);

    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = 2;
    const engine = gain(0);
    filter.connect(engine).connect(output);
    const tones = (["sawtooth", "sawtooth", "square"] as const).map((type, i) => {
      const o = context.createOscillator();
      o.type = type;
      o.connect(gain([0.5, 0.22, 0.4][i])).connect(filter);
      return o;
    });

    const noise = context.createBufferSource();
    noise.buffer = out.noise;
    noise.loop = true;
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = 950;
    band.Q.value = 1.2;
    const skid = gain(0);
    noise.connect(band).connect(skid).connect(output);

    const sources = [...tones, noise];
    for (const s of sources) s.start();
    return { context, tones, filter, engine, skid, sources, output };
  }

  private stop(): void {
    const v = this.voice;
    if (!v) return;
    this.voice = null;
    v.output.gain.setTargetAtTime(0, v.context.currentTime, 0.06);
    // Stopped sources release the rest of the chain, once the last one has ended.
    for (const s of v.sources) s.stop(v.context.currentTime + 0.4);
    v.sources[0].onended = () => v.output.disconnect();
  }
}
