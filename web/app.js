import { parseScore } from "./score.js";
import { Player, SOUNDS } from "./player.js";
import { Roll } from "./roll.js";
import { mergeScores } from "./merge.js";
import { repairTiming } from "./repair.js";
import { applyOctaveLines, KINDS } from "./ottava.js";
import { openImage, imageBytes, thumbnail, looksWide, edit, FULL } from "./photo.js";

const $ = (id) => document.getElementById(id);
const PLAY = "M7 4v16l14-8z", PAUSE = "M6 4h4v16H6zM14 4h4v16h-4z";
const player = new Player(refresh);
const roll = new Roll($("roll"), player);
let omr, osmd, engineReady = false, engineError = null, staff = "", clock = null, xml = null, nextId = 1;

// Pages in playing order. Each is recognised once; reordering or removing pages only
// joins the results again. Editing a page reads it again.
// { id, name, bitmap, rotate, crop, version, status: waiting|reading|done|error, xml, error, seconds, thumb }
const pages = [];
let reading = null; // { page, version, startedAt } while the recogniser works on a page

function setStatus(message, isError = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", isError);
  $("hint").textContent = player.score ? "" : message;
  $("hint").classList.toggle("error", isError);
}

const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function refresh() {
  const ready = !!player.score;
  for (const id of ["play", "stop", "seek", "view"]) $(id).disabled = !ready;
  $("play-icon").setAttribute("d", player.playing ? PAUSE : PLAY);
  $("play").setAttribute("aria-label", player.playing ? "Pause" : "Play");
  $("seek").value = ready ? (1000 * player.position) / player.score.length : 0;
  const spb = 60 / player.bpm;
  $("time").textContent = ready ? `${clockText(player.position * spb)} / ${clockText(player.score.length * spb)}` : "0:00 / 0:00";
}

// Everything heavy is fetched as soon as the page opens, not when a picture is chosen.
function startEngine() {
  omr = new Worker("omr-worker.js", { type: "module" });
  const ort = new Worker("ort-worker.js", { type: "module" });
  omr.onerror = ort.onerror = (e) => engineFailed("Could not start: " + (e.message || "a library failed to load, check your connection and reload the page"));
  omr.onmessage = ({ data }) => {
    if (data.type === "buffer") {
      const channel = new MessageChannel();
      ort.postMessage({ port: channel.port1, buffer: data.buffer }, [channel.port1]);
      omr.postMessage({ port: channel.port2 }, [channel.port2]);
    } else if (data.type === "stage") {
      if (!reading) setStatus(data.text);
    } else if (data.type === "ready") {
      engineReady = true;
      showProgress();
    } else if (data.type === "log") {
      console.log(data.text);
      const m = /Running TrOmr inference on staff image (\d+)/.exec(data.text);
      if (m) staff = `, staff ${Number(m[1]) + 1}`;
    } else if (data.type === "error" && data.id === undefined) {
      console.error(data.text);
      engineFailed("Could not start: " + data.text.trim().split("\n").pop());
    } else {
      finishPage(data);
    }
  };
  player.loadSamples().catch((e) => console.warn(e.message)); // retried when Play is pressed
}

function engineFailed(message) {
  engineError = message;
  reading = null;
  for (const p of pages) if (p.status !== "done") Object.assign(p, { status: "error", error: "Not read: the recogniser did not start." });
  renderPages();
  setStatus(message, true);
}

// --- Pages -------------------------------------------------------------------

async function addFiles(files) {
  const images = [...files].filter((f) => f.type.startsWith("image/") || /\.(hei[cf]|jpe?g|png|webp)$/i.test(f.name));
  if (!images.length) return;
  for (const file of images) {
    const page = { id: nextId++, name: file.name.replace(/\.[^.]+$/, ""), rotate: 0, crop: { ...FULL }, version: 0, status: "loading" };
    pages.push(page);
    renderPages();
    try {
      page.bitmap = await openImage(file);
      page.thumb = await thumbnail(page);
      if (page.status === "loading") page.status = "waiting";
    } catch (e) {
      Object.assign(page, { status: "error", error: e.message });
    }
    renderPages();
    readNext();
  }
}

async function readNext() {
  if (reading || engineError) return;
  const page = pages.find((p) => p.status === "waiting");
  if (!page) return showProgress();
  const job = (reading = { page, version: page.version, startedAt: Date.now() });
  page.status = "reading";
  staff = "";
  renderPages();
  clock ??= setInterval(showProgress, 1000);
  showProgress();
  try {
    const image = await imageBytes(page);
    omr.postMessage({ id: `${page.id}:${job.version}`, image }, [image]);
  } catch (e) {
    finishPage({ type: "error", id: `${page.id}:${job.version}`, text: e.message });
  }
}

