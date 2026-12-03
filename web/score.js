// MusicXML -> notes for playback. Positions are in quarter notes.
// Port of MusicXmlParser.java: repeats/endings expanded, ties merged.
// On top of that (web only): dynamics, articulations, slurs, grace notes, ornaments,
// arpeggios, fermatas and tempo shape how each note is played.
//
// Each note: { pitch, start, end } as written (drawn by roll.js), plus how it sounds:
//   vel   0..1 loudness
//   hold  quarters the key stays down (staccato < written < legato)
//   tail  extra seconds after hold (legato overlap)
//   shift seconds before/after `start` (grace notes, rolled chords, humanising)
//   secs  fixed length in seconds instead of hold (grace notes)

const kids = (el, tag) => [...el.children].filter((c) => !tag || c.tagName === tag);
const kid = (el, tag) => kids(el, tag)[0];
const text = (el, tag) => kid(el, tag)?.textContent.trim() ?? "";
const num = (el, tag, fallback) => {
  const s = text(el, tag);
  return s === "" || Number.isNaN(Number(s)) ? fallback : Number(s);
};
const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const LETTERS = "CDEFGAB";

// Loudness of a dynamic mark, and marks that only push one note (then fall back).
const LEVEL = { pppp: 0.16, ppp: 0.22, pp: 0.3, p: 0.4, mp: 0.5, mf: 0.6, f: 0.72, ff: 0.83, fff: 0.93 };
const PUSH = { sf: [0.88], sfz: [0.9], sffz: [0.97], fz: [0.88], rf: [0.82], rfz: [0.86], fp: [0.85, "p"], sfp: [0.9, "p"] };
const DEFAULT_LEVEL = LEVEL.mf;
const GRACE_SECONDS = 0.075;
const ROLL_SECONDS = 0.045; // between notes of an arpeggiated chord: a quick roll, well under a 16th
const ROLL_MAX = 0.25; // a big chord rolls faster so it is not late
const MARKS = ["staccato", "staccatissimo", "spiccato", "tenuto", "accent", "strong-accent", "fermata",
  "arpeggiate", "trill-mark", "mordent", "inverted-mordent", "turn", "inverted-turn"];

export function parseScore(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.documentElement.tagName !== "score-partwise") throw new Error("Not a score-partwise MusicXML file");
  const measures = [], info = { tempo: null };
  kids(doc.documentElement, "part").forEach((part, p) => readPart(part, p, measures, info));
  const first = measures[0];
  if (first) first.length = pickupLength(first) ?? first.length;
  return { ...flatten(measures), tempo: info.tempo };
}

