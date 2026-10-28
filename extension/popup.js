// Popup: Record this meeting tab (Meet, or Teams/Zoom in the browser), see progress, Stop & log, Discard.
const $ = s => document.querySelector(s);
const send = msg => chrome.runtime.sendMessage(msg);
const pad = n => String(n).padStart(2, '0');
const clock = s => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let timer = null;
// "· 3 pieces left, about 1 min": transcription runs behind the call; this is what's still queued
const backlog = st => !st.pending ? '' : ` · ${st.pending} piece${st.pending > 1 ? 's' : ''} left${st.secondsLeft ? `, about ${st.secondsLeft < 60 ? `${st.secondsLeft} s` : `${Math.ceil(st.secondsLeft / 60)} min`}` : ''}`;

async function micAllowed() {
  try { return (await navigator.permissions.query({ name: 'microphone' })).state === 'granted'; } catch { return false; }
}

async function draw() {
  const st = await send({ type: 'status' });
  const { draft } = await chrome.storage.local.get('draft');
  const { count } = await send({ type: 'pending-count' });
  const main = $('#main');

  if (st.status === 'recording' || st.status === 'finishing') {
    const loading = !st.ready && !st.error
      ? (st.progress?.total ? `${st.progress.downloading ? 'Downloading Whisper (first time only)' : 'Loading Whisper'}: ${Math.round(100 * st.progress.loaded / st.progress.total)}%` : 'Getting Whisper ready…') : '';
    main.innerHTML = `
      <div class="timer">${st.status === 'recording' ? '<span class="dot"></span>' : ''}${st.status === 'recording' ? `Recording ${clock(st.elapsed)}` : 'Finishing the transcript…'}</div>
      <p class="muted">${esc(st.title || '')}</p>
      ${st.error ? `<p class="error">${esc(st.error)}</p>` : ''}
      <p class="muted">${esc(loading || `${st.words} words${backlog(st)}`)}</p>
      ${st.model ? `<p class="muted small">${esc(st.model)}</p>` : ''}
      ${st.last ? `<div class="last">${esc(st.last.slice(-200))}</div>` : ''}
      ${st.status === 'recording' ? `
        <select id="lang" aria-label="Language spoken"><option value="">Language: auto</option><option value="english">English</option><option value="hindi">Hindi</option></select>
        <div class="row"><button class="primary" id="stop">Stop &amp; log</button><button id="discard">Discard</button></div>` : ''}`;
    if ($('#lang')) { $('#lang').value = st.language || ''; $('#lang').onchange = e => send({ type: 'language', language: e.target.value }); }
    if ($('#stop')) $('#stop').onclick = async () => { await send({ type: 'stop' }); draw(); };
    if ($('#discard')) $('#discard').onclick = async () => { if (confirm('Discard this recording?')) { await send({ type: 'discard' }); draw(); } };
    clearTimeout(timer); timer = setTimeout(draw, 1000);
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const platform = self.meetingPlatform(tab?.url || '');                 // only used to name the call
  const capturable = /^(https?|file):/.test(tab?.url || '') || !tab?.url;   // Chrome blocks chrome:// and the Web Store
  const mic = await micAllowed();
  main.innerHTML = `
    ${count ? `<p>${count} transcript${count > 1 ? 's' : ''} waiting for the CRM. <a href="#" id="send">Send to CRM</a></p>` : ''}
    ${draft?.text ? `<p class="error">A recording was interrupted. <a href="#" id="recover">Send what was transcribed</a></p>` : ''}
    ${st.error ? `<p class="error">${esc(st.error)}</p>` : ''}
    ${!mic ? '<p class="muted">Your microphone isn\'t allowed yet, so only the others would be transcribed. <a href="#" id="allow">Allow microphone</a> (once)</p>' : ''}
    ${capturable ? `
      <p class="muted">Records ${platform ? `this ${esc(platform)} tab` : 'this tab\'s sound'} and your microphone, and transcribes them on this computer. Tell the others you're taking AI notes.</p>
      <button class="rec" id="start">● Record ${platform ? 'this meeting' : 'this tab'}</button>
      ${platform ? '' : '<p class="muted">Tip: click this icon on the meeting\'s own tab. For the Teams or Zoom desktop apps, use ● Record in the CRM.</p>'}`
    : '<p class="muted">Chrome doesn\'t let extensions record its own pages. Click this icon on the meeting\'s tab.</p>'}`;
  if ($('#send')) $('#send').onclick = e => { e.preventDefault(); send({ type: 'send-pending' }); };
  if ($('#recover')) $('#recover').onclick = async e => { e.preventDefault(); await send({ type: 'recover-draft' }); draw(); };
  if ($('#allow')) $('#allow').onclick = e => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') }); };
  const startWith = (btn, extra) => btn && (btn.onclick = async () => {
    btn.disabled = true;
    const res = await send({ type: 'start', ...extra });
    if (!res?.ok) { btn.disabled = false; alert(res?.error || 'Could not start recording.'); }
    draw();
  });
  startWith($('#start'), {});
}

draw();
