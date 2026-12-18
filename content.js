// Runs on every page (top frame only). Two jobs:
//   1. notice when the page is asking for an emailed code, and tell the service worker;
//   2. show the result as a toast: the code, who sent it, when, and whether the sender fits this site.
(() => {
  if (window.__mailCodeCatcher) return;
  window.__mailCodeCatcher = true;

  const send = (msg) => {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      return Promise.resolve(null); // extension was reloaded; this copy of the script is orphaned
    }
  };

  // ---------- 1. detection ----------

  const FIELD =
    /\b(?:otp|totp|one[-_ ]?time|verif\w*|pass[-_ ]?code|2fa|mfa|two[-_ ]?factor|(?:security|auth\w*|login|sign[-_ ]?in|confirmation|access|email)[-_ ]?code)\b|(?:^|[-_ .\[])code(?:$|[-_ .\]\d])/i;
  const NOT_FIELD = /promo|coupon|discount|voucher|gift|zip|postal|post[-_ ]?code|area|country|referral|invite|captcha|search|color|source|sort|swift|iban|cvv|cvc|card/i;
  const PAGE_TEXT =
    /\b(?:sent|emailed|e-mailed|mailed)\b.{0,60}\b(?:code|passcode|otp)\b|\b(?:code|passcode|otp)\b.{0,60}\b(?:sent|emailed|e-mailed)\b|check your (?:e-?mail|inbox)|enter the (?:\d[- ]digit )?(?:verification |security |confirmation )?code/i;

  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const describe = (el) =>
    [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('autocomplete'), el.getAttribute('data-testid'), el.labels?.[0]?.textContent]
      .filter(Boolean).join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').slice(0, 300);

  function fieldSignal(el) {
    if ((el.getAttribute('autocomplete') || '').includes('one-time-code')) return 'strong';
    const d = describe(el);
    if (FIELD.test(d) && !NOT_FIELD.test(d)) return 'medium';
    if ((el.inputMode === 'numeric' || el.type === 'tel' || el.type === 'number') && el.maxLength >= 4 && el.maxLength <= 8) return 'weak';
    return null;
  }

  function detect() {
    const inputs = [...document.querySelectorAll('input')]
      .filter((i) => ['text', 'tel', 'number', ''].includes(i.type) && !i.disabled)
      .slice(0, 80);
    if (!inputs.length) return null;
    let weak = false;
    let singles = 0;
    for (const el of inputs) {
      if (el.maxLength === 1) singles++;
      const s = fieldSignal(el);
      if (!s || !isVisible(el)) continue;
      if (s !== 'weak') return s;
      weak = true;
    }
    if (singles >= 4 && inputs.some((i) => i.maxLength === 1 && isVisible(i))) return 'segmented';
    if (!inputs.some(isVisible)) return null;
    const text = (document.body?.innerText || '').slice(0, 20000);
    if (PAGE_TEXT.test(text)) return weak ? 'weak+text' : 'text';
    return null;
  }

  let lastSent = 0;
  let lastUrl = location.href;
  function report(force) {
    if (document.visibilityState !== 'visible') return;
    if (location.href !== lastUrl) { lastUrl = location.href; lastSent = 0; }
    const now = Date.now();
    if (now - lastSent < (force ? 20_000 : 180_000)) return;
    const reason = detect();
    if (!reason) return;
    lastSent = now;
    send({ type: 'otp-detected', reason });
  }

  let debounce = null;
  const schedule = () => { clearTimeout(debounce); debounce = setTimeout(() => report(false), 800); };
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('visibilitychange', schedule);
  // Clicking into the code field is a clear "I am waiting for a code" signal: look again.
  document.addEventListener('focusin', (e) => {
    if (e.target instanceof HTMLInputElement && (fieldSignal(e.target) || e.target.maxLength === 1)) report(true);
  });
  schedule();

  // ---------- 2. toast ----------

  const CSS = `
    :host { all: initial; }
    .card { position: fixed; top: 16px; right: 16px; z-index: 2147483647; width: 360px; max-width: calc(100vw - 32px);
      box-sizing: border-box; font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f2328;
      background: #fff; border: 1px solid #d0d7de; border-left: 6px solid var(--tone); border-radius: 10px;
      box-shadow: 0 8px 28px rgba(0,0,0,.22); padding: 12px 14px; }
    .verified { --tone: #188038; } .related { --tone: #b06000; } .mismatch { --tone: #c5221f; } .unknown, .notice { --tone: #5f6b7a; }
    .head { display: flex; align-items: flex-start; gap: 8px; font-weight: 650; font-size: 14px; color: var(--tone); }
    .head span { flex: 1; }
    .x { all: unset; cursor: pointer; color: #57606a; font-size: 16px; line-height: 1; padding: 2px 4px; }
    .code { font: 700 26px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .12em; margin: 8px 0 6px; color: #1f2328; }
    .code.hidden { font-size: 14px; letter-spacing: 0; font-weight: 500; color: #57606a; }
    .verdict { font-weight: 600; color: var(--tone); margin: 4px 0 8px; }
    dl { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; margin: 0; }
    dt { color: #57606a; } dd { margin: 0; overflow-wrap: anywhere; }
    b { font-weight: 700; }
    .btns { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    button.b { font: inherit; cursor: pointer; border-radius: 6px; padding: 5px 10px; border: 1px solid #d0d7de; background: #f6f8fa; color: #1f2328; }
    button.b.primary { background: var(--tone); border-color: var(--tone); color: #fff; }
    @media (prefers-color-scheme: dark) {
      .card { background: #1f2328; color: #e6edf3; border-color: #3d444d; }
      .code { color: #fff; } dt, .x, .code.hidden { color: #9da7b3; }
      .verified { --tone: #4ac26b; } .related { --tone: #e3a008; } .mismatch { --tone: #ff7b72; } .unknown, .notice { --tone: #9da7b3; }
      button.b { background: #2d333b; border-color: #3d444d; color: #e6edf3; } button.b.primary { color: #111; }
    }`;

  let host = null;
  let ticker = null;
  let closer = null;

  function close() {
    clearInterval(ticker);
    clearTimeout(closer);
    host?.remove();
    host = null;
  }

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  function age(ts, approx) {
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    const clock = new Date(ts).toLocaleTimeString([], approx ? { hour: 'numeric', minute: '2-digit' } : undefined);
    if (approx) return `about ${Math.max(1, Math.round(s / 60))} min ago, at ${clock} (to the minute)`;
    return `${s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`} ago, at ${clock}`;
  }

  function mount(tone) {
    close();
    host = document.createElement('div');
    // Closed shadow root: page scripts cannot read what is shown here.
    const root = host.attachShadow({ mode: 'closed' });
    root.append(el('style', null, CSS));
    const card = el('div', `card ${tone}`);
    card.setAttribute('role', 'status');
    root.append(card);
    document.documentElement.append(host);
    return card;
  }

  function header(card, text) {
    const head = el('div', 'head');
    const x = el('button', 'x', '×');
    x.title = 'Dismiss';
    x.addEventListener('click', close);
    head.append(el('span', null, text), x);
    card.append(head);
    return head.firstChild;
  }

  function showNotice(p) {
    const card = mount('notice');
    header(card, p.title);
    card.append(el('div', null, p.detail));
    if (p.openGmail) {
      const btns = el('div', 'btns');
      const open = el('button', 'b', 'Open Gmail');
      open.addEventListener('click', () => send({ type: 'open-gmail' }));
      btns.append(open);
      card.append(btns);
    }
    closer = setTimeout(close, 20_000);
  }

  function showCode(rec) {
    const v = rec.verdict || { level: 'unknown', reason: '' };
    const card = mount(v.level);
    const title = header(card, '');
    const code = el('div', 'code');
    const verdict = el('div', 'verdict', `${v.level === 'verified' ? '✓' : '⚠'} ${v.reason}`);
    const dl = el('dl');
    const row = (label, ...parts) => {
      const dd = el('dd');
      dd.append(...parts);
      dl.append(el('dt', null, label), dd);
      return dd;
    };
    const [user, domain] = rec.from.email.split('@');
    row('From', `${rec.from.name || user} <${user}@`, el('b', null, domain), '>');
    row('Subject', rec.subject || '(no subject)');
    const when = row('Received', '');
    if (rec.account) row('Mailbox', rec.account);
    row('This site', el('b', null, v.siteDomain || location.hostname));
    const btns = el('div', 'btns');
    card.append(code, verdict, dl, btns);

    const tick = () => { when.textContent = age(rec.ts, rec.approx); };
    tick();
    ticker = setInterval(tick, 1000);

    const button = (label, primary, fn) => {
      const b = el('button', primary ? 'b primary' : 'b', label);
      b.addEventListener('click', fn);
      btns.append(b);
    };
    const copy = async (trust) => {
      const res = await send({ type: 'copy', key: rec.key, trust });
      if (res?.ok) render(res.display || res.code);
      else title.textContent = 'Could not copy. Use the toolbar button instead.';
    };

    function render(shown) {
      btns.replaceChildren();
      clearTimeout(closer);
      if (shown) {
        title.textContent = '✓ Copied. Ready to paste.';
        code.className = 'code';
        code.textContent = shown;
        button('Copy again', false, () => copy(false));
        closer = setTimeout(close, 60_000);
      } else {
        title.textContent = 'Code found. Not copied yet.';
        code.className = 'code hidden';
        code.textContent = 'Hidden until you choose to copy it.';
        button(v.level === 'related' ? 'Copy' : 'Copy anyway', true, () => copy(false));
        if (!v.flag && v.siteDomain && v.senderDomain) {
          button(`Copy and always trust ${v.senderDomain} here`, false, () => copy(true));
        }
        closer = setTimeout(close, 180_000);
      }
      button('Open in Gmail', false, () => send({ type: 'open-gmail', key: rec.key }));
    }
    render(rec.copied ? rec.display || rec.code : null);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'mcc-toast') return;
    if (msg.kind === 'code') showCode(msg.rec);
    else showNotice(msg);
    sendResponse({ ok: true });
  });
})();
