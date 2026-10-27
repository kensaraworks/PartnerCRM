// Whisper (base) on this computer, with transformers.js and ONNX Runtime on WebAssembly.
// The libraries ship inside the extension (vendor/, made by `npm run build`); only the model files
// (~75 MB) are downloaded from Hugging Face, once, and then kept in the browser's cache.
import { pipeline, env } from './vendor/transformers.min.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL('vendor/ort-wasm-simd-threaded.mjs', self.location).href,
  wasm: new URL('vendor/ort-wasm-simd-threaded.wasm', self.location).href,
};
// Use several CPU cores: possible because the extension's pages are cross-origin isolated (manifest)
const THREADS = self.crossOriginIsolated ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) : 1;
env.backends.onnx.wasm.numThreads = THREADS;
// By default the engine's loader is re-imported from a temporary blob: address, which Chrome forbids
// in extensions ("no available backend found"). Load it straight from the extension's files instead.
env.useWasmCache = false;

const MODELS = ['onnx-community/whisper-base', 'Xenova/whisper-base'];
let transcriber = null;

// Ways to load Whisper base, tried in order until one works (the first that works is kept):
// the compact 8-bit files hit a bug in this ONNX Runtime's "extended" graph optimisations
// ("TransposeDQWeightsForMatMulNBits Missing required scale"), so optimise at the "basic" level instead;
// failing that, no optimisations; last, a full-size decoder (bigger one-time download).
const ATTEMPTS = [
  { dtype: 'q8', session_options: { graphOptimizationLevel: 'basic' } },
  { dtype: 'q8', session_options: { graphOptimizationLevel: 'disabled' } },
  { dtype: { encoder_model: 'q8', decoder_model_merged: 'fp32' }, session_options: { graphOptimizationLevel: 'basic' } },
];

async function load() {
  const files = {};
  const errors = [];
  for (const model of MODELS) {
    for (const attempt of ATTEMPTS) {
      try {
        transcriber = await pipeline('automatic-speech-recognition', model, {
          device: 'wasm',
          ...attempt,
          progress_callback: p => {
            if (p.status !== 'progress' || !p.total) return;
            files[p.file] = { loaded: p.loaded, total: p.total };
            const all = Object.values(files);
            postMessage({ type: 'progress', loaded: all.reduce((s, f) => s + f.loaded, 0), total: all.reduce((s, f) => s + f.total, 0) });
          },
        });
        return `Whisper base · ${THREADS} CPU core${THREADS > 1 ? 's' : ''}${attempt.dtype === 'q8' ? '' : ' · full-size decoder'}`;
      } catch (err) {
        errors.push(err?.message || String(err));
        // A download problem won't be fixed by other settings: try the next publisher instead
        if (/fetch|network|404|Could not locate/i.test(errors[errors.length - 1])) break;
      }
    }
  }
  throw new Error(errors[errors.length - 1] || 'unknown error');
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      if (data.type === 'load') postMessage({ type: 'ready', model: await load() });
      else if (data.type === 'chunk') {
        const t0 = performance.now();
        const out = await transcriber(data.audio, { language: data.language || null, task: 'transcribe', chunk_length_s: 30 });
        postMessage({ type: 'text', seq: data.seq, text: String(out.text || '').trim(), ms: performance.now() - t0 });
      }
    } catch (err) {
      postMessage({ type: 'error', seq: data.seq, during: data.type, message: err?.message || String(err) });
    }
  });
};
