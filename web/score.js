// MusicXML -> notes for playback. Positions are in quarter notes.
// Port of MusicXmlParser.java: repeats/endings expanded, ties merged.

const kids = (el, tag) => [...el.children].filter((c) => !tag || c.tagName === tag);
const kid = (el, tag) => kids(el, tag)[0];
const text = (el, tag) => kid(el, tag)?.textContent.trim() ?? "";
const num = (el, tag, fallback) => {
  const s = text(el, tag);
  return s === "" || Number.isNaN(Number(s)) ? fallback : Number(s);
};
const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function parseScore(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.documentElement.tagName !== "score-partwise") throw new Error("Not a score-partwise MusicXML file");
  const measures = [];
  kids(doc.documentElement, "part").forEach((part, p) => readPart(part, p, measures));
  const first = measures[0];
  if (first) first.length = pickupLength(first) ?? first.length;
  return flatten(measures);
}

function readPart(part, p, measures) {
  let divisions = 1, transpose = 0, ending = "";
  kids(part, "measure").forEach((el, index) => {
    const m = (measures[index] ??= { length: 0, parts: [], voices: new Map(), ending: "", repeatTimes: 2 });
    const notes = (m.parts[p] = []);
    let pos = 0, chordStart = 0, closeEnding = false;
    for (const e of kids(el)) {
      const duration = num(e, "duration", 0) / divisions;
      switch (e.tagName) {
        case "attributes": {
          divisions = Math.max(1, num(e, "divisions", divisions));
          const t = kid(e, "transpose");
          if (t) transpose = num(t, "chromatic", 0) + 12 * num(t, "octave-change", 0);
          break;
        }
        case "backup": pos = Math.max(0, pos - duration); break;
        case "forward": pos += duration; break;
        case "note": {
          if (kid(e, "grace") || kid(e, "cue")) break;
          const chord = kid(e, "chord");
          const start = chord ? chordStart : (chordStart = pos);
          if (!chord) pos += duration;
          const key = `${p}/${text(e, "voice")}`;
          const v = m.voices.get(key) ?? { count: 0, end: 0 };
          m.voices.set(key, v);
          v.count++;
          v.end = Math.max(v.end, start + duration);
          v.wholeRest = !!kid(e, "rest") && text(e, "type") === "whole";
          const pitch = kid(e, "pitch");
          if (pitch && duration > 0) {
            const ties = kids(e, "tie").map((t) => t.getAttribute("type"));
            notes.push({
              pitch: 12 * (num(pitch, "octave", 4) + 1) + STEPS[text(pitch, "step")] + Math.round(num(pitch, "alter", 0)) + transpose,
              start, duration, tieStart: ties.includes("start"), tieStop: ties.includes("stop"),
            });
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
    if (p === 0) m.ending = ending;
    if (closeEnding) ending = "";
  });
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
  let notes = [], base = 0;
  const bars = [];
  const tied = new Map();
  for (const m of playOrder(measures)) {
    bars.push({ start: base, number: measures.indexOf(m) + 1 });
    m.parts.forEach((part, p) => {
      for (const raw of [...part].sort((a, b) => a.start - b.start)) {
        const key = `${p}/${raw.pitch}`, start = base + raw.start, end = start + raw.duration;
        let note = raw.tieStop ? tied.get(key) : null;
        if (raw.tieStop) tied.delete(key);
        if (note && Math.abs(note.end - start) < 0.01) note.end = end;
        else notes.push((note = { pitch: raw.pitch, start, end }));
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
    if (prev && prev.start === n.start) { prev.end = Math.max(prev.end, n.end); return false; }
    if (prev && prev.end > n.start) prev.end = n.start;
    last.set(n.pitch, n);
    return true;
  });
  return { notes, bars, length: base };
}
