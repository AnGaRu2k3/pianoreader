// Falling notes above an 88-key keyboard, drawn on a canvas.
const LOW = 21, HIGH = 108; // A0..C8
const BLACK = new Set([1, 3, 6, 8, 10]);
const isBlack = (p) => BLACK.has(p % 12);
const VISIBLE_SECONDS = 3.2; // how far ahead notes appear
const MAX_PARTICLES = 900;
// As in MuseScore's piano tutorial: right hand blue, left hand green.
const COLOURS = {
  right: { white: "#3cc8ff", black: "#1689d4", sounding: "#b8ecff", keyWhite: "#5cc9f5", keyBlack: "#1689d4" },
  left: { white: "#6bff78", black: "#12c22b", sounding: "#b6ffb0", keyWhite: "#7fe08a", keyBlack: "#12c22b" },
};
const coloursOf = (n) => COLOURS[n.left ? "left" : "right"];

export class Roll {
  constructor(canvas, player) {
    this.canvas = canvas;
    this.g = canvas.getContext("2d");
    this.player = player;
    this.particles = [];
    this.active = new Set();
    this.effects = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.glow = makeGlow();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    const frame = (t) => {
      this.draw(Math.min(0.05, (t - (this.last ?? t)) / 1000));
      this.last = t;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  resize() {
    const ratio = devicePixelRatio || 1;
    this.w = this.canvas.clientWidth;
    this.h = this.canvas.clientHeight;
    this.canvas.width = Math.round(this.w * ratio);
    this.canvas.height = Math.round(this.h * ratio);
    this.g.setTransform(ratio, 0, 0, ratio, 0, 0);
    const white = this.w / 52;
    this.keyHeight = Math.min(170, Math.max(70, this.h * 0.24), white * 7.5);
    this.keys = [];
    let x = 0;
    for (let p = LOW; p <= HIGH; p++) {
      if (isBlack(p)) this.keys[p] = { x: x - white * 0.3, w: white * 0.6 };
      else { this.keys[p] = { x, w: white }; x += white; }
    }
  }

  draw(dt) {
    const { g, w, h, player } = this;
    if (!w || !h) return;
    const floor = h - this.keyHeight - 6, score = player.score;
    const pos = player.current(), quarterPx = floor / ((VISIBLE_SECONDS * player.bpm) / 60);
    const y = (quarter) => floor - (quarter - pos) * quarterPx;

    g.fillStyle = "#14171a";
    g.fillRect(0, 0, w, h);
    g.lineWidth = 1;
    for (let p = LOW; p <= HIGH; p++) {
      if (p % 12 !== 0 && p % 12 !== 5) continue; // C and F, as on a real keyboard's groups
      g.strokeStyle = p % 12 === 0 ? "#333a40" : "#23282d";
      line(g, this.keys[p].x, 0, this.keys[p].x, floor);
    }

    const active = new Set();
    if (score) {
      g.font = "600 13px system-ui, sans-serif";
      for (const bar of score.bars) {
        const by = y(bar.start);
        if (by < 0 || by > floor) continue;
        g.strokeStyle = "#2b3137";
        line(g, 0, by, w, by);
        g.fillStyle = "#6b747c";
        g.fillText(bar.number, 8, by - 6);
      }
      for (const n of score.notes) {
        const key = this.keys[n.pitch];
        if (!key) continue;
        // Draw rolled chords and grace notes where they sound, as MuseScore does: the
        // whole bar moves by the note's shift (seconds), so a rolled chord stays
        // staggered while it rings, and its keys light up one after another.
        const perSecond = player.bpm / 60;
        const start = n.start + (n.shift ?? 0) * perSecond;
        const stop = n.secs ? start + n.secs * perSecond : n.end + (n.shift ?? 0) * perSecond;
        const bottom = y(start), top = y(stop);
        if (bottom < 0) break; // notes are sorted by start
        if (top > floor) continue;
        const sounding = start <= pos && stop > pos && pos > 0;
        if (sounding) active.add(n);
        const pad = key.w * 0.12, end = Math.min(bottom, floor);
        const c = coloursOf(n);
        g.fillStyle = sounding ? c.sounding : isBlack(n.pitch) ? c.black : c.white;
        g.beginPath();
        g.roundRect(key.x + pad, top, key.w - 2 * pad, Math.max(3, end - top - 2), 3);
        g.fill();
      }
    }

    if (this.effects && player.playing) {
      for (const n of active) this.emit(n.pitch, floor, this.active.has(n) ? 1 : 22);
    }
    this.active = active;
    this.drawParticles(dt);

    g.fillStyle = "#4d5861";
    g.fillRect(0, floor, w, 3);
    this.drawKeys(floor + 6, new Map([...active].map((n) => [n.pitch, coloursOf(n)])));
  }

  emit(pitch, floor, count) {
    const key = this.keys[pitch], x = key.x + key.w / 2;
    for (let i = 0; i < count && this.particles.length < MAX_PARTICLES; i++) {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.5, speed = 30 + Math.random() * 190;
      this.particles.push({
        x: x + (Math.random() - 0.5) * key.w, y: floor,
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        life: 1, fade: 0.6 + Math.random() * 0.9, size: 2 + Math.random() * 6,
      });
    }
    if (count > 1) this.particles.push({ x, y: floor, vx: 0, vy: 0, life: 1, fade: 2.6, size: 46 });
  }

  drawParticles(dt) {
    const { g } = this;
    g.globalCompositeOperation = "lighter";
    this.particles = this.particles.filter((p) => {
      p.life -= p.fade * dt;
      if (p.life <= 0) return false;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 40 * dt;
      p.vx *= 1 - 1.2 * dt;
      g.globalAlpha = p.life;
      g.drawImage(this.glow, p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      return true;
    });
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  drawKeys(top, down) {
    const { g } = this, height = this.keyHeight;
    for (const black of [false, true]) {
      for (let p = LOW; p <= HIGH; p++) {
        if (isBlack(p) !== black) continue;
        const { x, w } = this.keys[p], kh = black ? height * 0.63 : height;
        const c = down.get(p);
        g.fillStyle = c ? (black ? c.keyBlack : c.keyWhite) : black ? "#24282c" : "#f4f9fc";
        g.beginPath();
        g.roundRect(x + (black ? 0 : 0.5), top, w - (black ? 0 : 1), kh, [0, 0, 3, 3]);
        g.fill();
      }
    }
  }
}

function line(g, x1, y1, x2, y2) {
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.stroke();
}

function makeGlow() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d"), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, "#ffffff");
  r.addColorStop(0.35, "#8ff3ffcc");
  r.addColorStop(1, "#20b8d000");
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  return c;
}
