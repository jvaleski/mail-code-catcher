// Service workers cannot touch the clipboard, and navigator.clipboard needs a focused document,
// which an offscreen document never is. execCommand('copy') is the supported route here.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen' || msg.type !== 'copy') return;
  const el = document.getElementById('text');
  el.value = String(msg.text);
  el.select();
  const ok = document.execCommand('copy');
  el.value = '';
  sendResponse({ ok });
});
