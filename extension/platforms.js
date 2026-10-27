// Which tabs are meetings the recorder can capture (browser versions only: desktop apps aren't tabs).
// Shared by the background script (imported) and the popup (loaded before popup.js).
self.meetingPlatform = url => {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const h = u.hostname;
  // Meet calls: /abc-defg-hij, or with a prefix such as /meet/abc-defg-hij
  if (h === 'meet.google.com' && /(^|\/)[a-z]{3}-[a-z]{4}-[a-z]{3}(\/|$)/.test(u.pathname)) return 'Google Meet';
  if (h === 'teams.microsoft.com' || h === 'teams.live.com' || h === 'teams.cloud.microsoft') return 'Microsoft Teams';
  if ((h === 'zoom.us' || h.endsWith('.zoom.us')) && /^\/wc\//.test(u.pathname)) return 'Zoom';
  return null;
};
