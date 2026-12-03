// Plays the score with a choice of sounds:
// - sampled instruments: Salamander Grand (CC-BY, Alexander Holm) and the
//   tonejs-instruments library (CC-BY 3.0, Nicholas Brosowsky); a sound's samples are
//   downloaded the first time it is chosen
// - two synthesised sounds that need no download
// Loudness also darkens or brightens sampled pianos, like a real hammer. Everything
// goes through a light reverb and a compressor so thick chords do not distort.
const SALAMANDER = "https://tonejs.github.io/audio/salamander/";
const LIBRARY = "https://nbrosowsky.github.io/tonejs-instruments/samples/";
const LOOKAHEAD = 0.5; // seconds scheduled in advance (grace notes start before their beat)
const REVERB = 0.2;
const LEVEL = 0.067; // every sound is scaled to this loudness (RMS of its samples' attack), that of Salamander

// "C4 Ds4 Fs4" -> { C4: 60, Ds4: 63, Fs4: 66 }
const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const notes = (list) => Object.fromEntries(list.split(" ").map((n) => {
  const [, letter, sharp, octave] = /^([A-G])(s?)(\d)$/.exec(n);
  return [n, 12 * (Number(octave) + 1) + STEPS[letter] + (sharp ? 1 : 0)];
}));
const everyThird = (from, to) => {
  const names = [];
  for (let octave = from; octave <= to; octave++) for (const n of ["C", "Ds", "Fs", "A"]) names.push(n + octave);
  return names.join(" ");
};
const damper = (pitch) => (pitch >= 89 ? 0.7 : pitch < 48 ? 0.2 : pitch < 72 ? 0.13 : 0.09);

// release(pitch): seconds the sound takes to fade after the key is let go.
// tone: loudness also changes brightness. gain: extra level after normalising.
export const SOUNDS = [
  { id: "grand", label: "Grand piano", base: SALAMANDER, names: notes(`A0 ${everyThird(1, 7)} C8`), tone: true, release: damper },
  { id: "piano2", label: "Piano 2", base: `${LIBRARY}piano/`, names: notes(everyThird(1, 7)), tone: true, release: damper, gain: 1.3 },
  { id: "epiano", label: "Electric piano", synth: electricPiano },
  { id: "musicbox", label: "Music box", synth: musicBox },
  { id: "organ", label: "Organ", base: `${LIBRARY}organ/`, names: notes("C1 Ds1 Fs1 A1 C2 Ds2 Fs2 A2 C3 Ds3 Fs3 A3 C4 Ds4 Fs4 A4 C5 Ds5 Fs5 A5 C6"), release: () => 0.06, gain: 0.95, flat: true },
  { id: "harp", label: "Harp", base: `${LIBRARY}harp/`, names: notes("E1 G1 B1 D2 F2 A2 C3 E3 G3 B3 D4 F4 A4 C5 E5 G5 B5 D6 F6 A6 B6 D7 F7"), tone: true, release: () => 0.5 },
  { id: "guitar", label: "Nylon guitar", base: `${LIBRARY}guitar-nylon/`, names: notes("B1 D2 E2 Gs2 A2 B2 Cs3 D3 E3 Fs3 G3 A3 B3 Cs4 Ds4 E4 Fs4 Gs4 A4 B4 Cs5 D5 E5 Fs5 Gs5 A5 As5"), tone: true, release: () => 0.35, gain: 1.45 },
];

export class Player {
  constructor(onChange) {
    this.onChange = onChange;
    this.score = null;
    this.bpm = 100;
    this.position = 0; // quarter notes
    this.playing = false;
    this.live = new Set();
    this.banks = new Map(); // sound id -> Promise of { samples, norm }
    const saved = JSON.parse(localStorage.getItem("sheet2piano.sound") ?? "{}");
    this.volume = saved.volume ?? 0.8;
    this.reverb = saved.reverb ?? true;
    this.sound = SOUNDS.find((s) => s.id === saved.sound) ?? SOUNDS[0];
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

  // Downloads the chosen sound's samples (once); synthesised sounds need nothing.
  async loadSamples(sound = this.sound) {
    this.setup();
    if (sound.synth) return;
    if (!this.banks.has(sound.id)) {
      const bank = Promise.all(Object.entries(sound.names).map(async ([name, pitch]) => {
        const r = await fetch(`${sound.base}${name}.mp3`);
        if (!r.ok) throw new Error(`Could not load the ${sound.label} sample ${name}`);
        return { pitch, buffer: await this.ctx.decodeAudioData(await r.arrayBuffer()) };
      })).then((samples) => ({ samples, norm: (LEVEL / loudness(samples)) * (sound.gain ?? 1) }));
      this.banks.set(sound.id, bank);
      bank.catch(() => this.banks.delete(sound.id));
    }
    await this.banks.get(sound.id);
  }

  // Changes the sound; playback carries on with the new one once it has loaded.
  async setSound(id) {
    const sound = SOUNDS.find((s) => s.id === id);
    if (!sound || sound === this.sound) return;
    const resume = this.playing;
    this.pause();
    this.sound = sound;
    this.applySettings();
    await this.loadSamples();
    if (resume && this.sound === sound) await this.play();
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
    localStorage.setItem("sheet2piano.sound", JSON.stringify({ volume: this.volume, reverb: this.reverb, sound: this.sound.id }));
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
      this.bank = this.sound.synth ? null : await this.banks.get(this.sound.id);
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
    const gain = ctx.createGain(), pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-0.4, Math.min(0.4, ((pitch - 64) / 44) * 0.4)); // as heard from the bench
    gain.connect(pan).connect(this.bus);
    const voice = this.sound.synth
      ? this.sound.synth(ctx, gain, pitch, vel, at, seconds)
      : this.sampled(gain, pitch, vel, at, seconds);
    voice.gain = gain;
    voice.at = at;
    this.live.add(voice);
    voice.sources[0].onended = () => this.live.delete(voice);
  }

