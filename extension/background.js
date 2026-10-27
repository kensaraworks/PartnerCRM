// Partner CRM Recorder: background service worker.
// Starts and stops recordings (the audio work happens in offscreen.html), shows "REC" on the icon,
// and hands finished transcripts to the CRM tab, opening it if needed.

import './platforms.js';

const CRM_URLS = ['https://partner-crm-lac.vercel.app/*', 'http://localhost:4300/*'];
const CRM_HOME = 'https://partner-crm-lac.vercel.app/';

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Capture the meeting tab and the microphone, and transcribe them on this computer.',
  });
}

const toOffscreen = msg => chrome.runtime.sendMessage({ ...msg, target: 'offscreen' });

async function setBadge(on) {
  await chrome.action.setBadgeText({ text: on ? 'REC' : '' });
  if (on) await chrome.action.setBadgeBackgroundColor({ color: '#a3322b' });
}

/** Finished transcripts wait in storage until the CRM page confirms it received them. */
async function pending() { return (await chrome.storage.local.get('pending')).pending || []; }

async function deliver() {
  if (!(await pending()).length) return;
  const tabs = await chrome.tabs.query({ url: CRM_URLS });
  if (tabs.length) {
    const tab = tabs.find(t => t.active) || tabs[0];
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    chrome.tabs.sendMessage(tab.id, { type: 'deliver' }).catch(() => {});   // the page picks them up when ready otherwise
  } else {
    const { crmUrl } = await chrome.storage.local.get('crmUrl');
    await chrome.tabs.create({ url: `${crmUrl || CRM_HOME}#/schedule` });
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen') return false;
  (async () => {
    switch (msg.type) {
      case 'start': {
        // Called from the popup, which the person opened on the meeting tab
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || (!self.meetingPlatform(tab.url || '') && !msg.anyTab)) {
          return sendResponse({ ok: false, error: 'Open the meeting tab first (Google Meet, or Teams or Zoom in the browser), then click Record.' });
        }
        const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
        await ensureOffscreen();
        const res = await toOffscreen({ type: 'start', streamId, title: tab.title, url: tab.url, language: msg.language });
        if (res?.ok) await setBadge(true);
        return sendResponse(res || { ok: false, error: 'The recorder did not start.' });
      }
      case 'stop':
      case 'discard':
      case 'status':
      case 'language': {
        if (!(await chrome.offscreen.hasDocument())) return sendResponse({ status: 'idle' });
        return sendResponse(await toOffscreen({ type: msg.type, language: msg.language }));
      }
      case 'finished': {
        // From the offscreen document: the transcript is complete (or the recording was discarded)
        await setBadge(false);
        if (msg.transcript) {
          const list = await pending();
          list.push(msg.transcript);
          await chrome.storage.local.set({ pending: list });
          await deliver();
        }
        await chrome.offscreen.closeDocument().catch(() => {});
        return sendResponse({ ok: true });
      }
      case 'take-pending':   // from the CRM page bridge
        return sendResponse({ items: await pending() });
      case 'received': {
        await chrome.storage.local.set({ pending: (await pending()).filter(t => t.id !== msg.id) });
        return sendResponse({ ok: true });
      }
      case 'send-pending':   // popup: "Send to CRM" for transcripts not yet delivered
        await deliver();
        return sendResponse({ ok: true });
      case 'recover-draft': {   // a recording that was cut off (browser closed or crashed): send what was transcribed
        const { draft } = await chrome.storage.local.get('draft');
        if (draft?.text) {
          const list = await pending();
          list.push({ id: crypto.randomUUID(), startedAt: draft.at, minutes: Math.max(1, Math.round((Date.now() - draft.at) / 60000)), title: draft.title, url: draft.url, text: draft.text, recovered: true });
          await chrome.storage.local.set({ pending: list });
          await chrome.storage.local.remove('draft');
          await deliver();
        }
        return sendResponse({ ok: true });
      }
      case 'pending-count':
        return sendResponse({ count: (await pending()).length });
      default:
        return sendResponse({ ok: false });
    }
  })().catch(err => sendResponse({ ok: false, error: err.message }));
  return true;   // answer asynchronously
});