function readPart(part, p, measures, info) {
  let divisions = 1, transpose = 0, ending = "", fifths = 0;
  const slurs = new Map(); // voice -> open slurs
  kids(part, "measure").forEach((el, index) => {
    const m = (measures[index] ??= { length: 0, parts: [], events: [], voices: new Map(), ending: "", repeatTimes: 2 });
    const notes = (m.parts[p] = []), events = (m.events[p] = []);
    const graces = new Map(); // voice -> groups of grace notes waiting for their main note
    let pos = 0, chordStart = 0, closeEnding = false;
    for (const e of kids(el)) {
      const duration = num(e, "duration", 0) / divisions;
      switch (e.tagName) {
        case "attributes": {
          divisions = Math.max(1, num(e, "divisions", divisions));
          const t = kid(e, "transpose");
          if (t) transpose = num(t, "chromatic", 0) + 12 * num(t, "octave-change", 0);
          const k = kid(e, "key");
          if (k) fifths = num(k, "fifths", fifths);
          break;
        }
        case "backup": pos = Math.max(0, pos - duration); break;
        case "forward": pos += duration; break;
        case "direction":
        case "sound": {
          const event = readDirection(e);
          if (event) events.push({ pos, ...event });
          info.tempo ??= readTempo(e);
          break;
        }
        case "note": {
          if (kid(e, "cue")) break;
          const grace = !!kid(e, "grace");
          const chord = kid(e, "chord");
          const start = chord ? chordStart : (chordStart = pos);
          if (!chord && !grace) pos += duration;
          const voice = `${p}/${text(e, "voice")}`;
          if (!grace) {
            const v = m.voices.get(voice) ?? { count: 0, end: 0 };
            m.voices.set(voice, v);
            v.count++;
            v.end = Math.max(v.end, start + duration);
            v.wholeRest = !!kid(e, "rest") && text(e, "type") === "whole";
          }
          const marks = readMarks(e);
          const legato = slurState(slurs, voice, e);
          const pitch = kid(e, "pitch");
          if (!pitch) {
            if (marks.has("fermata")) notes.push({ rest: true, start, duration, marks });
            break;
          }
          const step = text(pitch, "step"), octave = num(pitch, "octave", 4);
          const note = {
            pitch: 12 * (octave + 1) + STEPS[step] + Math.round(num(pitch, "alter", 0)) + transpose,
            step, octave, fifths, transpose, start, duration, voice, legato, marks,
            staff: num(e, "staff", 1),
            tremolo: readTremolo(e),
            tieStart: false, tieStop: false,
          };
          if (grace) {
            const groups = graces.get(voice) ?? [];
            graces.set(voice, groups);
            if (chord && groups.length) groups.at(-1).push(note);
            else groups.push([note]);
            note.grace = true;
            notes.push(note);
            break;
          }
          if (!chord) placeGraces(graces.get(voice));
          if (duration > 0) {
            const ties = kids(e, "tie").map((t) => t.getAttribute("type"));
            note.tieStart = ties.includes("start");
            note.tieStop = ties.includes("stop");
            notes.push(note);
          }
          break;
        }
        case "barline": {
          if (p > 0) break; // repeats are score-wide; read them once
          const repeat = kid(e, "repeat"), end = kid(e, "ending");
          if (repeat?.getAttribute("direction") === "forward") m.repeatStart = true;
          else if (repeat) {
            m.repeatEnd = true;
            if (/^[2-9]$/.test(repeat.getAttribute("times") ?? "")) m.repeatTimes = Number(repeat.getAttribute("times"));
          }
          if (end?.getAttribute("type") === "start") ending = end.getAttribute("number") ?? "";
          else if (end) closeEnding = true;
          break;
        }
      }
      m.length = Math.max(m.length, pos);
    }
    for (const groups of graces.values()) placeGraces(groups); // grace notes after the last note
    if (p === 0) m.ending = ending;
    if (closeEnding) ending = "";
  });
}

// Grace notes come just before their main note, a fixed short time each.
function placeGraces(groups) {
  if (!groups?.length) return;
  groups.forEach((group, i) => group.forEach((g) => (g.shift = -(groups.length - i) * GRACE_SECONDS)));
  groups.length = 0;
}

// Strokes through the stem (1 to 4): the note is repeated in 8ths, 16ths, 32nds...
// homr marks every tremolo as one half of a two-note tremolo (start/stop), but in
// piano music the common one is on a single note or chord, so all are played so.
function readTremolo(note) {
  for (const notations of kids(note, "notations")) {
    const t = notations.getElementsByTagName("tremolo")[0];
    if (t) return Math.min(4, Math.max(1, Number(t.textContent) || 3));
  }
  return 0;
}

function readMarks(note) {
  const marks = new Set();
  for (const notations of kids(note, "notations")) {
    for (const el of notations.getElementsByTagName("*")) if (MARKS.includes(el.tagName)) marks.add(el.tagName);
  }
  return marks;
}

// A note is legato when a slur carries it on to the next one.
function slurState(slurs, voice, note) {
  let open = slurs.get(voice) ?? 0;
  for (const notations of kids(note, "notations")) {
    for (const s of kids(notations, "slur")) if (s.getAttribute("type") === "stop") open = Math.max(0, open - 1);
    for (const s of kids(notations, "slur")) if (s.getAttribute("type") === "start") open++;
  }
  slurs.set(voice, open);
  return open > 0;
}

function readDirection(e) {
  for (const d of e.getElementsByTagName("dynamics")) {
    for (const mark of kids(d)) {
      if (LEVEL[mark.tagName]) return { level: LEVEL[mark.tagName] };
      if (PUSH[mark.tagName]) return { push: PUSH[mark.tagName][0], then: LEVEL[PUSH[mark.tagName][1]] };
    }
  }
  const sound = e.tagName === "sound" ? e : e.querySelector("sound[dynamics]");
  const value = Number(sound?.getAttribute("dynamics"));
  // MusicXML: percent of a forte of MIDI velocity 90.
  return value > 0 ? { level: Math.min(1, (value / 100) * LEVEL.f) } : null;
}