  sampled(gain, pitch, vel, at, seconds) {
    const { ctx, sound, bank } = this;
    const s = bank.samples.reduce((a, b) => (Math.abs(b.pitch - pitch) < Math.abs(a.pitch - pitch) ? b : a));
    const source = ctx.createBufferSource(), tone = ctx.createBiquadFilter();
    source.buffer = s.buffer;
    source.playbackRate.value = 2 ** ((pitch - s.pitch) / 12);
    // Soft notes are darker, loud ones open up, as with a real hammer.
    const f0 = 440 * 2 ** ((pitch - 69) / 12);
    tone.type = "lowpass";
    tone.frequency.value = sound.tone ? Math.min(20000, 700 + f0 * (3 + 30 * vel ** 1.5)) : 20000;
    tone.Q.value = 0.4;
    const release = sound.release(pitch);
    // An organ has no touch: loudness barely changes with velocity.
    const peak = bank.norm * (sound.flat ? 0.2 + 0.15 * vel : 0.05 + 0.55 * vel ** 1.7);
    gain.gain.setValueAtTime(peak, at);
    gain.gain.setTargetAtTime(0, at + seconds, release);
    source.connect(tone).connect(gain);
    source.start(at);
    source.stop(at + seconds + release * 7);
    return { sources: [source] };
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
    for (const { sources, gain, at } of this.live) {
      if (at > now) { for (const s of sources) s.stop(); continue; }
      const g = gain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.setTargetAtTime(0, now, 0.03);
      for (const s of sources) s.stop(now + 0.25);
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

// Average loudness of the first half second of each sample, to even out sounds
// recorded at different levels.
function loudness(samples) {
  let sum = 0;
  for (const { buffer } of samples) {
    const data = buffer.getChannelData(0), n = Math.min(data.length, Math.round(buffer.sampleRate / 2));
    let s = 0;
    for (let i = 0; i < n; i++) s += data[i] * data[i];
    sum += Math.sqrt(s / n);
  }
  return Math.max(1e-4, sum / samples.length);
}

// Electric piano: a sine whose tone is shaped by a second sine (FM), bright at the
// strike and mellowing as it rings, like a tine piano.
function electricPiano(ctx, out, pitch, vel, at, seconds) {
  const f = 440 * 2 ** ((pitch - 69) / 12);
  const carrier = ctx.createOscillator(), modulator = ctx.createOscillator(), depth = ctx.createGain();
  carrier.frequency.value = f;
  modulator.frequency.value = f;
  depth.gain.setValueAtTime(f * (0.6 + 2.4 * vel), at);
  depth.gain.setTargetAtTime(f * 0.15, at, 0.3);
  modulator.connect(depth).connect(carrier.frequency);
  const peak = LEVEL * 1.4 * (0.1 + 0.75 * vel ** 1.5), ring = pitch < 48 ? 2.2 : pitch < 72 ? 1.5 : 0.9;
  out.gain.setValueAtTime(0, at);
  out.gain.linearRampToValueAtTime(peak, at + 0.004);
  out.gain.setTargetAtTime(0, at + 0.004, ring);
  out.gain.setTargetAtTime(0, at + seconds, 0.12);
  carrier.connect(out);
  const end = at + seconds + 1;
  for (const o of [carrier, modulator]) { o.start(at); o.stop(end); }
  return { sources: [carrier, modulator] };
}

// Music box: a plucked metal tine, with a faint high partial that dies first.
// It rings on after the key is let go.
function musicBox(ctx, out, pitch, vel, at, seconds) {
  const f = 440 * 2 ** ((pitch - 69) / 12);
  const fundamental = ctx.createOscillator(), partial = ctx.createOscillator(), partialGain = ctx.createGain();
  fundamental.frequency.value = f;
  partial.frequency.value = f * 5.4;
  partialGain.gain.setValueAtTime(0.25, at);
  partialGain.gain.setTargetAtTime(0, at, 0.05);
  partial.connect(partialGain).connect(out);
  fundamental.connect(out);
  const peak = LEVEL * 1.5 * (0.15 + 0.5 * vel), ring = Math.max(0.25, 0.9 - (pitch - 60) * 0.015);
  out.gain.setValueAtTime(0, at);
  out.gain.linearRampToValueAtTime(peak, at + 0.002);
  out.gain.setTargetAtTime(0, at + 0.002, ring);
  const end = at + Math.max(seconds, ring * 6);
  for (const o of [fundamental, partial]) { o.start(at); o.stop(end); }
  return { sources: [fundamental, partial] };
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
