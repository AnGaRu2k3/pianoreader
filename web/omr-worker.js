// Runs homr's unmodified Python code in the browser through Pyodide.
import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

const CHUNK = 8 * 1024 * 1024;
const buffer = new SharedArrayBuffer(16 + CHUNK);
const control = new Int32Array(buffer, 0, 4);
const shared = new Uint8Array(buffer, 16);
let port, ready;

// Blocking call into ort-worker.js; returns the reply bytes.
self.ortCall = (json, buffers) => {
  const exchange = (msg) => {
    Atomics.store(control, 0, 0);
    port.postMessage(msg);
    Atomics.wait(control, 0, 0);
  };
  exchange({ ...JSON.parse(json), buffers });
  const total = control[1], failed = control[2];
  const out = new Uint8Array(total);
  for (let at = 0; ; ) {
    const n = Math.min(CHUNK, total - at);
    out.set(shared.subarray(0, n), at);
    at += n;
    if (at >= total) break;
    exchange({ op: "more" });
  }
  if (failed) throw new Error(new TextDecoder().decode(out.subarray(4)));
  return out;
};

const stage = (text) => self.postMessage({ type: "stage", text });
const log = (text) => self.postMessage({ type: "log", text });

async function boot() {
  stage("Loading Python…");
  const py = await loadPyodide({ stdout: log, stderr: log });
  stage("Loading image libraries…");
  await py.loadPackage(["numpy", "opencv-python", "pillow", "typing-extensions"]);
  const get = async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.arrayBuffer();
  };
  py.unpackArchive(await get("vendor/homr.zip"), "zip", { extractDir: "/app" });
  py.FS.writeFile("/app/onnxruntime.py", new Uint8Array(await get("ort_shim.py")));
  py.FS.writeFile("/app/decoder_patch.py", new Uint8Array(await get("decoder_patch.py")));
  py.runPython(`
import sys, types
sys.path.insert(0, "/app")
# Only used for titles, PDF input and model download, none of which run here.
for name, attr in (("rapidocr", "RapidOCR"), ("pypdfium2", None), ("requests", None)):
    module = types.ModuleType(name)
    if attr:
        setattr(module, attr, None)
    sys.modules[name] = module

from homr.main import ProcessingConfig, process_image
from homr.music_xml_generator import XmlGeneratorArguments

def recognise(path):
    config = ProcessingConfig(
        enable_debug=False, enable_cache=False, write_staff_positions=False,
        read_staff_positions=False, selected_staff=-1, transformer_use_gpu=False,
        segnet_use_gpu=False, coreml_encoder=False, title_detection=False)
    with open(process_image(path, config, XmlGeneratorArguments(False, None, None)), encoding="utf-8") as f:
        return f.read()

def load_segmentation():
    from homr.segmentation import inference_segnet
    inference_segnet._segnet_inference = inference_segnet.Segnet(False)

def load_transformer():
    from homr import staff_parsing_tromr
    from homr.transformer.configs import Config
    from homr.transformer.staff2score import Staff2Score
    config = Config()
    config.use_gpu_inference = False
    import decoder_patch
    decoder_patch.install(config)
    staff_parsing_tromr.inference = Staff2Score(config)
`);
  stage("Loading the symbol segmentation model…");
  py.runPython("load_segmentation()");
  stage("Loading the note reading model…");
  py.runPython("load_transformer()");
  self.postMessage({ type: "ready" });
  return py;
}

self.onmessage = async ({ data }) => {
  if (data.port) {
    port = data.port;
    ready = boot();
    ready.catch((e) => self.postMessage({ type: "error", text: String(e?.message ?? e) }));
    return;
  }
  const { id } = data; // which page, echoed back so several can be queued
  try {
    const py = await ready;
    py.FS.writeFile("/tmp/input.png", new Uint8Array(data.image)); // cv2 detects the real format
    const recognise = py.globals.get("recognise");
    const xml = recognise("/tmp/input.png");
    recognise.destroy();
    self.postMessage({ type: "done", id, xml });
  } catch (e) {
    self.postMessage({ type: "error", id, text: String(e?.message ?? e) });
  }
};

self.postMessage({ type: "buffer", buffer });
