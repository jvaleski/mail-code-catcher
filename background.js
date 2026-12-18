import { extractCode, looksLikeCodeEmail, looksLikeSignInEmail } from './lib/extract.js';
import { assess } from './lib/match.js';
import { scrapeGmail, readIk, fetchGmailBody } from './lib/gmail.js';

const POLL_MS = 2500;
const WATCH_MS = 3 * 60_000; // how long one watch keeps polling Gmail
const WINDOW_MS = 10 * 60_000; // emails older than this are never shown
const GRACE_MS = 90_000; // an email may land shortly before the page shows its code field
const MAX_CODES = 10;
const GMAIL = 'https://mail.google.com/*';
const COLORS = { watching: '#5f6b7a', verified: '#188038', related: '#b06000', mismatch: '#c5221f', unknown: '#5f6b7a' };

const session = chrome.storage.session;
const local = chrome.storage.local;

// Lost when the service worker sleeps; everything here can be rebuilt.
const mem = {
  ticking: false, timer: null, polls: { id: 0, n: 0 },
  baseline: { id: 0, ids: new Set() }, firstSeen: new Map(),
  ik: new Map(), bodyTried: new Set(), noticed: new Set(), offscreen: null,
};

const hostOf = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname : '';
  } catch {
    return '';
  }
};

async function setBadge(text, color, title) {
  await chrome.action.setBadgeText({ text });
  if (color) await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setTitle({ title: title || 'Mail Code Catcher' });
}

async function inject(tabId, func, args = [], world) {
  try {
    const run = chrome.scripting.executeScript({ target: { tabId }, func, args, ...(world ? { world } : {}) });
    const res = await Promise.race([run, new Promise((r) => setTimeout(() => r(null), 6000))]);
    return res?.[0]?.result ?? null;
  } catch {
    return null;
  }
}

async function copyToClipboard(text) {
  const run = async () => {
    try {
      if (!(await chrome.offscreen.hasDocument())) {
        await chrome.offscreen.createDocument({
          url: 'offscreen.html',
          reasons: ['CLIPBOARD'],
          justification: 'Copy the sign-in code to the clipboard.',
        });
      }
      const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'copy', text });
      return !!res?.ok;
    } catch (err) {
      console.warn('copy failed', err);
      return false;
    } finally {
      chrome.offscreen.closeDocument().catch(() => {});
    }
  };
  mem.offscreen = (mem.offscreen || Promise.resolve()).then(run, run);
  return mem.offscreen;
}

async function toast(tabId, payload) {
  const msg = { type: 'mcc-toast', ...payload };
  try {
    await chrome.tabs.sendMessage(tabId, msg);
    return true;
  } catch {
    // The tab was open before the extension was installed or reloaded: add the content script now.
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      await chrome.tabs.sendMessage(tabId, msg);
      return true;
    } catch {
      return false;
    }
  }
}

async function arm(tab, manual) {
  if (!tab?.id) return;
  const host = hostOf(tab.url);
  const now = Date.now();
  const { watch: old } = await session.get('watch');
  const same = old && !manual && !old.manual && old.tabId === tab.id && old.host === host && now < old.expiresAt;
  const watch = same
    ? { ...old, expiresAt: now + WATCH_MS }
    : { id: now, tabId: tab.id, host, manual: !!manual, startedAt: now, expiresAt: now + WATCH_MS };
  await session.set({ watch });
  await setBadge('…', COLORS.watching, `Watching Gmail for a code${host ? ` for ${host}` : ''}`);
  tick();
}

async function tick() {
  if (mem.ticking) return;
  mem.ticking = true;
  clearTimeout(mem.timer);
  let again = false;
  try {
    const { watch } = await session.get('watch');
    if (watch && Date.now() <= watch.expiresAt) {
      again = true;
      await scan(watch);
    } else if (watch) {
      await session.remove('watch');
      if ((await chrome.action.getBadgeText({})) === '…') await setBadge('');
    }
  } catch (err) {
    console.warn('scan failed', err);
  } finally {
    mem.ticking = false;
    if (again) mem.timer = setTimeout(tick, POLL_MS);
  }
}

