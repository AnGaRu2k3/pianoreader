import { parseScore } from "./score.js";
import { Player } from "./player.js";
import { Roll } from "./roll.js";

const $ = (id) => document.getElementById(id);
const PLAY = "M7 4v16l14-8z", PAUSE = "M6 4h4v16H6zM14 4h4v16h-4z";
const player = new Player(refresh);
const roll = new Roll($("roll"), player);
let omr, osmd, startedAt, clock, engineReady = false, staff = "";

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
  omr.onerror = ort.onerror = (e) => fail("Could not start: " + (e.message || "a library failed to load, check your connection and reload the page"));
  omr.onmessage = ({ data }) => {
    if (data.type === "buffer") {
      const channel = new MessageChannel();
      ort.postMessage({ port: channel.port1, buffer: data.buffer }, [channel.port1]);
      omr.postMessage({ port: channel.port2 }, [channel.port2]);
    } else if (data.type === "stage") {
      if (!clock) setStatus(data.text);
    } else if (data.type === "ready") {
      engineReady = true;
      if (!clock) setStatus("Ready. Choose a sheet music image.");
    } else if (data.type === "log") {
      console.log(data.text);
      const m = /Running TrOmr inference on staff image (\d+)/.exec(data.text);
      if (m) staff = `, reading staff ${Number(m[1]) + 1}`;
    } else if (data.type === "error") {
      console.error(data.text);
      fail("Could not recognize the image: " + data.text.trim().split("\n").pop());
    } else {
      finish();
      showScore(data.xml);
    }
  };
  player.loadSamples().catch((e) => console.warn(e.message)); // retried when Play is pressed
}

function finish() {
  clearInterval(clock);
  clock = null;
  $("file").disabled = false;
}

function fail(message) {
  finish();
  setStatus(message, true);
}

async function showScore(xml) {
  try {
    const score = parseScore(xml);
    player.load(score);
    setStatus(`Done in ${Math.round((Date.now() - startedAt) / 1000)} seconds: ${score.notes.length} notes.`);
    osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay("sheet", { autoResize: true, autoBeam: true, drawTitle: false, drawPartNames: false });
    $("sheet").replaceChildren();
    await osmd.load(xml);
    osmd.zoom = 0.8;
    if (!$("paper").hidden) osmd.render();
  } catch (e) {
    console.error(e);
    setStatus("Could not show the score: " + e.message, true);
  }
}

function showSheet(on) {
  $("paper").hidden = !on;
  $("view").setAttribute("aria-pressed", on);
  if (on) osmd?.render(); // needs a visible container to know its width
}

$("file").onchange = async () => {
  const file = $("file").files[0];
  if (!file) return;
  player.load(null);
  osmd = null;
  showSheet(false);
  $("sheet").replaceChildren();
  $("title").textContent = file.name.replace(/\.[^.]+$/, "");
  $("photo").src = URL.createObjectURL(file);
  $("photo").hidden = false;
  $("file").disabled = true;
  startedAt = Date.now();
  staff = "";
  const show = () => setStatus(`${engineReady ? "Recognizing" : "Finishing library downloads, then recognizing"}… ${Math.round((Date.now() - startedAt) / 1000)} seconds${staff}`);
  clock = setInterval(show, 1000);
  show();
  const image = await file.arrayBuffer();
  $("file").value = ""; // allow choosing the same picture again
  omr.postMessage({ image }, [image]);
};

const guarded = (p) => Promise.resolve(p).catch((e) => setStatus(e.message, true));
const toggle = () => (player.playing ? player.pause() : guarded(player.play()));

function setBpm(value) {
  const bpm = Math.min(240, Math.max(30, Math.round(value) || 100));
  $("bpm").value = bpm;
  guarded(player.setBpm(bpm));
}

$("play").onclick = toggle;
$("stop").onclick = () => player.stop();
$("seek").oninput = () => guarded(player.seek((Number($("seek").value) / 1000) * player.score.length));
$("bpm").onchange = () => setBpm(Number($("bpm").value));
$("slower").onclick = () => setBpm(player.bpm - 2);
$("faster").onclick = () => setBpm(player.bpm + 2);
$("view").onclick = () => showSheet($("paper").hidden);
$("effects").onclick = () => {
  roll.effects = !roll.effects;
  $("effects").setAttribute("aria-pressed", roll.effects);
};
$("effects").setAttribute("aria-pressed", roll.effects);
document.onkeydown = (e) => {
  if (e.code !== "Space" || e.repeat || /^(INPUT|BUTTON)$/.test(e.target.tagName) || !player.score) return;
  e.preventDefault();
  toggle();
};

refresh();
if (self.crossOriginIsolated) {
  startEngine();
} else {
  setStatus("Open this page through serve.py (http://localhost:8000), not the HTML file directly.", true);
  $("file").disabled = true;
}
