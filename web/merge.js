// Joins the MusicXML of several pages into one score, page after page.
// Part i of every page continues part i of the first. Measures are renumbered, and
// a key, time or clef that only repeats what was already in force is dropped where
// two pages meet, so the joined sheet does not show it again.

const kids = (el, tag) => [...el.children].filter((c) => c.tagName === tag);

export function mergeScores(xmls) {
  if (xmls.length === 1) return xmls[0];
  const docs = xmls.map((xml) => new DOMParser().parseFromString(xml, "application/xml"));
  const parts = docs.map((d) => kids(d.documentElement, "part"));
  const count = Math.max(...parts.map((p) => p.length));
  const base = docs[0], root = base.documentElement;

  const richest = docs[parts.findIndex((p) => p.length === count)];
  const partList = base.importNode(kids(richest.documentElement, "part-list")[0], true);
  kids(partList, "score-part").forEach((sp, i) => sp.setAttribute("id", `P${i + 1}`));
  root.replaceChild(partList, kids(root, "part-list")[0]);
  for (const p of parts[0]) root.removeChild(p);

  for (let i = 0; i < count; i++) {
    const part = base.createElement("part");
    part.setAttribute("id", `P${i + 1}`);
    const inForce = new Map();
    let number = 0;
    docs.forEach((doc, page) => {
      const source = parts[page][i];
      const measures = source ? kids(source, "measure") : [];
      const length = Math.max(...parts[page].map((p) => kids(p, "measure").length));
      for (let m = 0; m < length; m++) {
        const measure = measures[m] ? base.importNode(measures[m], true) : base.createElement("measure");
        measure.setAttribute("number", String(++number));
        if (page > 0) measure.removeAttribute("implicit"); // only the very first bar can be a pickup
        for (const attributes of kids(measure, "attributes")) {
          for (const el of [...attributes.children]) {
            if (!["key", "time", "clef"].includes(el.tagName)) continue;
            const id = `${el.tagName}/${el.getAttribute("number") ?? "1"}`, value = signature(el);
            if (page > 0 && m === 0 && inForce.get(id) === value) attributes.removeChild(el);
            inForce.set(id, value);
          }
        }
        part.appendChild(measure);
      }
    });
    root.appendChild(part);
  }
  return new XMLSerializer().serializeToString(base);
}

const signature = (el) => [...el.children].map((c) => `${c.tagName}=${c.textContent.trim()}`).join(";");
