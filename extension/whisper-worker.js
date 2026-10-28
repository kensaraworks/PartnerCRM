// Whisper (base) on this computer, with transformers.js and ONNX Runtime on WebAssembly.
// The libraries ship inside the extension (vendor/, made by `npm run build`); only the model files
// (~75 MB) are downloaded from Hugging Face, once, and then kept in the browser's cache.
import { pipeline, env } from './vendor/transformers.min.js';

env.allowLocalModels = false;

// The engine files `node build.js` puts in vendor/. The "asyncify" build also drives the graphics chip;
// older installs only have the plain (CPU) build, which still works, just slower.
const vendorUrl = name => new URL(`vendor/${name}`, self.location).href;
const exists = async name => { try { return (await fetch(vendorUrl(name), { method: 'HEAD' })).ok; } catch { return false; } };
// Checked when Whisper is first loaded (not at start-up, so no message from the recorder is missed)
const findEngine = async () => {
  for (const [flavour, gpu] of [['asyncify.', true], ['', false]]) {
    const mjs = `ort-wasm-simd-threaded.${flavour}mjs`, wasm = `ort-wasm-simd-threaded.${flavour}wasm`;
    if (await exists(mjs) && await exists(wasm)) return { gpu, paths: { mjs: vendorUrl(mjs), wasm: vendorUrl(wasm) } };
  }
  return null;
};
const MISSING = 'The extension\'s engine files are missing. In the extension folder run "node build.js", then press Reload on the extension in chrome://extensions.';
// Several CPU cores need cross-origin isolation, but Chrome then refuses to hand tab audio to the
// extension ("Error starting tab capture"), so the extension isn't isolated and this stays at 1
const THREADS = self.crossOriginIsolated ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) : 1;
env.backends.onnx.wasm.numThreads = THREADS;
// By default the engine's loader is re-imported from a temporary blob: address, which Chrome forbids
// in extensions ("no available backend found"). Load it straight from the extension's files instead.
env.useWasmCache = false;

const MODELS = ['onnx-community/whisper-base', 'Xenova/whisper-base'];
let transcriber = null;

// Ways to load Whisper base, tried in order until one works (the first that works is kept).
// The graphics chip (WebGPU) is several times faster than the CPU, so it's tried first when the computer has one.
// On the CPU, the compact 8-bit files hit a bug in this ONNX Runtime's "extended" graph optimisations
// ("TransposeDQWeightsForMatMulNBits Missing required scale"), so optimise at the "basic" level instead;
// failing that, no optimisations; last, a full-size decoder (bigger one-time download).
const GPU_ATTEMPTS = [
  { device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, label: 'graphics chip (WebGPU)' },
];
const CPU_ATTEMPTS = [
  { device: 'wasm', dtype: 'q8', session_options: { graphOptimizationLevel: 'basic' }, label: 'CPU' },
  { device: 'wasm', dtype: 'q8', session_options: { graphOptimizationLevel: 'disabled' }, label: 'CPU' },
  { device: 'wasm', dtype: { encoder_model: 'q8', decoder_model_merged: 'fp32' }, session_options: { graphOptimizationLevel: 'basic' }, label: 'CPU, full-size decoder' },
];
let usingGpu = false;

async function hasGpu() {
  try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch { return false; }
}

// The library reports progress while reading files from the browser's cache too, so check which files
// really come from the internet: only those make it a download (the first time, or after Chrome cleared its storage)
const cached = {};
function checkCached(model, file) {
  const key = `${model}/${file}`;
  if (key in cached || typeof caches === 'undefined') return;
  cached[key] = null;
  caches.open(env.cacheKey || 'transformers-cache')
    .then(c => c.match(`${env.remoteHost.replace(/\/$/, "")}/${env.remotePathTemplate.replace("{model}", model).replace("{revision}", "main")}${file}`))
    .then(hit => { cached[key] = !!hit; }, () => { cached[key] = null; });
}

async function load({ cpuOnly = false } = {}) {
  const engine = await findEngine();
  if (!engine) throw new Error(MISSING);
  env.backends.onnx.wasm.wasmPaths = engine.paths;
  if (!engine.gpu) cpuOnly = true;
  const files = {};
  const errors = [];
  const attempts = !cpuOnly && await hasGpu() ? [...GPU_ATTEMPTS, ...CPU_ATTEMPTS] : CPU_ATTEMPTS;
  for (const model of MODELS) {
    for (const { label, ...attempt } of attempts) {
      try {
        transcriber = await pipeline('automatic-speech-recognition', model, {
          ...attempt,
          progress_callback: p => {
            if (p.status === 'initiate') checkCached(model, p.file);
            if (p.status !== 'progress' || !p.total) return;
            files[p.file] = { loaded: p.loaded, total: p.total };
            const all = Object.values(files);
            postMessage({ type: 'progress', loaded: all.reduce((s, f) => s + f.loaded, 0), total: all.reduce((s, f) => s + f.total, 0),
              downloading: Object.keys(files).some(f => cached[`${model}/${f}`] === false) });
          },
        });
        usingGpu = attempt.device === 'webgpu';
        return `Whisper base · ${label}`;
      } catch (err) {
        const message = err?.message || String(err);
        // The engine's own files failed to load: other settings won't help
        if (/dynamically imported module|no available backend/i.test(message) && attempt.device === 'wasm') throw new Error(`${MISSING} (${message})`);
        errors.push(message);
        // A model download problem won't be fixed by other settings: try the next publisher instead
        if (/Could not locate|404|network|Failed to fetch$/i.test(message)) break;
      }
    }
  }
  throw new Error(errors[errors.length - 1] || 'unknown error');
}

async function transcribe(data) {
  return transcriber(data.audio, { language: data.language || null, task: 'transcribe', chunk_length_s: 30 });
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      if (data.type === 'load') postMessage({ type: 'ready', model: await load() });
      else if (data.type === 'chunk') {
        const t0 = performance.now();
        let out;
        try { out = await transcribe(data); }
        catch (err) {
          if (!usingGpu) throw err;
          postMessage({ type: 'ready', model: await load({ cpuOnly: true }) });   // graphics chip failed: switch to the CPU
          out = await transcribe(data);
        }
        postMessage({ type: 'text', seq: data.seq, text: String(out.text || '').trim(), ms: performance.now() - t0 });
      }
    } catch (err) {
      postMessage({ type: 'error', seq: data.seq, during: data.type, message: err?.message || String(err) });
    }
  });
};