function readTempo(e) {
  const sound = e.tagName === "sound" ? e : e.querySelector("sound[tempo]");
  const tempo = Number(sound?.getAttribute("tempo"));
  if (tempo > 0) return Math.round(tempo);
  const metronome = e.getElementsByTagName("metronome")[0];
  const perMinute = metronome && num(metronome, "per-minute", 0);
  if (!perMinute) return null;
  const unit = { whole: 4, half: 2, quarter: 1, eighth: 0.5, "16th": 0.25 }[text(metronome, "beat-unit")] ?? 1;
  return Math.round(perMinute * unit * (kid(metronome, "beat-unit-dot") ? 1.5 : 1));
}

// A lone whole rest means "silent for this bar", whatever the bar's length. In a pickup
// bar it must not stretch the bar to four beats. Only bar 1: elsewhere a short voice
// usually means the recogniser missed a note.
function pickupLength(m) {
  const voices = [...m.voices.values()];
  const silent = voices.filter((v) => v.count === 1 && v.wholeRest);
  const sounding = voices.filter((v) => !silent.includes(v));
  return silent.length && sounding.length ? Math.max(...sounding.map((v) => v.end)) : null;
}

// Expands repeats and first/second endings. D.C./D.S./Coda jumps are not followed.
function playOrder(measures) {
  const order = [];
  let sectionStart = 0, pass = 1;
  for (let i = 0; i < measures.length; ) {
    const m = measures[i];
    if (m.repeatStart && i !== sectionStart) { sectionStart = i; pass = 1; }
    if (m.ending && !m.ending.split(/[,\s]+/).includes(String(pass))) { i++; continue; }
    order.push(m);
    if (m.repeatEnd && pass < m.repeatTimes) { pass++; i = sectionStart; continue; }
    if ((m.repeatEnd || m.ending) && !measures[i + 1]?.ending) { sectionStart = i + 1; pass = 1; }
    i++;
  }
  return order;
}

function flatten(measures) {
  let notes = [], graces = [], base = 0;
  const bars = [], fermatas = [];
  const tied = new Map();
  const dynamics = []; // per part: { level, push }
  for (const m of playOrder(measures)) {
    bars.push({ start: base, number: measures.indexOf(m) + 1 });
    m.parts.forEach((part, p) => {
      const state = (dynamics[p] ??= { level: DEFAULT_LEVEL, push: null });
      const events = [...(m.events[p] ?? [])].sort((a, b) => a.pos - b.pos);
      let e = 0;
      for (const raw of [...part].sort((a, b) => a.start - b.start)) {
        while (e < events.length && events[e].pos <= raw.start + 1e-6) applyDynamic(state, events[e++]);
        const start = base + raw.start, end = start + raw.duration;
        if (raw.marks.has("fermata")) fermatas.push({ start, end });
        if (raw.rest) continue;
        const vel = velocity(state, raw);
        if (raw.grace) {
          graces.push({ pitch: raw.pitch, start, end: start, vel: vel * 0.8, shift: raw.shift ?? -GRACE_SECONDS, secs: 0.11, left: raw.staff > 1 });
          continue;
        }
        const key = `${p}/${raw.pitch}`;
        let note = raw.tieStop ? tied.get(key) : null;
        if (raw.tieStop) tied.delete(key);
        if (note && Math.abs(note.end - start) < 0.01) note.end = end;
        else notes.push((note = { pitch: raw.pitch, start, end, vel, raw, part: p }));
        if (raw.tieStart) tied.set(key, note);
      }
    });
    base += m.length;
  }
  // A piano key cannot sound twice at once: unisons merge, re-strikes cut the old note.
  notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const last = new Map();
  notes = notes.filter((n) => {
    const prev = last.get(n.pitch);
    if (prev && prev.start === n.start) {
      prev.end = Math.max(prev.end, n.end);
      prev.vel = Math.max(prev.vel, n.vel);
      return false;
    }
    if (prev && prev.end > n.start) prev.end = n.start;
    last.set(n.pitch, n);
    return true;
  });
  delayRuns(notes);
  shareChordMarks(notes);
  notes = notes.flatMap(ornament);
  balance(notes);
  roll(notes);
  const length = stretchFermatas([...notes, ...graces], bars, fermatas, base);
  const byStart = (a, b) => a.start - b.start || a.pitch - b.pitch;
  articulate(notes.sort(byStart));
  notes = notes.concat(graces).sort(byStart);
  for (const n of notes) {
    if (n.raw) n.left = n.raw.staff > 1; // lower staff: left hand, coloured apart on the roll
    delete n.raw;
  }
  return { notes, bars, length };
}

