// Offscreen document: captures the meeting tab's sound and the microphone, keeps the meeting audible,
// and transcribes 30-second pieces with Whisper in whisper-worker.js. Audio stays on this computer.

const CHUNK_S = 30;               // Whisper works on 30-second windows
const RATE = 16000;               // Whisper expects 16 kHz mono
const SILENCE_RMS = 0.004;        // quieter than this: nothing said (Whisper invents words on silence)

let rec = null;                   // the recording in progress
let worker = null;                // Whisper, loaded once and reused

const pad = n => String(n).padStart(2, '0');
const clock = s => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
const transcript = () => rec.parts.filter(Boolean).join('\n');
const rms = a => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / Math.max(1, a.length)); };

function resampleTo16k(input, fromRate) {
  if (fromRate === RATE) return input;
  const ratio = fromRate / RATE, out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio), b = Math.min(input.length, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += input[j];
    out[i] = s / Math.max(1, b - a);
  }
  return out;
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker('whisper-worker.js', { type: 'module' });
  worker.state = { ready: false, error: null, progress: null, queue: [] };
  worker.onmessage = ({ data: m }) => {
    const st = worker.state;
    if (m.type === 'progress') st.progress = m;
    if (m.type === 'ready') { st.ready = true; st.model = m.model; st.queue.splice(0).forEach(msg => worker.postMessage(msg, [msg.audio.buffer])); }
    if (m.type === 'text' && m.ms) st.avgMs = st.avgMs ? st.avgMs * 0.7 + m.ms * 0.3 : m.ms;   // recent speed, for "time left"
    if (m.type === 'error' && m.during === 'load') st.error = `Could not load Whisper: ${m.message}`;
    if (!rec) return;
    if (m.type === 'text') {
      rec.pending--;
      if (m.text) rec.parts[m.seq] = `[${clock(m.seq * CHUNK_S)}] ${m.text}`;
      chrome.storage.local.set({ draft: { at: rec.startedAt, title: rec.title, url: rec.url, text: transcript() } });
    }
    if (m.type === 'error' && m.during === 'chunk') rec.pending--;
    if (rec.stopping && (rec.pending <= 0 || st.error)) finish();
  };
  worker.postMessage({ type: 'load' });
  return worker;
}

async function start({ streamId, title, url, language }) {
  if (rec) return { ok: false, error: 'Already recording.' };
  const tab = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } } });
  let mic = null, micError = null;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    micError = 'Microphone not allowed: open the extension\'s "Allow microphone" page once (from the popup).';
  }

  const ctx = new AudioContext();
  const tabSource = ctx.createMediaStreamSource(tab);
  tabSource.connect(ctx.destination);           // capturing a tab mutes it; play it back so you still hear the meeting
  const mix = ctx.createGain();
  tabSource.connect(mix);
  if (mic) ctx.createMediaStreamSource(mic).connect(mix);
  await ctx.audioWorklet.addModule('tap-worklet.js');
  const node = new AudioWorkletNode(ctx, 'tap');
  mix.connect(node);

  rec = { ctx, tab, mic, title, url, language: language || null, startedAt: Date.now(), parts: [], seq: 0, pending: 0, buffers: [], buffered: 0, stopping: false, micError };
  node.port.onmessage = e => onSamples(e.data);
  tab.getAudioTracks()[0].addEventListener('ended', () => stop());   // the meeting tab was closed
  getWorker();
  return { ok: true, micError };
}

function onSamples(samples) {
  if (!rec || rec.stopping) return;
  rec.buffers.push(samples);
  rec.buffered += samples.length;
  if (rec.buffered >= CHUNK_S * rec.ctx.sampleRate) flush();
}

function flush() {
  if (!rec.buffered) return;
  const all = new Float32Array(rec.buffered);
  let o = 0;
  for (const b of rec.buffers) { all.set(b, o); o += b.length; }
  rec.buffers = []; rec.buffered = 0;
  const audio = resampleTo16k(all, rec.ctx.sampleRate);
  const seq = rec.seq++;
  if (audio.length < RATE || rms(audio) < SILENCE_RMS) return;
  rec.pending++;
  const w = getWorker();
  const msg = { type: 'chunk', seq, audio, language: rec.language };
  if (w.state.ready) w.postMessage(msg, [audio.buffer]); else w.state.queue.push(msg);
}

function stopCapture() {
  rec.tab.getTracks().forEach(t => t.stop());
  rec.mic?.getTracks().forEach(t => t.stop());
  rec.ctx.close();
}

function stop() {
  if (!rec || rec.stopping) return;
  flush();
  rec.stopping = true;
  stopCapture();
  if (rec.pending <= 0 || worker.state.error) finish();
}

async function finish() {
  const r = rec;
  rec = null;
  const text = r.parts.filter(Boolean).join('\n');
  const minutes = Math.max(1, Math.round((Date.now() - r.startedAt) / 60000));
  await chrome.storage.local.remove('draft');
  chrome.runtime.sendMessage({
    type: 'finished',
    transcript: text ? { id: crypto.randomUUID(), startedAt: r.startedAt, minutes, title: r.title, url: r.url, text } : null,
  });
}

function status() {
  const st = worker?.state || {};
  if (!rec) return { status: 'idle', error: st.error || null };
  return {
    status: rec.stopping ? 'finishing' : 'recording',
    elapsed: (Date.now() - rec.startedAt) / 1000,
    words: transcript().split(/\s+/).filter(Boolean).length,
    last: rec.parts.filter(Boolean).slice(-1)[0] || '',
    pending: rec.pending,
    secondsLeft: st.avgMs && rec.pending > 0 ? Math.round(rec.pending * st.avgMs / 1000) : null,
    model: st.model || null,
    ready: !!st.ready,
    progress: st.progress,
    error: st.error || rec.micError || null,
    title: rec.title,
    language: rec.language,
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen') return false;
  (async () => {
    if (msg.type === 'start') return sendResponse(await start(msg));
    if (msg.type === 'stop') { stop(); return sendResponse(status()); }
    if (msg.type === 'discard') {
      if (rec) { rec.stopping = true; stopCapture(); rec = null; }
      await chrome.storage.local.remove('draft');
      chrome.runtime.sendMessage({ type: 'finished', transcript: null });
      return sendResponse({ status: 'idle' });
    }
    if (msg.type === 'language') { if (rec) rec.language = msg.language || null; return sendResponse(status()); }
    return sendResponse(status());
  })().catch(err => sendResponse({ ok: false, error: err.message }));
  return true;
});
