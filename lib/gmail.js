// Functions injected into the open Gmail tab with chrome.scripting.executeScript.
// Each one is serialized on its own, so it must not reference anything outside its body.

/**
 * Reads recent messages two ways: Gmail's inbox Atom feed (exact timestamps, unread mail only)
 * and the inbox rows currently in the page (to-the-minute timestamps).
 */
export async function scrapeGmail(opts) {
  const clean = (s) =>
    String(s || '').replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '').replace(/[\u00a0\u202f]/g, ' ').replace(/\s+/g, ' ').trim();
  const idx = (location.pathname.match(/\/mail\/u\/(\d+)/) || [])[1] || '0';
  const base = `${location.origin}/mail/u/${idx}/`;
  const out = { account: null, feed: null, rows: 0, messages: [] };

  if (opts && opts.feed) {
    out.feed = { ok: false, count: 0, error: null };
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 4000);
      const res = await fetch(base + 'feed/atom', { credentials: 'include', cache: 'no-store', signal: ctl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const xml = new DOMParser().parseFromString(await res.text(), 'application/xml');
      if (xml.getElementsByTagName('parsererror').length || !xml.getElementsByTagName('feed').length) {
        throw new Error('not an Atom feed');
      }
      const text = (el, tag) => clean(el.getElementsByTagName(tag)[0]?.textContent);
      out.account = (text(xml.documentElement, 'title').match(/for\s+(\S+@\S+)/) || [])[1] || null;
      for (const e of xml.getElementsByTagName('entry')) {
        const href = e.getElementsByTagName('link')[0]?.getAttribute('href') || '';
        const id = (href.match(/[?&]message_id=([0-9a-f]+)/i) || [])[1] || null;
        const ts = Date.parse(text(e, 'issued') || text(e, 'modified'));
        out.messages.push({
          src: 'feed', id, threadId: null,
          from: { name: text(e, 'name'), email: text(e, 'email').toLowerCase() },
          subject: text(e, 'title'), snippet: text(e, 'summary'),
          ts: Number.isFinite(ts) ? ts : null, tsApprox: false,
        });
      }
      out.feed.ok = true;
      out.feed.count = out.messages.length;
    } catch (err) {
      out.feed.error = String((err && err.message) || err);
    }
  }

  const rows = [...document.querySelectorAll('tr.zA, tr[role="row"]')].slice(0, 40);
  for (const row of rows) {
    const senders = row.querySelectorAll('[email]');
    const who = senders[senders.length - 1];
    if (!who) continue;
    out.rows++;
    const subject = clean(row.querySelector('.bog')?.textContent);
    const snippet = clean(row.querySelector('.y2')?.textContent).replace(/^[-–—]\s*/, '');
    const titled = [...row.querySelectorAll('span[title]')];
    const stamp = titled.map((el) => Date.parse(clean(el.getAttribute('title')))).filter(Number.isFinite).pop();
    out.messages.push({
      src: 'dom', id: null,
      threadId: row.querySelector('[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id') || null,
      from: { name: clean(who.getAttribute('name') || who.textContent), email: clean(who.getAttribute('email')).toLowerCase() },
      subject,
      // If Gmail's class names have changed, fall back to the whole row's text.
      snippet: subject || snippet ? snippet : clean(row.textContent).slice(0, 600),
      ts: stamp ?? null, tsApprox: true,
    });
  }
  return out;
}

/** Runs in the page's own world: Gmail keeps the per-account key needed for print-view URLs there. */
export function readIk() {
  try {
    const ik = window.GLOBALS && window.GLOBALS[9];
    return typeof ik === 'string' && /^[0-9a-f]{6,16}$/i.test(ik) ? ik : null;
  } catch {
    return null;
  }
}

/**
 * Best effort: fetches Gmail's print view of one message to read a code that is not in the preview.
 * Returns null whenever anything looks off.
 */
export async function fetchGmailBody({ ik, messageId, threadId, expect }) {
  if (!ik) return null;
  const idx = (location.pathname.match(/\/mail\/u\/(\d+)/) || [])[1] || '0';
  const base = `${location.origin}/mail/u/${idx}/?ik=${ik}&view=pt&search=all`;
  const dec = (hex) => BigInt('0x' + hex).toString(10);
  const urls = [];
  try {
    if (messageId) urls.push(`${base}&permmsgid=msg-f:${dec(messageId)}`);
    if (threadId) urls.push(`${base}&permthid=thread-f:${dec(threadId)}`);
  } catch {
    return null;
  }
  for (const url of urls) {
    try {
      const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
      if (!res.ok) continue;
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      doc.querySelectorAll('script, style, noscript').forEach((el) => el.remove());
      const all = (doc.body?.textContent || '').replace(/\s+/g, ' ');
      // Make sure this really is the message we asked for, not an app shell or a sign-in page.
      if (!(expect || []).some((s) => s && all.toLowerCase().includes(String(s).toLowerCase()))) continue;
      const messages = doc.querySelectorAll('table.message');
      const el = messages.length ? messages[messages.length - 1] : doc.body;
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 8000);
      if (text.length > 40) return text;
    } catch {
      // try the next URL shape
    }
  }
  return null;
}