function applyDynamic(state, event) {
  if (event.level) { state.level = event.level; state.push = null; }
  if (event.push) state.push = { vel: event.push, then: event.then, at: null };
}

function velocity(state, raw) {
  let vel = state.level;
  const push = state.push;
  if (push && !raw.grace) {
    push.at ??= raw.start;
    if (Math.abs(push.at - raw.start) < 1e-6) vel = Math.max(vel, push.vel);
    else {
      state.push = null;
      if (push.then) vel = state.level = push.then;
    }
  }
  if (raw.marks.has("accent")) vel += 0.12;
  if (raw.marks.has("strong-accent")) vel += 0.2;
  if (raw.marks.has("tenuto")) vel += 0.03;
  // A light pulse: stronger on the downbeat, lighter off the beat.
  if (raw.start < 1e-6) vel += 0.04;
  else if (Math.abs(raw.start - Math.round(raw.start)) > 1e-6) vel -= 0.03;
  if (raw.staff > 1) vel -= 0.06; // left hand accompanies
  return vel;
}

// A run under a held note usually starts with a short rest: the held note is struck
// alone, then the run follows (16th rest, five 16ths under a dotted quarter). homr
// sometimes puts that rest at the end of the run instead, so the run starts a note
// early, together with the held note. Such a run is moved back by one note.
function delayRuns(notes) {
  const voices = new Map(); // part/staff/voice -> notes in time order
  for (const n of notes) {
    const k = `${n.part}/${n.raw.staff}/${n.raw.voice}`;
    voices.set(k, [...(voices.get(k) ?? []), n]);
  }
  for (const voice of voices.values()) {
    voice.sort((a, b) => a.start - b.start);
    for (let i = 0; i < voice.length; ) {
      const d = voice[i].end - voice[i].start;
      let j = i + 1;
      while (j < voice.length && voice[j].raw.start > 1e-6 && Math.abs(voice[j].start - voice[j - 1].end) < 1e-6 &&Math.abs(voice[j].end - voice[j].start - d) < 1e-6) j++;
      const run = voice.slice(i, j), t = run[0].start, end = run.at(-1).end;
      const held = run.length >= 3 && d <= 0.5 && notes.some((o) =>
        o.part === run[0].part && o.raw.staff === run[0].raw.staff && o.raw.voice !== run[0].raw.voice &&
        Math.abs(o.start - t) < 1e-6 && Math.abs(o.end - (end + d)) < 1e-6);
      const free = !voice.some((o) => o.start > end - 1e-6 && o.start < end + d - 1e-6);
      if (held && free && voice.filter((o) => Math.abs(o.start - t) < 1e-6).length === 1) {
        for (const n of run) { n.start += d; n.end += d; }
      }
      i = j;
    }
  }
}

// A chord of one hand, as the recogniser groups it: same part, staff and start.
const chordKey = (n) => `${n.part}/${n.raw.staff}/${n.start}`;

// The recogniser hangs an arpeggio or tremolo on one note of a chord, but the
// sign is drawn for the whole chord of that hand.
// It also sees tremolos that are not there, e.g. on a long chord held over running
// notes. One hand cannot repeat a chord and play other notes meanwhile, so a
// tremolo is dropped when the same hand starts another note during it.
function shareChordMarks(notes) {
  const chords = new Map();
  for (const n of notes) chords.set(chordKey(n), [...(chords.get(chordKey(n)) ?? []), n]);
  const byStart = [...notes].sort((a, b) => a.start - b.start);
  const handMoves = (c) => byStart.some((o) => o.part === c.part && o.raw.staff === c.raw.staff && o.start > c.start + 1e-6 && o.start < c.end - 1e-6);
  for (const chord of chords.values()) {
    const arpeggio = chord.some((n) => n.raw.marks.has("arpeggiate"));
    let tremolo = Math.max(...chord.map((n) => n.raw.tremolo ?? 0));
    if (tremolo && handMoves(chord.reduce((a, b) => (b.end > a.end ? b : a)))) tremolo = 0;
    for (const n of chord) Object.assign(n, { arpeggio, tremolo });
  }
  pairTremolos([...chords.values()]);
}

