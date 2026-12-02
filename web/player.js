// Plays notes with sampled piano (Salamander Grand, CC-BY, by Alexander Holm).
const SAMPLES = "https://tonejs.github.io/audio/salamander/";
const NAMES = { A1: 33, C2: 36, Fs2: 42, C3: 48, Fs3: 54, C4: 60, Fs4: 66, C5: 72, Fs5: 78, C6: 84, Fs6: 90 };

export class Player {
  constructor(onChange) {
    this.onChange = onChange;
    this.score = null;
    this.bpm = 100;
    this.position = 0; // quarter notes
    this.playing = false;
    this.live = new Set();
  }

  load(score) {
    this.stop();
    this.score = score;
    this.onChange();
  }

  async loadSamples() {
    this.ctx ??= new AudioContext();
    this.samples ??= Promise.all(Object.entries(NAMES).map(async ([name, pitch]) => {
      const r = await fetch(`${SAMPLES}${name}.mp3`);
      if (!r.ok) throw new Error(`Could not load piano sample ${name}`);
      return { pitch, buffer: await this.ctx.decodeAudioData(await r.arrayBuffer()) };
    })).catch((e) => { this.samples = null; throw e; });
    this.bank = await this.samples;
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
    this.startTime = this.ctx.currentTime + 0.1;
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
    const spb = 60 / this.bpm, horizon = this.position + 0.3 / spb;
    while (this.next < notes.length && notes[this.next].start < horizon) {
      const n = notes[this.next++];
      this.strike(n.pitch, this.startTime + (n.start - this.startPosition) * spb, (n.end - n.start) * spb);
    }
    if (this.position >= length) this.stop();
    else this.onChange();
  }

  strike(pitch, at, seconds) {
    const s = this.bank.reduce((a, b) => (Math.abs(b.pitch - pitch) < Math.abs(a.pitch - pitch) ? b : a));
    const source = this.ctx.createBufferSource(), gain = this.ctx.createGain();
    source.buffer = s.buffer;
    source.playbackRate.value = 2 ** ((pitch - s.pitch) / 12);
    gain.gain.setValueAtTime(0.5, at);
    gain.gain.setTargetAtTime(0, at + seconds, 0.12);
    source.connect(gain).connect(this.ctx.destination);
    source.start(at);
    source.stop(at + seconds + 1);
    this.live.add(source);
    source.onended = () => this.live.delete(source);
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

  halt() {
    clearInterval(this.timer);
    this.timer = null;
    this.playing = false;
    for (const s of this.live) s.stop();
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