async function scan(watch) {
  if (mem.polls.id !== watch.id) mem.polls = { id: watch.id, n: 0 };
  const withFeed = mem.polls.n++ % 3 === 0;
  const now = Date.now();
  const { diag: prev } = await session.get('diag');
  const diag = { at: now, gmailTabs: 0, feed: prev?.feed ?? null, rows: 0, notes: [] };

  const tabs = (await chrome.tabs.query({ url: GMAIL })).slice(0, 3);
  diag.gmailTabs = tabs.length;
  if (!tabs.length) {
    diag.notes.push('No Gmail tab is open.');
    await session.set({ diag });
    await notice(watch, 'no-gmail', { title: 'No Gmail tab open', detail: 'Open Gmail in a tab so the code can be read.' });
    return;
  }

  const messages = [];
  for (const tab of tabs) {
    if (tab.discarded) {
      diag.notes.push('The Gmail tab was asleep; reloading it.');
      chrome.tabs.reload(tab.id).catch(() => {});
      continue;
    }
    const res = await inject(tab.id, scrapeGmail, [{ feed: withFeed }]);
    if (!res) {
      diag.notes.push('Could not read the Gmail tab.');
      continue;
    }
    if (res.feed) diag.feed = res.feed;
    diag.rows += res.rows;
    if (res.account) mem.account = res.account;
    for (const m of res.messages) messages.push({ ...m, tabId: tab.id, account: res.account || mem.account || null });
  }
  await session.set({ diag });

  const firstScan = mem.baseline.id !== watch.id;
  if (firstScan) mem.baseline = { id: watch.id, ids: new Set() };
  const freshFloor = watch.manual ? now - WINDOW_MS : watch.startedAt - GRACE_MS;

  const { trusted = [] } = await local.get('trusted');
  const found = new Map();
  const unreadable = [];
  for (const m of messages) {
    if (!m.from?.email) continue;
    const mid = m.id || m.threadId || `${m.from.email}|${m.subject}`;
    let { ts, tsApprox: approx } = m;
    if (ts == null) {
      // No readable time: only count rows that appear after the watch began.
      if (firstScan) { mem.baseline.ids.add(mid); continue; }
      if (mem.baseline.ids.has(mid)) continue;
      if (!mem.firstSeen.has(mid)) mem.firstSeen.set(mid, now);
      ts = mem.firstSeen.get(mid);
      approx = true;
    }
    const slack = approx ? 60_000 : 0; // Gmail's row times are to the minute
    if (now - ts > WINDOW_MS + slack) continue;
    const fresh = ts + slack >= freshFloor;

    let hit = extractCode({ subject: m.subject, text: m.snippet });
    let via = m.src;
    const preview = `${m.subject} ${m.snippet}`;
    const fromSite = ['verified', 'related'].includes(
      assess({ siteHost: watch.host, senderEmail: m.from.email, senderName: m.from.name, trusted }).level,
    );
    if (!hit && fresh && (fromSite || looksLikeSignInEmail(preview))) {
      if (!mem.bodyTried.has(mid) && mem.bodyTried.size < 50) {
        mem.bodyTried.add(mid);
        const body = await readBody(m);
        if (body) { hit = extractCode({ subject: m.subject, text: body }); via = 'body'; }
        if (!hit && (fromSite || looksLikeCodeEmail(preview))) unreadable.push(m);
      }
    }
    if (!hit) continue;

    const key = `${m.from.email}|${hit.code}`;
    const rec = {
      key, code: hit.code, display: hit.display, via, from: m.from, subject: m.subject,
      ts, approx: !!approx, fresh, account: m.account, gmailTabId: m.tabId, openId: m.threadId || m.id || null,
    };
    const have = found.get(key);
    if (!have || (have.approx && !rec.approx)) found.set(key, { ...rec, fresh: rec.fresh || !!have?.fresh });
  }

  const store = await session.get(['codes', 'handled']);
  const codes = store.codes || [];
  const handled = store.handled || [];
  for (const rec of found.values()) {
    const have = codes.find((c) => c.key === rec.key);
    if (!have) codes.push({ ...rec, verdict: null, copied: false });
    else if (have.approx && !rec.approx) Object.assign(have, { ts: rec.ts, approx: false });
  }
  codes.sort((a, b) => b.ts - a.ts);
  codes.length = Math.min(codes.length, MAX_CODES);
  await session.set({ codes });

  // "Handled" is per tab and site: a code shown as a mismatch on one tab must still reach the right one.
  const mark = (key) => `${watch.tabId}|${watch.host}|${key}`;
  const next = [...found.values()].filter((r) => r.fresh && !handled.includes(mark(r.key))).sort((a, b) => b.ts - a.ts)[0];
  if (next) {
    await deliver(watch, next.key);
  } else {
    for (const m of unreadable) {
      await notice(watch, `unreadable|${m.from.email}|${m.subject}`, {
        title: 'Sign-in email arrived, but the code is not in the preview',
        detail: `From ${m.from.name || m.from.email} <${m.from.email}>: ${m.subject}`,
        openGmail: true,
      });
    }
  }
}

async function readBody(m) {
  if (!mem.ik.has(m.tabId)) mem.ik.set(m.tabId, await inject(m.tabId, readIk, [], 'MAIN'));
  const ik = mem.ik.get(m.tabId);
  if (!ik) return null;
  return inject(m.tabId, fetchGmailBody, [{
    ik, messageId: m.src === 'feed' ? m.id : null, threadId: m.threadId, expect: [m.from.email, m.subject.slice(0, 24)],
  }]);
}

async function currentVerdict(tabId, fallbackHost, rec) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const siteHost = hostOf(tab?.url) || fallbackHost || '';
  const { trusted = [] } = await local.get('trusted');
  return { siteHost, verdict: assess({ siteHost, senderEmail: rec.from.email, senderName: rec.from.name, trusted }) };
}