// A two-note tremolo alternates fast between two chords instead of repeating one,
// as in a bar of "chord ↔ the note an octave above" pairs. homr reads such a bar as
// chord, note, chord, note with a tremolo sign on just one of them (or none on some
// pairs). So when a hand's voice in a bar is made only of chord-then-higher-note
// pairs, and any of them carries a tremolo sign, every pair in it alternates.
function pairTremolos(chords) {
  const groups = new Map(); // part/staff/voice/bar -> chords in time order
  for (const c of chords) {
    const n = c[0], bar = Math.round((n.start - n.raw.start) * 1000);
    const key = `${n.part}/${n.raw.staff}/${n.raw.voice}/${bar}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => a[0].start - b[0].start);
    if (group.length < 2 || group.length % 2) continue;
    const pairs = [];
    for (let i = 0; i < group.length; i += 2) {
      const [c, n] = [group[i], group[i + 1]];
      const top = Math.max(...c.map((x) => x.pitch)), low = Math.min(...c.map((x) => x.pitch));
      const end = Math.max(...c.map((x) => x.end));
      if (c.length < 2 || n.length !== 1 || Math.abs(n[0].start - end) > 1e-6) break;
      if (n[0].pitch <= low || n[0].pitch - top > 12) break;
      pairs.push([c, n]);
    }
    if (pairs.length * 2 !== group.length) continue;
    const strokes = Math.max(...group.flat().map((x) => x.raw.tremolo ?? 0));
    if (!strokes) continue;
    // The pairs of such a bar are written with equal values; homr often misreads
    // one, so share the time they cover out evenly.
    // If they stop short of the hand's next chord (a misread value), they fill the gap.
    const from = pairs[0][0][0].start, last = pairs.at(-1)[1][0].end, hand = (x) => `${x.part}/${x.raw.staff}`;
    const next = Math.min(...chords.filter((o) => hand(o[0]) === hand(group[0][0]) && o[0].start >= last - 1e-6).map((o) => o[0].start));
    const to = next < last + (last - from) / 2 ? next : last;
    const span = (to - from) / pairs.length;
    for (const [i, [c, [n]]] of pairs.entries()) {
      const start = from + i * span, end = start + span;
      for (const x of c) Object.assign(x, { tremolo: 0, alternate: { start, end, strokes, first: true } });
      Object.assign(n, { tremolo: 0, alternate: { start, end, strokes, first: false } });
    }
  }
}

// Tremolos, trills, mordents and turns become the notes a pianist plays.
function ornament(n) {
  const m = n.raw.marks, length = n.end - n.start;
  if (n.alternate) {
    // Two-note tremolo: the chord takes the even strokes, its partner the odd ones.
    const { start, end, strokes, first } = n.alternate;
    const step = 0.5 / 2 ** (strokes - 1), count = Math.max(2, Math.round((end - start) / step));
    const out = [];
    for (let i = first ? 0 : 1; i < count; i += 2) {
      out.push({ ...n, start: start + i * step, end: start + (i + 1) * step, vel: n.vel * (i < 2 ? 1 : 0.88) });
    }
    return out;
  }
  if (n.tremolo) {
    const step = 0.5 / 2 ** (n.tremolo - 1), count = Math.max(2, Math.round(length / step));
    return Array.from({ length: count }, (_, i) => ({
      ...n, start: n.start + i * step, end: n.start + (i + 1) * step, vel: n.vel * (i === 0 ? 1 : i % 2 ? 0.85 : 0.92),
    }));
  }
  const upper = () => neighbour(n, 1), lower = () => neighbour(n, -1);
  let seq = null;
  if (m.has("trill-mark")) {
    const count = Math.max(4, 2 * Math.round(length / 0.25));
    seq = Array.from({ length: count }, (_, i) => (i % 2 ? upper() : n.pitch));
  } else if (m.has("mordent") || m.has("inverted-mordent")) {
    const other = m.has("mordent") ? lower() : upper();
    const fast = Math.min(length / 4, 0.125);
    return [
      { ...n, end: n.start + fast }, { ...n, pitch: other, start: n.start + fast, end: n.start + 2 * fast, vel: n.vel * 0.85 },
      { ...n, start: n.start + 2 * fast },
    ];
  } else if (m.has("turn") || m.has("inverted-turn")) {
    seq = m.has("turn") ? [upper(), n.pitch, lower(), n.pitch] : [lower(), n.pitch, upper(), n.pitch];
  }
  if (!seq) return [n];
  const step = length / seq.length;
  return seq.map((pitch, i) => ({ ...n, pitch, start: n.start + i * step, end: n.start + (i + 1) * step, vel: n.vel * (i ? 0.85 : 1) }));
}

// The next note up or down the scale of the key signature.
function neighbour(n, dir) {
  let letter = LETTERS.indexOf(n.raw.step) + dir, octave = n.raw.octave;
  if (letter > 6) { letter = 0; octave++; }
  if (letter < 0) { letter = 6; octave--; }
  const name = LETTERS[letter], f = n.raw.fifths;
  const alter = f > 0 && "FCGDAEB".slice(0, f).includes(name) ? 1 : f < 0 && "BEADGCF".slice(0, -f).includes(name) ? -1 : 0;
  const pitch = 12 * (octave + 1) + STEPS[name] + alter + n.raw.transpose;
  // The written note may carry an accidental; keep the neighbour a real step away.
  return dir > 0 ? Math.max(pitch, n.pitch + 1) : Math.min(pitch, n.pitch - 1);
}

// The melody sings over the rest: top note of each right-hand chord a little louder.
function balance(notes) {
  const groups = new Map();
  for (const n of notes) {
    if (n.raw.staff > 1) continue;
    const key = `${n.part}/${n.start}`;
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const top = group.reduce((a, b) => (b.pitch > a.pitch ? b : a));
    for (const n of group) n.vel += n === top ? 0.06 : -0.04;
  }
  let seed = 7;
  for (const n of notes) {
    seed = (seed * 16807) % 2147483647; // fixed sequence: the same score always sounds the same
    const r = seed / 2147483647 - 0.5;
    n.vel = Math.min(1, Math.max(0.08, n.vel + r * 0.05));
    n.shift = (n.shift ?? 0) + r * 0.008;
  }
}

// Arpeggiated chords roll upwards, each hand on its own, as both hands start together.
function roll(notes) {
  const chords = new Map();
  for (const n of notes) {
    if (!n.arpeggio) continue;
    chords.set(chordKey(n), [...(chords.get(chordKey(n)) ?? []), n]);
  }
  for (const chord of chords.values()) {
    const step = Math.min(ROLL_SECONDS, ROLL_MAX / Math.max(1, chord.length - 1));
    chord.sort((a, b) => a.pitch - b.pitch).forEach((n, i) => (n.shift = (n.shift ?? 0) + i * step));
  }
}

// A fermata holds its note and moves everything after it later.
function stretchFermatas(notes, bars, fermatas, length) {
  const unique = [...new Map(fermatas.map((f) => [f.end, f])).values()].sort((a, b) => b.end - a.end);
  for (const f of unique) {
    const extra = Math.min(2, Math.max(0.5, (f.end - f.start) * 0.75));
    for (const n of notes) {
      if (n.start >= f.end - 1e-6) { n.start += extra; n.end += extra; }
      else if (n.end >= f.end - 1e-6) n.end += extra;
    }
    for (const b of bars) if (b.start >= f.end - 1e-6) b.start += extra;
    length += extra;
  }
  return length;
}

// How long each key stays down: short for staccato, joined under a slur,
// and a small breath between ordinary notes.
function articulate(notes) {
  const next = new Map();
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i], m = n.raw.marks, written = n.end - n.start;
    if (m.has("staccatissimo") || m.has("spiccato")) n.hold = written * 0.25;
    else if (m.has("staccato")) n.hold = written * 0.45;
    else if (m.has("tenuto")) n.hold = written;
    else if (n.raw.legato) { n.hold = written; n.tail = 0.04; }
    else n.hold = written - Math.min(written * 0.08, 0.1);
    const following = next.get(n.pitch);
    if (following !== undefined) n.hold = Math.min(n.hold, following - n.start - 0.02);
    if (n.hold < 0.05) n.hold = Math.min(0.05, written);
    next.set(n.pitch, n.start);
  }
}
