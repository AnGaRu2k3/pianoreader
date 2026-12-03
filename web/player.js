// Plays notes with sampled piano (Salamander Grand, CC-BY, by Alexander Holm).
// One sample every three semitones (A0..C8), so no note is pitched more than 1.5
// semitones away from a real recording. Loudness also darkens or brightens the tone,
// like a real hammer. Everything goes through a light reverb and a compressor so
// thick chords do not distort.
const SAMPLES = "https://tonejs.github.io/audio/salamander/";
const NAMES = { A0: 21, C8: 108 };
for (let octave = 1; octave <= 7; octave++) {
  for (const [name, step] of [["C", 0], ["Ds", 3], ["Fs", 6], ["A", 9]]) NAMES[name + octave] = 12 * (octave + 1) + step;
}
const LOOKAHEAD = 0.5; // seconds scheduled in advance (grace notes start before their beat)
const REVERB = 0.2;

export class Player {
  constructor(onChange) {
    this.onChange = onChange;
    this.score = null;
    this.bpm = 100;
    this.position = 0; // quarter notes
    this.playing = false;
    this.live = new Set();
    const saved = JSON.parse(localStorage.getItem("sheet2piano.sound") ?? "{}");
    this.volume = saved.volume ?? 0.8;
    this.reverb = saved.reverb ?? true;
  }

  load(score) {
    this.stop();
    this.score = score;
    this.onChange();
  }

  setup() {
    if (this.ctx) return;
    const ctx = (this.ctx = new AudioContext({ latencyHint: "playback" }));
    this.bus = ctx.createGain();
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 12;
    compressor.ratio.value = 3.5;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.25;
    this.send = ctx.createGain();
    const room = ctx.createConvolver();
    room.buffer = impulse(ctx, 2.4);
    this.out = ctx.createGain();
    this.bus.connect(compressor);
    this.bus.connect(this.send).connect(room).connect(compressor);
    compressor.connect(this.out).connect(ctx.destination);
    this.applySettings();
  }

  async loadSamples() {
    this.setup();
    this.samples ??= Promise.all(Object.entries(NAMES).map(async ([name, pitch]) => {
      const r = await fetch(`${SAMPLES}${name}.mp3`);
      if (!r.ok) throw new Error(`Could not load piano sample ${name}`);
      return { pitch, buffer: await this.ctx.decodeAudioData(await r.arrayBuffer()) };
    })).catch((e) => { this.samples = null; throw e; });
    this.bank = await this.samples;
  }

  setVolume(volume) {
    this.volume = volume;
    this.applySettings();
  }

  setReverb(on) {
    this.reverb = on;
    this.applySettings();
  }

  applySettings() {
    localStorage.setItem("sheet2piano.sound", JSON.stringify({ volume: this.volume, reverb: this.reverb }));
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.out.gain.setTargetAtTime(this.volume ** 2 * 1.6, now, 0.03);
    this.send.gain.setTargetAtTime(this.reverb ? REVERB : 0, now, 0.05);
  }

  async play() {
    if (!this.score || this.playing) return;
    this.playing = true;
    const run = (this.run = (this.run ?? 0) + 1);
    this.onChange();
    try {
      await this.loadSamples();
      await this.ctx.resume();
    } catch (e) {
      this.playing = false;
      this.onChange();
      throw e;
    }
    if (!this.playing || run !== this.run) return; // paused or restarted while loading
    if (this.position >= this.score.length) this.position = 0;
    this.startTime = this.ctx.currentTime + 0.15;
    this.startPosition = this.position;
    this.next = this.score.notes.findIndex((n) => n.start >= this.position);
    if (this.next < 0) this.next = this.score.notes.length;
    this.timer = setInterval(() => this.tick(), 50);
    this.tick();
  }

  now() {
    const t = Math.max(0, this.ctx.currentTime - this.startTime);
    return this.startPosition + (t * this.bpm) / 60;
  }

  current() {
    return this.timer ? Math.min(this.now(), this.score.length) : this.position;
  }

