/**
 * Procedural ambient sound — wind + sparse stone chimes, generated live with
 * the WebAudio API. No audio files, no network requests. Default OFF; starts
 * only from the user's toggle click (autoplay-policy friendly).
 *
 * Graph:
 *   brown-noise loop → lowpass (swept by 0.07 Hz LFO) → wind gain (swelled by 0.045 Hz LFO) → master
 *   noise loop → bandpass ~1.1 kHz → air gain → master
 *   sine partials (1×, 2.01×, 2.99×) → envelope → stereo panner → master + lowpass echo (delay 0.31 s, fb 0.3, wet 0.45)
 */
export class AmbientAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private delay: DelayNode | null = null;
  private running = false;
  private chimeTimer = 0;
  private noteTimers = new Set<number>();
  /** Short white-noise loop used for the very soft sand-stroke whisper. */
  private sandBuffer: AudioBuffer | null = null;
  private lastStrokeAt = 0;
  private strokePlays = 0;

  private static readonly TARGET_VOLUME = 0.2;
  private static readonly PENTATONIC = [293.66, 329.63, 369.99, 440.0, 493.88, 587.33]; // D4 E4 F#4 A4 B4 D5

  get enabled(): boolean {
    return this.running;
  }

  get contextState(): string {
    return this.ctx ? this.ctx.state : 'closed';
  }

  /** How many sand-stroke whispers have actually been played (selftest hook). */
  get strokeCount(): number {
    return this.strokePlays;
  }

  private buildGraph(): AudioContext {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error('WebAudio is not supported in this browser');
    const ctx = new Ctor();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    this.master = master;

    // Soft echo space for the chimes (purely synthetic delay + filter).
    const delay = ctx.createDelay(0.8);
    delay.delayTime.value = 0.31;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.3;
    const wetTone = ctx.createBiquadFilter();
    wetTone.type = 'lowpass';
    wetTone.frequency.value = 1700;
    delay.connect(wetTone);
    wetTone.connect(feedback);
    feedback.connect(delay);
    const wet = ctx.createGain();
    wet.gain.value = 0.45;
    delay.connect(wet);
    wet.connect(master);
    this.delay = delay;

    // 3-second brown-ish noise loop (seeded so the texture is stable).
    const length = Math.floor(ctx.sampleRate * 3);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    let seed = 1234567;
    const rnd = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < length; i++) {
      const white = rnd() * 2 - 1;
      last = (last + 0.025 * white) / 1.025;
      data[i] = last * 3.4 + white * 0.035;
    }

    // Wind body: brown noise → swept lowpass → gain.
    const wind = ctx.createBufferSource();
    wind.buffer = buffer;
    wind.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 430;
    windFilter.Q.value = 0.6;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.3;
    wind.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);
    const gustFreq = ctx.createOscillator();
    gustFreq.frequency.value = 0.07;
    const gustFreqDepth = ctx.createGain();
    gustFreqDepth.gain.value = 170;
    gustFreq.connect(gustFreqDepth);
    gustFreqDepth.connect(windFilter.frequency);
    gustFreq.start();
    const gustVol = ctx.createOscillator();
    gustVol.frequency.value = 0.045;
    const gustVolDepth = ctx.createGain();
    gustVolDepth.gain.value = 0.12;
    gustVol.connect(gustVolDepth);
    gustVolDepth.connect(windGain.gain);
    gustVol.start();
    wind.start();

    // Airy upper layer so the wind reads on laptop speakers too.
    const air = ctx.createBufferSource();
    air.buffer = buffer;
    air.loop = true;
    const airFilter = ctx.createBiquadFilter();
    airFilter.type = 'bandpass';
    airFilter.frequency.value = 1100;
    airFilter.Q.value = 0.9;
    const airGain = ctx.createGain();
    airGain.gain.value = 0.055;
    air.connect(airFilter);
    airFilter.connect(airGain);
    airGain.connect(master);
    air.start();

    // 1-second bright-noise loop for the soft sand stroke sound (sifted through a bandpass).
    const sandLen = Math.floor(ctx.sampleRate * 1);
    const sandBuf = ctx.createBuffer(1, sandLen, ctx.sampleRate);
    const sandData = sandBuf.getChannelData(0);
    let sSeed = 7654321;
    const sRnd = (): number => {
      sSeed = (Math.imul(sSeed, 1664525) + 1013904223) >>> 0;
      return sSeed / 4294967296;
    };
    for (let i = 0; i < sandLen; i++) {
      sandData[i] = (sRnd() * 2 - 1) * 0.55 + (sRnd() * 2 - 1) * 0.15;
    }
    this.sandBuffer = sandBuf;

    return ctx;
  }

  /**
   * Very soft procedural sand-stroke whisper (band-passed noise swell, ~0.19 s).
   * Only audible while sound is ON; rate-limited so a continuous stroke reads as a hush.
   * strength 0..1 scales the level (never louder than the wind bed).
   */
  playSandStroke(strength = 1): void {
    const ctx = this.ctx;
    const master = this.master;
    const buf = this.sandBuffer;
    if (!this.running || !ctx || !master || !buf || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    if (now - this.lastStrokeAt < 0.06) return;
    this.lastStrokeAt = now;
    const t = now + 0.008;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1900 + Math.random() * 900;
    band.Q.value = 0.65;
    const shelf = ctx.createBiquadFilter();
    shelf.type = 'highpass';
    shelf.frequency.value = 650;
    const gain = ctx.createGain();
    const amp = 0.03 * Math.max(0.15, Math.min(1, strength));
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(amp, t + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    src.connect(band);
    band.connect(shelf);
    shelf.connect(gain);
    gain.connect(master);
    src.start(t, Math.random() * 0.6, 0.26);
    this.strokePlays++;
    src.onended = () => {
      try {
        src.disconnect();
        band.disconnect();
        shelf.disconnect();
        gain.disconnect();
      } catch {
        /* already disconnected */
      }
    };
  }

  private scheduleNextChime(): void {
    if (!this.running) return;
    const wait = 2800 + Math.random() * 4200;
    this.chimeTimer = window.setTimeout(() => {
      if (!this.running) return;
      this.playChimePhrase();
      this.scheduleNextChime();
    }, wait);
  }

  private playChimePhrase(): void {
    const count = 1 + Math.floor(Math.random() * 3);
    const base = Math.floor(Math.random() * 3) * 2; // start low/mid in the pentatonic set
    for (let i = 0; i < count; i++) {
      const note = AmbientAudio.PENTATONIC[Math.min(AmbientAudio.PENTATONIC.length - 1, base + i)];
      const offset = i * (360 + Math.random() * 420) + Math.random() * 160;
      const id = window.setTimeout(() => {
        this.noteTimers.delete(id);
        if (this.running) this.playNote(note);
      }, offset);
      this.noteTimers.add(id);
    }
  }

  private playNote(freq: number): void {
    const ctx = this.ctx;
    const master = this.master;
    const delay = this.delay;
    if (!ctx || !master || !delay) return;
    const t = ctx.currentTime + 0.02;
    const pan = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (pan) {
      pan.pan.value = Math.random() * 1.2 - 0.6;
      pan.connect(master);
    }
    const partials: [number, number, number][] = [
      [1, 0.042, 3.4],
      [2.01, 0.011, 2.3],
      [2.99, 0.005, 1.5],
    ];
    for (const [mult, amp, decay] of partials) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq * mult;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(amp, t + 0.03);
      env.gain.exponentialRampToValueAtTime(0.0001, t + decay);
      osc.connect(env);
      if (pan) env.connect(pan);
      else env.connect(master);
      env.connect(delay);
      osc.start(t);
      osc.stop(t + decay + 0.15);
    }
  }

  /** Builds/resumes the graph and fades the ambience in. Returns true when actually running. */
  async start(): Promise<boolean> {
    if (this.running) return true;
    try {
      const ctx = this.ctx ?? this.buildGraph();
      if (ctx.state === 'suspended') await ctx.resume();
      if (ctx.state !== 'running') return false;
      const now = ctx.currentTime;
      const master = this.master;
      if (master) {
        master.gain.cancelScheduledValues(now);
        master.gain.setValueAtTime(Math.max(0, master.gain.value), now);
        master.gain.linearRampToValueAtTime(AmbientAudio.TARGET_VOLUME, now + 1.3);
      }
      this.running = true;
      this.scheduleNextChime();
      // A single gentle greeting note a moment after switching on.
      const greet = window.setTimeout(() => {
        this.noteTimers.delete(greet);
        if (this.running) this.playNote(AmbientAudio.PENTATONIC[3]);
      }, 650);
      this.noteTimers.add(greet);
      return true;
    } catch (err) {
      console.warn('[zen] Ambient audio unavailable:', err);
      this.running = false;
      return false;
    }
  }

  /** Fades out, stops chime scheduling, and suspends the context shortly after silence. */
  stop(): void {
    this.running = false;
    window.clearTimeout(this.chimeTimer);
    this.noteTimers.forEach((id) => window.clearTimeout(id));
    this.noteTimers.clear();
    const ctx = this.ctx;
    const master = this.master;
    if (ctx && master) {
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(Math.max(0, master.gain.value), now);
      master.gain.linearRampToValueAtTime(0, now + 0.45);
      window.setTimeout(() => {
        if (!this.running && this.ctx && this.ctx.state === 'running') {
          void this.ctx.suspend().catch(() => undefined);
        }
      }, 650);
    }
  }
}
