// Puts Whisper's runtime into extension/vendor/. Chrome extensions may not load code from the internet,
// so transformers.js and the ONNX Runtime WebAssembly files must ship inside the extension.
// Run once (and after updates):  node build.js
// It downloads the three exact files (~24 MB) from jsDelivr; no `npm install` needed.
const fs = require('fs');
const path = require('path');

const TRANSFORMERS = '4.2.0';
const ORT = '1.26.0-dev.20260416-b7804b056c';   // the ONNX Runtime build transformers.js 4.2.0 was made with
const FILES = [
  { name: 'transformers.min.js', pkg: '@huggingface/transformers', version: TRANSFORMERS },
  // The "asyncify" build runs on both the CPU (WebAssembly) and the graphics chip (WebGPU)
  { name: 'ort-wasm-simd-threaded.asyncify.mjs', pkg: 'onnxruntime-web', version: ORT },
  { name: 'ort-wasm-simd-threaded.asyncify.wasm', pkg: 'onnxruntime-web', version: ORT },
];

(async () => {
  const vendor = path.join(__dirname, 'vendor');
  fs.mkdirSync(vendor, { recursive: true });
  for (const f of FILES) {
    const dest = path.join(vendor, f.name);
    const local = path.join(__dirname, 'node_modules', f.pkg, 'dist', f.name);   // if node_modules happens to exist
    if (fs.existsSync(local)) fs.copyFileSync(local, dest);
    else {
      const url = `https://cdn.jsdelivr.net/npm/${f.pkg}@${f.version}/dist/${f.name}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
      fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    }
    console.log(`vendor/${f.name}  ${(fs.statSync(dest).size / 1e6).toFixed(1)} MB`);
  }
  console.log('Done. In Chrome: Extensions → Developer mode → Load unpacked → choose this "extension" folder (or press Reload on it).');
})().catch(err => { console.error(err.message); process.exit(1); });
