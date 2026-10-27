// Runs on the Partner CRM site: passes finished transcripts from the extension to the CRM page.
// The page says "ready" once someone is signed in, and "received" for each transcript it has opened.
const send = msg => chrome.runtime.sendMessage(msg).catch(() => null);

async function handOver() {
  const res = await send({ type: 'take-pending' });
  for (const t of res?.items || []) window.postMessage({ source: 'partner-crm-recorder', type: 'transcript', transcript: t }, location.origin);
}

window.addEventListener('message', e => {
  if (e.source !== window || e.data?.source !== 'partner-crm') return;
  if (e.data.type === 'ready') handOver();
  if (e.data.type === 'received') send({ type: 'received', id: e.data.id });
});
chrome.runtime.onMessage.addListener(msg => { if (msg.type === 'deliver') handOver(); });
