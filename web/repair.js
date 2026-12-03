// Repairs bars the recogniser times wrongly. homr writes the voices of a bar
// interleaved, joined by <backup>/<forward>; sometimes a jump is too long, or a
// voice's notes are labelled with the wrong voice, and part of the bar lands after
// its end (the bar then lasts 1.5 or 2 bars and everything after it is late).
//
// Only bars longer than their time signature are touched. Their notes are laid out
// again, voice by voice, one after another:
// - a note that would run past the bar's end moves to another voice of the same
//   staff that still has room (a mislabelled voice);
// - a voice that still does not fit is scaled to fill the bar (wrong note values).

const kids = (el, tag) => [...el.children].filter((c) => !tag || c.tagName === tag);
const text = (el, tag) => kids(el, tag)[0]?.textContent.trim() ?? "";
const KEEP_AT_END = (e) => e.tagName === "barline" && e.getAttribute("location") !== "left";

export function repairTiming(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  let repaired = 0;
  for (const part of kids(doc.documentElement, "part")) {
    let divisions = 1, beats = null; // beats: bar length in quarters
    for (const measure of kids(part, "measure")) {
      for (const a of kids(measure, "attributes")) {
        if (text(a, "divisions")) divisions = Number(text(a, "divisions")) || divisions;
        const time = kids(a, "time")[0];
        if (time && text(time, "beats")) beats = (Number(text(time, "beats")) * 4) / Number(text(time, "beat-type") || 4);
      }
      if (!beats) continue;
      const bar = Math.round(beats * divisions);
      if (lengthOf(measure) > bar) {
        relayout(doc, measure, bar);
        repaired++;
      }
    }
  }
  return repaired ? new XMLSerializer().serializeToString(doc) : xml;
}

const durationOf = (note) => (kids(note, "grace").length ? 0 : Number(text(note, "duration")) || 0);

// The bar's length as written, following <backup> and <forward>.
function lengthOf(measure) {
  let pos = 0, end = 0;
  for (const e of measure.children) {
    if (e.tagName === "backup") pos -= Number(text(e, "duration")) || 0;
    else if (e.tagName === "forward") pos += Number(text(e, "duration")) || 0;
    else if (e.tagName === "note" && !kids(e, "chord").length) pos += durationOf(e);
    end = Math.max(end, pos);
  }
  return end;
}

function relayout(doc, measure, bar) {
  const items = [], before = [], after = [];
  let chord = null;
  for (const e of [...measure.children]) {
    if (e.tagName === "note") {
      if (kids(e, "chord").length && chord) chord.notes.push(e);
      else {
        chord = { notes: [e], length: durationOf(e), staff: text(e, "staff") || "1", voice: text(e, "voice") || "1" };
        items.push(chord);
      }
    } else if (e.tagName !== "backup" && e.tagName !== "forward") {
      (KEEP_AT_END(e) ? after : before).push(e);
    }
  }

  // Lay each voice out from the start of the bar.
  const cursor = new Map(); // "staff/voice" -> position
  const key = (staff, voice) => `${staff}/${voice}`;
  for (const item of items) {
    let k = key(item.staff, item.voice), at = cursor.get(k) ?? 0;
    if (at + item.length > bar) {
      const room = [...cursor.entries()]
        .filter(([other, pos]) => other !== k && other.startsWith(`${item.staff}/`) && pos + item.length <= bar)
        .sort((a, b) => a[1] - b[1])[0];
      if (room) {
        [k, at] = room;
        item.moved = true;
      }
    }
    item.key = k;
    item.start = at;
    cursor.set(k, at + item.length);
  }
  for (const [k, end] of cursor) {
    if (end <= bar) continue;
    let pos = 0; // too long even so: scale this voice to fit
    for (const item of items.filter((i) => i.key === k)) {
      item.start = pos;
      item.length = Math.round((item.length * bar) / end);
      pos += item.length;
    }
    const last = items.filter((i) => i.key === k && i.length).at(-1);
    if (last) last.length += bar - pos; // rounding
  }
  // A run one note short of the bar's end, under a chord held through the whole bar
  // (or one that took in moved notes), lost its first note to that chord: the
  // recogniser often joins a run's first note to the chord above it. The run
  // belongs at the end of the bar.
  for (const [k, end] of cursor) {
    const voice = items.filter((i) => i.key === k);
    const staff = k.split("/")[0];
    const shortest = Math.min(...voice.filter((i) => i.length).map((i) => i.length));
    const held = items.some((o) => o.key !== k && o.staff === staff && o.start === 0 && o.length >= bar);
    if (end < bar && bar - end <= shortest && (held || voice.some((i) => i.moved))) for (const i of voice) i.start += bar - end;
  }

  // Write the bar again: voice after voice, rewinding between them.
  for (const e of [...measure.children]) measure.removeChild(e);
  for (const e of before) measure.appendChild(e);
  let pos = 0;
  const voices = [...new Set(items.map((i) => i.key))];
  for (const k of voices) {
    const [, voice] = k.split("/");
    if (pos > 0) measure.appendChild(move(doc, "backup", pos));
    pos = 0;
    for (const item of items.filter((i) => i.key === k).sort((a, b) => a.start - b.start)) {
      if (item.start > pos) measure.appendChild(move(doc, "forward", item.start - pos));
      for (const note of item.notes) {
        if (!kids(note, "grace").length) setText(doc, note, "duration", item.length);
        setText(doc, note, "voice", voice);
        measure.appendChild(note);
      }
      pos = item.start + item.length;
    }
  }
  for (const e of after) measure.appendChild(e);
}

function move(doc, tag, amount) {
  const el = doc.createElement(tag), d = doc.createElement("duration");
  d.textContent = String(amount);
  el.appendChild(d);
  return el;
}

function setText(doc, note, tag, value) {
  let el = kids(note, tag)[0];
  if (!el) {
    if (tag === "duration" && kids(note, "grace").length) return;
    el = doc.createElement(tag);
    // MusicXML order: duration after pitch/rest, voice after tie/duration.
    const anchor = tag === "duration"
      ? kids(note).find((c) => !["grace", "chord", "pitch", "rest", "unpitched", "cue"].includes(c.tagName))
      : kids(note).find((c) => !["grace", "chord", "pitch", "rest", "unpitched", "cue", "duration", "tie", "instrument", "footnote", "level"].includes(c.tagName));
    note.insertBefore(el, anchor ?? null);
  }
  el.textContent = String(value);
}
