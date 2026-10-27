// Whisper (base) on this computer, with transformers.js and ONNX Runtime on WebAssembly.
// The libraries ship inside the extension (vendor/, made by `npm run build`); only the model files
// (~75 MB) are downloaded from Hugging Face, once, and then kept in the browser's cache.
import { pipeline, env } from './vendor/transformers.min.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL('vendor/ort-wasm-simd-threaded.mjs', self.location).href,
  wasm: new URL('vendor/ort-wasm-simd-threaded.wasm', self.location).href,
};
env.backends.onnx.wasm.numThreads = 1;
// By default the engine's loader is re-imported from a temporary blob: address, which Chrome forbids
// in extensions ("no available backend found"). Load it straight from the extension's files instead.
env.useWasmCache = false;

const MODELS = ['onnx-community/whisper-base', 'Xenova/whisper-base'];
let transcriber = null;

async function load() {
  const files = {};
  let lastError;
  for (const model of MODELS) {
    try {
      transcriber = await pipeline('automatic-speech-recognition', model, {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: p => {
          if (p.status !== 'progress' || !p.total) return;
          files[p.file] = { loaded: p.loaded, total: p.total };
          const all = Object.values(files);
          postMessage({ type: 'progress', loaded: all.reduce((s, f) => s + f.loaded, 0), total: all.reduce((s, f) => s + f.total, 0) });
        },
      });
      return model;
    } catch (err) { lastError = err; }
  }
  throw lastError;
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      if (data.type === 'load') postMessage({ type: 'ready', model: await load() });
      else if (data.type === 'chunk') {
        const out = await transcriber(data.audio, { language: data.language || null, task: 'transcribe', chunk_length_s: 30 });
        postMessage({ type: 'text', seq: data.seq, text: String(out.text || '').trim() });
      }
    } catch (err) {
      postMessage({ type: 'error', seq: data.seq, during: data.type, message: err?.message || String(err) });
    }
  });
};