function finishPage({ type, id, xml: pageXml, text }) {
  const job = reading;
  reading = null;
  const [pageId, version] = String(id).split(":").map(Number);
  const page = pages.find((p) => p.id === pageId);
  // Removed or edited while it was being read: drop the old result.
  if (page && page.version === version && job?.page === page) {
    page.seconds = Math.round((Date.now() - job.startedAt) / 1000);
    if (type === "done") Object.assign(page, { status: "done", xml: pageXml, error: null });
    else {
      console.error(text);
      Object.assign(page, { status: "error", error: "Could not read this page: " + text.trim().split("\n").pop() });
    }
    rebuild();
  }
  renderPages();
  readNext();
}

function showProgress() {
  if (engineError) return;
  const done = pages.filter((p) => p.status === "done").length;
  if (reading) {
    const n = pages.indexOf(reading.page) + 1, s = Math.round((Date.now() - reading.startedAt) / 1000);
    const waiting = engineReady ? "Reading" : "Finishing library downloads, then reading";
    setStatus(`${waiting} page ${n} of ${pages.length}… ${s} seconds${staff}`);
    const state = document.querySelector(`[data-id="${reading.page.id}"] .state`);
    if (state) state.textContent = `Reading… ${s} s${staff}`;
    return;
  }
  clearInterval(clock);
  clock = null;
  if (!pages.length) setStatus(engineReady ? "Ready. Add photos or scans of sheet music, one page each, in order." : "Loading…");
  else if (player.score) setStatus(`${done} of ${pages.length} page${pages.length > 1 ? "s" : ""} read: ${player.score.notes.length} notes.`);
  else setStatus("No page could be read. Try a sharper, straighter photo, or crop it to the music.", true);
}

function stateText(p) {
  if (p.status === "loading") return "Opening photo…";
  if (p.status === "waiting") return "Waiting to be read";
  if (p.status === "reading") return "Reading…";
  if (p.status === "error") return p.error;
  const tip = looksWide(p) ? " Wide photo: if it shows two pages, use Edit → Split in two." : "";
  return `Read in ${p.seconds} s.${tip}`;
}

function renderPages() {
  $("pages").replaceChildren(...pages.map((p, i) => {
    const li = document.createElement("li");
    li.className = "page";
    li.dataset.id = p.id;
    const tools = [
      ["↑", "Move up", i > 0, () => move(i, -1)],
      ["↓", "Move down", i < pages.length - 1, () => move(i, 1)],
      ["Edit", "Turn, crop or split this photo", !!p.bitmap, () => editPage(p)],
      ["✕", "Remove page", true, () => removePage(p)],
    ].map(([label, title, enabled, action]) => {
      const b = document.createElement("button");
      Object.assign(b, { textContent: label, title, disabled: !enabled, onclick: action });
      b.setAttribute("aria-label", `${title} ${i + 1}`);
      return b;
    });
    const meta = document.createElement("div");
    meta.className = "meta";
    const name = document.createElement("b");
    name.textContent = `${i + 1}. ${p.name}`;
    const group = document.createElement("span");
    group.className = "tools";
    group.append(...tools);
    meta.append(name, group);
    const state = document.createElement("div");
    state.className = `state ${p.status}`;
    state.textContent = stateText(p);
    if (p.thumb) {
      const img = document.createElement("img");
      Object.assign(img, { src: p.thumb, alt: `Page ${i + 1}`, title: "Edit this photo", onclick: () => p.bitmap && editPage(p) });
      li.append(img);
    }
    li.append(meta, state);
    return li;
  }));
  const title = pages[0]?.name.replace(/ \((left|right)\)$/, "");
  $("title").textContent = pages.length ? (pages.length === 1 ? title : `${title} (${pages.length} pages)`) : "No score yet";
  $("clear").disabled = !pages.length;
  showProgress();
}

function move(i, by) {
  [pages[i], pages[i + by]] = [pages[i + by], pages[i]];
  renderPages();
  rebuild();
}

function forget(page) {
  if (page.thumb) URL.revokeObjectURL(page.thumb);
}

function removePage(page) {
  forget(page);
  pages.splice(pages.indexOf(page), 1);
  if (!pages.some((p) => p.bitmap === page.bitmap)) page.bitmap?.close();
  renderPages();
  rebuild();
  readNext();
}