async function deliver(watch, key) {
  const store = await session.get(['codes', 'handled']);
  const codes = store.codes || [];
  const rec = codes.find((c) => c.key === key);
  if (!rec) return;
  const { siteHost, verdict } = await currentVerdict(watch.tabId, watch.host, rec);
  const { settings = {} } = await local.get('settings');
  const auto = verdict.level === 'verified' || (verdict.level === 'related' && settings.autoCopyRelated);
  const copied = auto ? await copyToClipboard(rec.code) : false;
  Object.assign(rec, { verdict, siteHost, copied, deliveredAt: Date.now() });
  await session.set({ codes, handled: [...(store.handled || []), `${watch.tabId}|${watch.host}|${key}`].slice(-50) });

  await setBadge(copied ? '✓' : '!', COLORS[verdict.level], copied ? 'Code copied, ready to paste' : 'Code found, not copied');
  chrome.alarms.create('clear-badge', { delayInMinutes: 3 });
  // Until the user opts in, the code itself stays out of a page whose sender did not check out.
  await toast(watch.tabId, { kind: 'code', rec: { ...rec, code: copied ? rec.code : null, display: copied ? rec.display : null } });
}

async function notice(watch, id, payload) {
  const key = `${watch.id}|${id}`;
  if (mem.noticed.has(key)) return;
  mem.noticed.add(key);
  await setBadge('!', COLORS.related, payload.title);
  await toast(watch.tabId, { kind: 'notice', ...payload });
}

async function userCopy(key, trust, tabId) {
  const { codes = [] } = await session.get('codes');
  const rec = codes.find((c) => c.key === key);
  if (!rec) return { ok: false };
  const ok = await copyToClipboard(rec.code);
  if (!ok) return { ok: false };
  if (trust && rec.verdict?.siteDomain && rec.verdict.senderDomain) {
    const { trusted = [] } = await local.get('trusted');
    const pair = { site: rec.verdict.siteDomain, sender: rec.verdict.senderDomain };
    if (!trusted.some((t) => t.site === pair.site && t.sender === pair.sender)) {
      await local.set({ trusted: [...trusted, { ...pair, at: Date.now() }] });
    }
  }
  rec.copied = true;
  await session.set({ codes });
  if (tabId) await setBadge('✓', COLORS[rec.verdict?.level || 'unknown'], 'Code copied, ready to paste');
  return { ok: true, code: rec.code, display: rec.display };
}

async function openGmail(key) {
  const { codes = [] } = await session.get('codes');
  const rec = codes.find((c) => c.key === key);
  const tabs = await chrome.tabs.query({ url: GMAIL });
  const tab = tabs.find((t) => t.id === rec?.gmailTabId) || tabs[0];
  if (!tab) return chrome.tabs.create({ url: 'https://mail.google.com/' });
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  if (rec?.openId) await inject(tab.id, (id) => { location.hash = '#all/' + id; }, [rec.openId]);
}

async function handle(msg, sender) {
  switch (msg.type) {
    case 'otp-detected':
      if (sender.tab?.active) await arm(sender.tab, false);
      return { ok: true };
    case 'check-now': {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      await arm(tab, true);
      return { ok: true };
    }
    case 'copy':
      return userCopy(msg.key, !!msg.trust, sender.tab?.id);
    case 'open-gmail':
      await openGmail(msg.key);
      return { ok: true };
    case 'untrust': {
      const { trusted = [] } = await local.get('trusted');
      await local.set({ trusted: trusted.filter((t) => !(t.site === msg.site && t.sender === msg.sender)) });
      return { ok: true };
    }
    case 'set-setting': {
      const { settings = {} } = await local.get('settings');
      await local.set({ settings: { ...settings, [msg.name]: msg.value } });
      return { ok: true };
    }
    case 'get-state': {
      const s = await session.get(['watch', 'codes', 'diag']);
      const l = await local.get(['trusted', 'settings']);
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const siteHost = hostOf(tab?.url);
      const codes = (s.codes || []).map((c) => ({
        ...c,
        here: assess({ siteHost, senderEmail: c.from.email, senderName: c.from.name, trusted: l.trusted || [] }),
      }));
      return {
        now: Date.now(), siteHost, codes, diag: s.diag || null,
        watch: s.watch && Date.now() <= s.watch.expiresAt ? s.watch : null,
        trusted: l.trusted || [], settings: l.settings || {},
      };
    }
    default:
      return { ok: false };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen' || typeof msg.type !== 'string') return;
  handle(msg, sender).then(sendResponse, (err) => sendResponse({ ok: false, error: String(err) }));
  return true;
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'check-now') return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  await arm(tab, true);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== 'clear-badge') return;
  const { watch } = await session.get('watch');
  if (!watch || Date.now() > watch.expiresAt) await setBadge('');
});

// Resume a watch if the service worker was restarted in the middle of one.
tick();
