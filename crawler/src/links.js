// Detects online-meeting join links in invite fields and email bodies.
const PLATFORMS = [
  ['Google Meet', /https?:\/\/meet\.google\.com\/[a-z]{3,4}-[a-z]{4}-[a-z]{3,4}[^\s"'<>)\]]*/gi],
  ['Zoom', /https?:\/\/(?:[\w-]+\.)?zoom\.(?:us|com)\/(?:j|my|w|s)\/[^\s"'<>)\]]+/gi],
  ['Microsoft Teams', /https?:\/\/teams\.(?:microsoft|live)\.com\/(?:l\/meetup-join|meet|dl\/launcher)\/[^\s"'<>\]]+/gi],
  ['Webex', /https?:\/\/[\w.-]*webex\.com\/(?:meet|join|[\w.-]+\/j\.php)[^\s"'<>)\]]*/gi],
  ['GoTo Meeting', /https?:\/\/(?:global\.gotomeeting\.com\/join|meet\.goto\.com)\/[^\s"'<>)\]]+/gi],
  ['Zoho Meeting', /https?:\/\/meeting\.zoho\.(?:com|in|eu)\/[^\s"'<>)\]]+/gi],
  ['Jitsi', /https?:\/\/meet\.jit\.si\/[^\s"'<>)\]]+/gi],
  ['Whereby', /https?:\/\/whereby\.com\/[^\s"'<>)\]]+/gi],
];

const decode = s => s.replace(/&amp;/g, '&').replace(/&#x3D;|&#61;/g, '=');
const tidy = url => decode(url).replace(/[.,;:!?]+$/, '');

export function findMeetingLinks(...texts) {
  const text = texts.filter(Boolean).map(String).join('\n');
  const found = [];
  const seen = new Set();
  for (const [platform, re] of PLATFORMS) {
    for (const m of text.matchAll(re)) {
      const url = tidy(m[0]);
      const key = url.split('?')[0].toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ url, platform, index: m.index });
    }
  }
  return found.sort((a, b) => a.index - b.index).map(({ url, platform }) => ({ url, platform }));
}

export function platformFor(url) {
  return url ? (findMeetingLinks(url)[0]?.platform || 'Online') : null;
}
