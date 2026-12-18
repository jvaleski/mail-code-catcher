// Pulls a one-time code out of an email's subject + preview/body text.
// Pure functions: used by the service worker and by the Node tests.

const STRONG_SRC =
  '\\b(?:verification|verify|security|log[- ]?in|sign[- ]?in|sign[- ]?up|one[- ]?time|single[- ]use|' +
  'authentication|auth|confirmation|access|2fa|two[- ](?:factor|step)|mfa|temporary|magic)\\s+' +
  '(?:code|pin|passcode|password|token|key)s?\\b|\\b(?:otp|passcode)\\b';
const WEAK_SRC = '\\b(?:code|pin)\\b';

const MARKETING = /%\s*off\b|\bsave \$?\d|\b(?:discount|promo(?:tion)?|coupon|sale|free shipping|unsubscribe)\b/i;
// Words right before a number that mean it is some other kind of number.
const ANTI_BEFORE =
  /(?:promo(?:tional)?|discount|coupon|voucher|referral|invite|gift(?: card)?|zip|postal|area|country|tracking|order|invoice|ticket|case|ref(?:erence)?|ending in|phone|tel|fax|#)\W*(?:code|number|no\.?|id)?\W*$/i;
const UNIT_AFTER = /^\s*(?:minutes?|mins?|hours?|hrs?|seconds?|secs?|days?|%|usd|eur|gbp|points?|items?)\b/i;
const CURRENCY_BEFORE = /[$€£¥]\s*$/;
const LABEL_BEFORE = /\b(?:code|pin|otp|passcode|password|token|key)\s*(?:is|:|=)?\s*[:"'“‘(\[]*\s*$/i;

const THRESHOLD = 5;

export function normalize(s) {
  return String(s || '')
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function spans(src, text) {
  return [...text.matchAll(new RegExp(src, 'gi'))].map((m) => [m.index, m.index + m[0].length]);
}

function candidates(text) {
  const out = [];
  const add = (start, end, code, kind) => {
    if (out.some((c) => start < c.end && end > c.start)) return;
    out.push({ start, end, code, kind, display: text.slice(start, end) });
  };
  // "123 456", "123-456", "1234 5678": copy the digits only.
  for (const re of [
    /(?<!\d[ -]?)\b(\d{3})[ -](\d{3})\b(?![ -]?\d)/g,
    /(?<!\d[ -]?)\b(\d{4})[ -](\d{4})\b(?![ -]?\d)/g,
  ]) {
    for (const m of text.matchAll(re)) add(m.index, m.index + m[0].length, m[1] + m[2], 'digits');
  }
  // "XKJ-PQR" style groups that contain at least one letter: copied as shown.
  for (const m of text.matchAll(/(?<![\w-])(?=[A-Z0-9-]*[A-Z])[A-Z0-9]{3,5}-[A-Z0-9]{3,5}(?![\w-])/g)) {
    if (/^[A-Z]-\d+$/.test(m[0])) continue; // "G-123456" is handled below
    add(m.index, m.index + m[0].length, m[0], 'group');
  }
  // 4-8 digits, optionally with a one-letter prefix such as "G-123456" (digits are what you type).
  for (const m of text.matchAll(/(?<![\w.,$€£#@/+]|\d[ -])(?:[A-Z]-)?(\d{4,8})(?![\w@/]|[.,-]\d)/g)) {
    add(m.index, m.index + m[0].length, m[1], 'digits');
  }
  // Mixed upper-case letters and digits, e.g. "A1B2C3".
  for (const m of text.matchAll(/(?<![\w-])(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,10}(?![\w-])/g)) {
    add(m.index, m.index + m[0].length, m[0], 'alnum');
  }
  return out;
}

function score(c, text, strong, weak, subjectLen, marketing) {
  const before = text.slice(Math.max(0, c.start - 40), c.start);
  const after = text.slice(c.end, c.end + 20);
  const near = (list, back, fwd) =>
    list.some(([a, b]) => (b <= c.start && c.start - b <= back) || (a >= c.end && a - c.end <= fwd));

  let s = c.kind === 'digits' ? (c.code.length === 6 ? 3 : 2) : c.kind === 'group' ? 2 : 1;
  if (near(strong, 80, 40)) s += 4;
  else if (near(weak, 30, 25)) s += 3;
  else if (strong.length) s += 1.5;
  if (LABEL_BEFORE.test(before)) s += 2;
  if (c.start < subjectLen) s += 1;
  if (ANTI_BEFORE.test(before)) s -= 6;
  if (UNIT_AFTER.test(after) || CURRENCY_BEFORE.test(before)) s -= 5;
  if (c.kind === 'digits' && /^(?:19|20)\d\d$/.test(c.code)) s -= 2;
  if (marketing) s -= 3;
  return s;
}

/** True when the text reads like a sign-in / verification email, code or not. */
export function looksLikeCodeEmail(text) {
  return new RegExp(STRONG_SRC, 'i').test(normalize(text));
}

/** Looser: anything that smells like sign-in mail. Used only to decide whether to read the full body. */
export function looksLikeSignInEmail(text) {
  return /verif|sign[- ]?in|log[- ]?in|one[- ]time|authenticat|confirm|security|passcode|\bcode\b|\botp\b/i.test(normalize(text));
}

/**
 * @returns {{code: string, display: string, score: number} | null}
 */
export function extractCode({ subject = '', text = '' }) {
  const subj = normalize(subject);
  const full = subj + ' \n ' + normalize(text).slice(0, 8000);
  const strong = spans(STRONG_SRC, full);
  const weak = spans(WEAK_SRC, full);
  if (!strong.length && !weak.length) return null;
  const marketing = MARKETING.test(full);

  let best = null;
  for (const c of candidates(full)) {
    const s = score(c, full, strong, weak, subj.length, marketing);
    if (s >= THRESHOLD && (!best || s > best.score)) best = { code: c.code, display: c.display, score: s };
  }
  return best;
}
