// Runs the ONNX models. The Python worker blocks on `control` while waiting, so
// every reply goes through shared memory, in chunks when it does not fit.
import * as gpuOrt from "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.min.mjs";
import * as cpuOrt from "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.min.mjs";

for (const ort of [gpuOrt, cpuOrt]) {
  ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
  // More than 4 is barely faster, and when another program is busy 8 was about 5x slower.
  ort.env.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency || 4);
}

const ARRAYS = { float32: Float32Array, int64: BigInt64Array };
const sessions = [];
let control, shared, pending, offset;

self.onmessage = ({ data: { port, buffer } }) => {
  control = new Int32Array(buffer, 0, 4); // [ready flag, total bytes, failed]
  shared = new Uint8Array(buffer, 16);
  port.onmessage = async ({ data: msg }) => {
    if (msg.op === "more") return sendChunk();
    try {
      const { header, payload } = await (msg.op === "create" ? create(msg) : run(msg));
      reply(header, payload, 0);
    } catch (e) {
      reply({ error: String(e?.message ?? e) }, [], 1);
    }
  };
};

async function create({ url }) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Không tải được ${url} (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Image models: GPU (segmentation measured 6 s -> 1.3 s per page). Decoder: CPU, its
  // hundreds of small steps were about 6x slower on the GPU, and the CPU-only build is faster.
  const decoder = url.includes("decoder");
  const ort = decoder ? cpuOrt : gpuOrt;
  const useGpu = !decoder && (await navigator.gpu?.requestAdapter().catch(() => null));
  let session;
  try {
    session = await ort.InferenceSession.create(bytes, { executionProviders: [useGpu ? "webgpu" : "wasm"] });
  } catch (e) {
    if (!useGpu) throw e;
    console.warn("WebGPU không dùng được, chuyển sang CPU:", e.message);
    session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
  }
  sessions.push({ session, ort });
  return {
    header: { id: sessions.length - 1, inputs: session.inputNames, outputs: session.outputNames },
    payload: [],
  };
}

async function run({ session: id, inputs, buffers, outputs }) {
  const { session, ort } = sessions[id];
  const feeds = {};
  inputs.forEach(({ name, dtype, dims }, i) => {
    const copy = buffers[i].slice().buffer; // aligned for BigInt64Array
    feeds[name] = new ort.Tensor(dtype, new ARRAYS[dtype](copy), dims);
  });
  const result = await session.run(feeds, outputs);
  const header = [], payload = [];
  for (const name of outputs) {
    const t = result[name];
    payload.push(new Uint8Array(t.data.buffer, t.data.byteOffset, t.data.byteLength));
    header.push({ dtype: t.type, dims: t.dims, bytes: t.data.byteLength });
  }
  return { header, payload };
}

function reply(header, payload, failed) {
  const head = new TextEncoder().encode(JSON.stringify(header));
  pending = new Uint8Array(4 + head.length + payload.reduce((n, p) => n + p.length, 0));
  new DataView(pending.buffer).setUint32(0, head.length, true);
  pending.set(head, 4);
  let at = 4 + head.length;
  for (const p of payload) { pending.set(p, at); at += p.length; }
  offset = 0;
  control[1] = pending.length;
  control[2] = failed;
  sendChunk();
}

function sendChunk() {
  const part = pending.subarray(offset, offset + shared.length);
  shared.set(part);
  offset += part.length;
  Atomics.store(control, 0, 1);
  Atomics.notify(control, 0);
}
