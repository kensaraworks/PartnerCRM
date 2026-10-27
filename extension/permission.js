// One-time page: the recorder's hidden (offscreen) page can't ask for the microphone itself,
// so permission is granted here, for the whole extension.
document.querySelector('#ask').onclick = async () => {
  const out = document.querySelector('#result');
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach(t => t.stop());
    out.textContent = 'Done. You can close this tab and record your meeting.';
    out.className = '';
  } catch {
    out.textContent = 'The microphone was blocked. Click the icon at the left of the address bar, allow the microphone, and try again.';
    out.className = 'error';
  }
};
