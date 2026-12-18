const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

function age(ts, approx, now) {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  const clock = new Date(ts).toLocaleTimeString([], approx ? { hour: 'numeric', minute: '2-digit' } : undefined);
  if (approx) return `about ${Math.max(1, Math.round(s / 60))} min ago, at ${clock}`;
  return `${s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`} ago, at ${clock}`;
}

let lastShape = '';

function render(state) {
  const { watch, codes, diag, trusted, settings, now, siteHost } = state;
  $('status').textContent = watch
    ? `Watching Gmail${watch.host ? ` for ${watch.host}` : ''} (${Math.ceil((watch.expiresAt - now) / 1000)}s left)`
    : 'Idle. Starts by itself when a page asks for a code.';

  // Rebuild the lists only when their contents change, so buttons stay clickable between refreshes.
  const shape = JSON.stringify([codes.map((c) => [c.key, c.ts, c.here.level]), trusted, siteHost]);
  if (shape !== lastShape) {
    lastShape = shape;
    const list = $('codes');
    list.replaceChildren();
    if (!codes.length) list.append(el('div', 'empty', 'No codes found in the last few minutes.'));
    for (const c of codes) {
      const v = c.here;
      const card = el('div', `card ${v.level}`);
      const top = el('div', 'top');
      const copy = el('button', null, 'Copy');
      copy.addEventListener('click', async () => {
        await navigator.clipboard.writeText(c.code);
        copy.textContent = 'Copied ✓';
      });
      top.append(el('div', 'code', c.display || c.code), copy);
      const from = el('div', 'meta');
      const [user, domain] = c.from.email.split('@');
      from.append(`${c.from.name || user} <${user}@`, el('b', null, domain), '>');
      const when = el('div', 'meta when');
      when.dataset.ts = c.ts;
      when.dataset.approx = c.approx ? '1' : '';
      card.append(
        top,
        el('div', 'verdict', `${v.level === 'verified' ? '✓' : '⚠'} ${v.reason}`),
        from,
        el('div', 'meta', c.subject || '(no subject)'),
        when,
      );
      if (c.account) card.append(el('div', 'meta', `Mailbox: ${c.account}`));
      list.append(card);
    }

    const tl = $('trusted');
    tl.replaceChildren();
    if (!trusted.length) tl.append(el('div', 'empty', 'None yet. You can add one from the toast when a sender differs from the site.'));
    for (const t of trusted) {
      const row = el('div', 'pair');
      const rm = el('button', null, 'Remove');
      rm.addEventListener('click', async () => { await send({ type: 'untrust', site: t.site, sender: t.sender }); refresh(); });
      row.append(el('span', null, `${t.sender} on ${t.site}`), rm);
      tl.append(row);
    }
  }
  for (const w of document.querySelectorAll('.when')) {
    w.textContent = `Received ${age(Number(w.dataset.ts), !!w.dataset.approx, now)}`;
  }

  $('autoRelated').checked = !!settings.autoCopyRelated;

  const lines = [];
  if (!diag) lines.push('Not checked yet. Press "Check now" to test the connection.');
  else {
    lines.push(`Gmail tabs found: ${diag.gmailTabs}`);
    if (diag.feed) lines.push(diag.feed.ok ? `Inbox feed: OK (${diag.feed.count} unread)` : `Inbox feed: failed (${diag.feed.error})`);
    lines.push(`Inbox rows read from the tab: ${diag.rows}`);
    lines.push(...diag.notes);
    lines.push(`Last checked ${Math.round((now - diag.at) / 1000)}s ago`);
  }
  $('diag').replaceChildren(...lines.map((l) => el('div', null, l)));
}

async function refresh() {
  const state = await send({ type: 'get-state' });
  if (state?.codes) render(state);
}

$('check').addEventListener('click', async () => { await send({ type: 'check-now' }); refresh(); });
$('autoRelated').addEventListener('change', (e) => send({ type: 'set-setting', name: 'autoCopyRelated', value: e.target.checked }));

refresh();
setInterval(refresh, 1000);
