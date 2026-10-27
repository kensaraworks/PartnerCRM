// Meeting transcriber: runs OpenAI's Whisper (base) inside the browser with transformers.js on
// WebAssembly. Audio arrives from the CRM page in 30-second pieces and never leaves this computer.
// The model (~75 MB) is downloaded once from Hugging Face and then kept in the browser's cache.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0/dist/transformers.min.js';

env.allowLocalModels = false;   // models come from the Hugging Face hub, cached by the browser

const MODELS = ['onnx-community/whisper-base', 'Xenova/whisper-base'];   // same model, two publishers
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
        return `${model} (${JSON.stringify(attempt.dtype)}, ${attempt.session_options.graphOptimizationLevel})`;
      } catch (err) {
        errors.push(err?.message || String(err));
        // A download problem won't be fixed by other settings: try the next publisher instead
        if (/fetch|network|404|Could not locate/i.test(errors[errors.length - 1])) break;
      }
    }
  }
  throw new Error(errors[errors.length - 1] || 'unknown error');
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
        const out = await transcriber(data.audio, { language: data.language || null, task: 'transcribe', chunk_length_s: 30 });
        postMessage({ type: 'text', seq: data.seq, text: String(out.text || '').trim() });
      }
    } catch (err) {
      postMessage({ type: 'error', seq: data.seq, during: data.type, message: err?.message || String(err) });
    }
  });
};