async function editPage(page) {
  const result = await edit(page);
  if (!result) return;
  const reread = async (p, crop) => {
    Object.assign(p, { rotate: result.rotate, crop, status: "waiting", xml: null, error: null, version: p.version + 1 });
    forget(p);
    p.thumb = await thumbnail(p);
  };
  if (result.split) {
    const second = { ...page, id: nextId++, name: `${page.name} (right)`, version: 0 };
    page.name = page.name.replace(/ \(right\)$/, "") + " (left)";
    await reread(page, result.split[0]);
    await reread(second, result.split[1]);
    pages.splice(pages.indexOf(page) + 1, 0, second);
  } else {
    await reread(page, result.crop);
  }
  renderPages();
  rebuild();
  readNext();
}

function clearAll() {
  for (const p of pages) forget(p);
  const bitmaps = new Set(pages.map((p) => p.bitmap));
  pages.length = 0;
  for (const b of bitmaps) b?.close();
  renderPages();
  rebuild();
}

// --- Octave lines ------------------------------------------------------------

// Remembered per score: the same picture is always read the same way, so the first
// page's MusicXML identifies the piece when it is opened again.
const octaves = { key: null, lines: [] };
let bars = 0;

function rememberOctaves(firstXml) {
  const key = firstXml ? `sheet2piano.octaves.${hash(firstXml)}` : null;
  if (key === octaves.key) return;
  octaves.key = key;
  octaves.lines = key ? JSON.parse(localStorage.getItem(key) ?? "[]") : [];
  renderOctaves();
}

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

function saveOctaves() {
  if (octaves.lines.length) localStorage.setItem(octaves.key, JSON.stringify(octaves.lines));
  else localStorage.removeItem(octaves.key);
  renderOctaves();
  rebuild();
}

function renderOctaves() {
  $("oct-list").replaceChildren(...octaves.lines.map((line, i) => {
    const li = document.createElement("li");
    const hand = line.staff === 1 ? "right hand" : "left hand";
    const bars = line.from === line.to ? `Bar ${line.from}` : `Bars ${line.from}–${line.to}`;
    li.textContent = `${bars}, ${hand}: ${line.kind}`;
    const remove = document.createElement("button");
    Object.assign(remove, { textContent: "✕", title: "Remove this line", onclick: () => { octaves.lines.splice(i, 1); saveOctaves(); } });
    remove.setAttribute("aria-label", `Remove ${li.textContent}`);
    li.append(remove);
    return li;
  }));
}

function addOctave() {
  const from = Math.round(Number($("oct-from").value)), to = Math.round(Number($("oct-to").value || from));
  const staff = Number($("oct-staff").value), kind = $("oct-kind").value;
  if (!(from >= 1 && to >= from && to <= bars)) {
    return setStatus(`Bars must be between 1 and ${bars}, the first not after the last.`, true);
  }
  const clash = octaves.lines.find((l) => l.staff === staff && l.from <= to && from <= l.to);
  if (clash) return setStatus(`Bars ${clash.from}–${clash.to} of that hand already have an octave line (${clash.kind}). Remove it first.`, true);
  octaves.lines.push({ from, to, staff, kind });
  octaves.lines.sort((a, b) => a.from - b.from || a.staff - b.staff);
  $("oct-from").value = $("oct-to").value = "";
  saveOctaves();
}

// --- Score -------------------------------------------------------------------

// Joins the pages read so far. Playback carries on from where it was.
let builds = 0;
async function rebuild() {
  const build = ++builds;
  const read = pages.filter((p) => p.status === "done").map((p) => p.xml);
  if (!pages.length) rememberOctaves(null);
  else if (pages[0].status === "done") rememberOctaves(pages[0].xml);
  // Bar numbers only match the printed ones once every page is in.
  const settled = !pages.some((p) => ["loading", "waiting", "reading"].includes(p.status));
  xml = read.length ? applyOctaveLines(mergeScores(read.map(repairTiming)), settled ? octaves.lines : []) : null;
  $("oct-add").disabled = !settled;
  bars = xml ? (xml.match(/<measure[\s>]/g)?.length ?? 0) / Math.max(1, xml.match(/<part[\s>]/g)?.length ?? 1) : 0;
  $("save").disabled = !xml;
  $("octaves").hidden = !xml;
  const wasPlaying = player.playing, at = player.current();
  if (!xml) {
    player.load(null);
    osmd = null;
    showSheet(false);
    $("sheet").replaceChildren();
    return showProgress();
  }
  let score;
  try {
    score = parseScore(xml);
  } catch (e) {
    console.error(e);
    return setStatus("Could not play the score: " + e.message, true);
  }
  const first = !player.score;
  player.load(score);
  if (first && score.tempo) setBpm(score.tempo);
  player.position = Math.min(at, score.length);
  refresh();
  if (wasPlaying) guarded(player.play());
  showProgress();
  try {
    const sheet = new opensheetmusicdisplay.OpenSheetMusicDisplay("sheet", { autoResize: true, autoBeam: true, drawTitle: false, drawPartNames: false });
    await sheet.load(xml);
    if (build !== builds) return; // a newer join is on its way
    $("sheet").replaceChildren();
    osmd = sheet;
    osmd.zoom = 0.8;
    if (!$("paper").hidden) osmd.render();
  } catch (e) {
    console.error(e);
    setStatus("Could not show the score: " + e.message, true);
  }
}

