// Meeting transcriber: runs OpenAI's Whisper (base) inside the browser with transformers.js on
// WebAssembly. Audio arrives from the CRM page in 30-second pieces and never leaves this computer.
// The model (~75 MB) is downloaded once from Hugging Face and then kept in the browser's cache.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0/dist/transformers.min.js';

env.allowLocalModels = false;   // models come from the Hugging Face hub, cached by the browser

const MODELS = ['onnx-community/whisper-base', 'Xenova/whisper-base'];   // same model, two publishers
let transcriber = null;

async function load() {
  const files = {};
  let lastError;
  for (const model of MODELS) {
    try {
      transcriber = await pipeline('automatic-speech-recognition', model, {
        device: 'wasm',
        dtype: 'q8',   // compact 8-bit files: about 75 MB for whisper-base
        progress_callback: p => {
          if (p.status !== 'progress' || !p.total) return;
          files[p.file] = { loaded: p.loaded, total: p.total };
          const all = Object.values(files);
          const loaded = all.reduce((s, f) => s + f.loaded, 0), total = all.reduce((s, f) => s + f.total, 0);
          postMessage({ type: 'progress', loaded, total });
        },
      });
      return model;
    } catch (err) { lastError = err; }
  }
  throw lastError;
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
