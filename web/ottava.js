// Octave lines (8va, 8vb, 15ma, 15mb), which the recogniser does not read.
// The user names the bars and the hand; this raises or lowers those notes and writes
// a real MusicXML <octave-shift>, so playback, the drawn sheet (with its 8va bracket)
// and the saved file all agree. MusicXML keeps sounding pitch in the notes: an 8va
// line is an octave-shift "down" over notes that are an octave higher.

export const KINDS = {
  "8va": { octaves: 1, label: "8va: an octave higher" },
  "8vb": { octaves: -1, label: "8vb: an octave lower" },
  "15ma": { octaves: 2, label: "15ma: two octaves higher" },
  "15mb": { octaves: -2, label: "15mb: two octaves lower" },
};

const kids = (el, tag) => [...el.children].filter((c) => c.tagName === tag);

// lines: [{ from, to, staff, kind }] with bars counted from 1 as in the joined score.
export function applyOctaveLines(xml, lines) {
  if (!lines.length) return xml;
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  for (const part of kids(doc.documentElement, "part")) {
    const measures = kids(part, "measure");
    lines.forEach((line, i) => {
      const { octaves } = KINDS[line.kind];
      const span = measures.slice(line.from - 1, line.to);
      let moved = 0;
      for (const measure of span) {
        for (const note of kids(measure, "note")) {
          const pitch = kids(note, "pitch")[0];
          if (!pitch || staffOf(note) !== line.staff) continue;
          const octave = kids(pitch, "octave")[0];
          if (!octave) continue;
          octave.textContent = String(Number(octave.textContent) + octaves);
          moved++;
        }
      }
      if (!moved) return; // this part has nothing on that staff there
      const size = String(Math.abs(octaves) * 7 + 1);
      const start = shift(doc, octaves > 0 ? "down" : "up", size, i + 1, line.staff);
      const first = span[0];
      const after = [...first.children].find((c) => !["attributes", "print"].includes(c.tagName));
      first.insertBefore(start, after ?? null);
      const last = span.at(-1);
      last.appendChild(shift(doc, "stop", size, i + 1, line.staff, endOf(last)));
    });
  }
  return new XMLSerializer().serializeToString(doc);
}

const staffOf = (note) => Number(kids(note, "staff")[0]?.textContent ?? 1);

function shift(doc, type, size, number, staff, offset = null) {
  const direction = doc.createElement("direction");
  direction.setAttribute("placement", type === "down" || (type === "stop" && staff === 1) ? "above" : "below");
  const directionType = doc.createElement("direction-type");
  const el = doc.createElement("octave-shift");
  el.setAttribute("type", type);
  el.setAttribute("size", size);
  el.setAttribute("number", String(number));
  directionType.appendChild(el);
  direction.appendChild(directionType);
  if (offset) direction.appendChild(offset);
  const s = doc.createElement("staff");
  s.textContent = String(staff);
  direction.appendChild(s);
  return direction;
}

// A direction added at the end of a bar sits wherever the last voice left off; move
// it forward to the bar's end so the bracket covers the whole bar.
function endOf(measure) {
  let pos = 0, end = 0; // in the bar's own divisions, as <offset> wants
  for (const e of measure.children) {
    const d = Number(kids(e, "duration")[0]?.textContent ?? 0);
    if (e.tagName === "backup") pos -= d;
    else if (e.tagName === "forward") pos += d;
    else if (e.tagName === "note" && !kids(e, "chord").length && !kids(e, "grace").length) pos += d;
    end = Math.max(end, pos);
  }
  if (end <= pos) return null;
  const offset = measure.ownerDocument.createElement("offset");
  offset.textContent = String(end - pos);
  return offset;
}
