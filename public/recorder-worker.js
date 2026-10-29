// Meeting transcriber: runs OpenAI's Whisper (base) inside the browser with transformers.js on
// WebAssembly. Audio arrives from the CRM page in 30-second pieces and never leaves this computer.
// The model (~75 MB) is downloaded once from Hugging Face and then kept in the browser's cache.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0/dist/transformers.min.js';

env.allowLocalModels = false;   // models come from the Hugging Face hub, cached by the browser

const MODELS = ['onnx-community/whisper-base', 'Xenova/whisper-base'];   // same model, two publishers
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
        errors.push(err?.message || String(err));
        // A download problem won't be fixed by other settings: try the next publisher instead
        if (/Could not locate|404|network|Failed to fetch$/i.test(errors[errors.length - 1])) break;
      }
    }
  }
  throw new Error(errors[errors.length - 1] || 'unknown error');
}

async function transcribe(data) {
  return transcriber(data.audio, { language: data.language || null, task: 'transcribe', chunk_length_s: 30 });
}

// Messages are handled one at a time, so pieces are transcribed in order
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      if (data.type === 'load') {
        const model = await load();
        postMessage({ type: 'ready', model });
      } else if (data.type === 'chunk') {
        if (!transcriber) throw new Error('The transcriber is not loaded');
        let out;
        try { out = await transcribe(data); }
        catch (err) {
          if (!usingGpu) throw err;
          postMessage({ type: 'ready', model: await load({ cpuOnly: true }) });   // graphics chip failed: switch to the CPU
          out = await transcribe(data);
        }
        postMessage({ type: 'text', seq: data.seq, text: String(out.text || '').trim() });
      }
    } catch (err) {
      postMessage({ type: 'error', seq: data.seq, during: data.type, message: err?.message || String(err) });
    }
  });
};