function saveXml() {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([xml], { type: "application/vnd.recordare.musicxml+xml" }));
  a.download = `${pages[0]?.name ?? "score"}.musicxml`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function showSheet(on) {
  $("paper").hidden = !on;
  $("view").setAttribute("aria-pressed", on);
  if (on) osmd?.render(); // needs a visible container to know its width
}

// --- Controls ----------------------------------------------------------------

const guarded = (p) => Promise.resolve(p).catch((e) => setStatus(e.message, true));
const toggle = () => (player.playing ? player.pause() : guarded(player.play()));

function setBpm(value) {
  const bpm = Math.min(240, Math.max(30, Math.round(value) || 100));
  $("bpm").value = bpm;
  guarded(player.setBpm(bpm));
}

$("file").onchange = () => {
  const files = [...$("file").files];
  $("file").value = ""; // allow choosing the same pictures again
  addFiles(files);
};
$("save").onclick = saveXml;
$("oct-kind").replaceChildren(...Object.entries(KINDS).map(([id, k]) => new Option(k.label, id)));
$("oct-add").onclick = addOctave;
for (const id of ["oct-from", "oct-to"]) $(id).onkeydown = (e) => e.key === "Enter" && addOctave();
$("clear").onclick = clearAll;
$("play").onclick = toggle;
$("stop").onclick = () => player.stop();
$("seek").oninput = () => guarded(player.seek((Number($("seek").value) / 1000) * player.score.length));
$("bpm").onchange = () => setBpm(Number($("bpm").value));
$("slower").onclick = () => setBpm(player.bpm - 2);
$("faster").onclick = () => setBpm(player.bpm + 2);
$("view").onclick = () => showSheet($("paper").hidden);
$("sound").replaceChildren(...SOUNDS.map((s) => new Option(s.label, s.id, false, s === player.sound)));
$("sound").onchange = async () => {
  const sound = SOUNDS.find((s) => s.id === $("sound").value);
  const needsDownload = !sound.synth && !player.banks.has(sound.id);
  $("sound").disabled = true;
  if (needsDownload) setStatus(`Loading the ${sound.label} sound…`);
  try {
    await player.setSound(sound.id);
    if (needsDownload) showProgress();
  } catch (e) {
    setStatus(e.message, true);
  } finally {
    $("sound").disabled = false;
  }
};
$("volume").value = player.volume;
$("volume").oninput = () => player.setVolume(Number($("volume").value));
$("reverb").setAttribute("aria-pressed", player.reverb);
$("reverb").onclick = () => {
  player.setReverb(!player.reverb);
  $("reverb").setAttribute("aria-pressed", player.reverb);
};
$("effects").onclick = () => {
  roll.effects = !roll.effects;
  $("effects").setAttribute("aria-pressed", roll.effects);
};
$("effects").setAttribute("aria-pressed", roll.effects);
document.onkeydown = (e) => {
  if (e.code !== "Space" || e.repeat || /^(INPUT|BUTTON)$/.test(e.target.tagName) || $("editor").open || !player.score) return;
  e.preventDefault();
  toggle();
};

// Photos can also be dropped on the window or pasted (e.g. from a phone link app).
let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer?.types.includes("Files");
document.ondragenter = (e) => { if (hasFiles(e)) { dragDepth++; $("drop").hidden = false; } };
document.ondragleave = (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; $("drop").hidden = true; } };
document.ondragover = (e) => { if (hasFiles(e)) e.preventDefault(); };
document.ondrop = (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $("drop").hidden = true;
  if (!$("file").disabled) addFiles(e.dataTransfer.files);
};
document.onpaste = (e) => {
  if (e.clipboardData?.files.length && !$("file").disabled) addFiles(e.clipboardData.files);
};

refresh();
renderPages();
if (self.crossOriginIsolated) {
  startEngine();
} else {
  setStatus("Open this page through serve.py (http://localhost:8000), not the HTML file directly.", true);
  $("file").disabled = true;
}