  tick() {
    const { notes, length } = this.score;
    this.position = Math.min(this.now(), length);
    const spb = 60 / this.bpm, horizon = this.position + LOOKAHEAD / spb;
    while (this.next < notes.length && notes[this.next].start < horizon) {
      const n = notes[this.next++];
      const at = this.startTime + (n.start - this.startPosition) * spb + (n.shift ?? 0);
      const seconds = n.secs ?? (n.hold ?? n.end - n.start) * spb + (n.tail ?? 0);
      this.strike(n.pitch, n.vel ?? 0.6, Math.max(this.ctx.currentTime, at), Math.max(0.05, seconds));
    }
    if (this.position >= length) this.stop();
    else this.onChange();
  }

  strike(pitch, vel, at, seconds) {
    const { ctx } = this;
    const s = this.bank.reduce((a, b) => (Math.abs(b.pitch - pitch) < Math.abs(a.pitch - pitch) ? b : a));
    const source = ctx.createBufferSource(), tone = ctx.createBiquadFilter();
    const gain = ctx.createGain(), pan = ctx.createStereoPanner();
    source.buffer = s.buffer;
    source.playbackRate.value = 2 ** ((pitch - s.pitch) / 12);
    // Soft notes are darker, loud ones open up, as with a real hammer.
    const f0 = 440 * 2 ** ((pitch - 69) / 12);
    tone.type = "lowpass";
    tone.frequency.value = Math.min(20000, 700 + f0 * (3 + 30 * vel ** 1.5));
    tone.Q.value = 0.4;
    pan.pan.value = Math.max(-0.4, Math.min(0.4, ((pitch - 64) / 44) * 0.4)); // as heard from the bench
    // Dampers stop low strings slower; the top strings have no dampers.
    const release = pitch >= 89 ? 0.7 : pitch < 48 ? 0.2 : pitch < 72 ? 0.13 : 0.09;
    const peak = 0.05 + 0.55 * vel ** 1.7;
    gain.gain.setValueAtTime(peak, at);
    gain.gain.setTargetAtTime(0, at + seconds, release);
    source.connect(tone).connect(gain).connect(pan).connect(this.bus);
    source.start(at);
    source.stop(at + seconds + release * 7);
    const voice = { source, gain, at };
    this.live.add(voice);
    source.onended = () => this.live.delete(voice);
  }

  pause() {
    if (!this.playing) return;
    if (this.timer) this.position = Math.min(this.now(), this.score.length);
    this.halt();
  }

  stop() {
    this.halt();
    this.position = 0;
    this.onChange();
  }

  // Fades sounding notes out quickly instead of cutting them, which would click.
  halt() {
    clearInterval(this.timer);
    this.timer = null;
    this.playing = false;
    const now = this.ctx?.currentTime ?? 0;
    for (const { source, gain, at } of this.live) {
      if (at > now) { source.stop(); continue; }
      const g = gain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.setTargetAtTime(0, now, 0.03);
      source.stop(now + 0.25);
    }
    this.live.clear();
    this.onChange();
  }

  seek(position) {
    const resume = this.playing;
    this.halt();
    this.position = position;
    this.onChange();
    return resume ? this.play() : undefined;
  }

  setBpm(bpm) {
    const resume = this.playing;
    this.pause();
    this.bpm = bpm;
    this.onChange();
    return resume ? this.play() : undefined;
  }
}

// A small concert room: stereo noise that dies away and grows darker as it does.
function impulse(ctx, seconds) {
  const rate = ctx.sampleRate, length = Math.round(rate * seconds);
  const buffer = ctx.createBuffer(2, length, rate);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    let low = 0;
    for (let i = 0; i < length; i++) {
      const t = i / rate, darken = Math.min(0.95, 0.2 + t * 0.5);
      low = low * darken + (Math.random() * 2 - 1) * (1 - darken);
      data[i] = low * Math.exp(-t * 3.2) * (t < 0.012 ? t / 0.012 : 1);
    }
  }
  return buffer;
}
