// Decides whether the sender of a code email plausibly belongs to the site asking for the code.
// Pure functions: used by the service worker and by the Node tests.
//
// Only domains and the sender's display name are used. The page's own title is deliberately
// ignored, because a phishing page controls it.

const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'edu', 'gov', 'ac', 'or', 'ne', 'go', 'mil', 'gob', 'ltd', 'plc']);

// Hosting platforms where each subdomain belongs to a different owner.
const PLATFORM_SUFFIXES = [
  'github.io', 'gitlab.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'web.app',
  'firebaseapp.com', 'herokuapp.com', 'azurewebsites.net', 'cloudfront.net', 'amazonaws.com',
  'appspot.com', 'onrender.com', 'fly.dev', 'glitch.me', 'replit.app', 'ngrok.io', 'ngrok-free.app',
  'blogspot.com', 'wordpress.com', 'webflow.io', 'wixsite.com', 'myshopify.com',
];

// Services that send mail from a different registrable domain than the one you sign in on.
const FAMILIES = [
  ['google.com', 'youtube.com', 'gmail.com', 'googlemail.com'],
  ['microsoft.com', 'live.com', 'outlook.com', 'office.com', 'office365.com', 'microsoftonline.com', 'azure.com', 'sharepoint.com'],
  ['amazon.com', 'signin.aws', 'awsapps.com'],
  ['atlassian.com', 'atlassian.net', 'bitbucket.org', 'trello.com'],
  ['datadoghq.com', 'datadoghq.eu', 'dtdg.co', 'ddog-gov.com'],
  ['facebook.com', 'facebookmail.com', 'meta.com', 'instagram.com'],
  ['x.com', 'twitter.com'],
  ['apple.com', 'icloud.com'],
  ['openai.com', 'chatgpt.com'],
  ['anthropic.com', 'claude.ai', 'claude.com'],
  ['salesforce.com', 'force.com'],
  ['okta.com', 'oktapreview.com'],
  ['docusign.com', 'docusign.net'],
  ['zoom.us', 'zoom.com'],
  ['1password.com', '1password.eu', '1password.ca'],
  ['notion.so', 'notion.com'],
];

const GENERIC = new Set([
  'mail', 'email', 'noreply', 'reply', 'support', 'team', 'account', 'accounts', 'security', 'info',
  'login', 'auth', 'verify', 'notification', 'notifications', 'service', 'services', 'hello', 'apps',
  'secure', 'signin', 'alerts', 'admin', 'help', 'system', 'online', 'cloud', 'group', 'global',
]);

const IMITATION_WORDS =
  /^(?:login|signin|secure|security|verify|verification|account|accounts|auth|support|help|sso|id|portal|online|web|app|mail|update|confirm)+$/;

export function registrableDomain(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h.includes('.') || /^[\d.]+$/.test(h) || h.includes(':')) return h;
  const parts = h.split('.');
  for (const suffix of PLATFORM_SUFFIXES) {
    if (h.endsWith('.' + suffix)) return parts.slice(-(suffix.split('.').length + 1)).join('.');
  }
  if (parts.length >= 3 && parts.at(-1).length === 2 && SECOND_LEVEL.has(parts.at(-2))) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

export function brandLabel(host) {
  return registrableDomain(host).split('.')[0];
}

function sameFamily(a, b) {
  return FAMILIES.some((f) => f.includes(a) && f.includes(b));
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

const usable = (t) => t.length >= 4 && !GENERIC.has(t);

/**
 * @param {{siteHost: string, senderEmail: string, senderName?: string, trusted?: {site: string, sender: string}[]}} input
 * @returns {{level: 'verified'|'related'|'mismatch'|'unknown', reason: string, flag?: 'lookalike'|'imitation',
 *            siteDomain: string, senderDomain: string}}
 */
export function assess({ siteHost, senderEmail, senderName = '', trusted = [] }) {
  const senderDomain = registrableDomain(String(senderEmail || '').split('@').pop());
  const siteDomain = registrableDomain(siteHost);
  const base = { siteDomain, senderDomain };

  if (!siteDomain) return { ...base, level: 'unknown', reason: 'No website to compare the sender against.' };
  if (!senderDomain) return { ...base, level: 'mismatch', reason: 'The sender address could not be read.' };
  if (siteDomain === senderDomain) {
    return { ...base, level: 'verified', reason: `Sender domain matches this site (${siteDomain}).` };
  }
  if (trusted.some((t) => t.site === siteDomain && t.sender === senderDomain)) {
    return { ...base, level: 'verified', reason: `You trusted ${senderDomain} for ${siteDomain}.` };
  }
  if (sameFamily(siteDomain, senderDomain)) {
    return { ...base, level: 'verified', reason: `${senderDomain} and ${siteDomain} are the same service.` };
  }

  const site = brandLabel(siteDomain);
  const sender = brandLabel(senderDomain);
  const nameTokens = senderName.toLowerCase().split(/[^a-z0-9]+/).filter(usable);
  const senderBrands = [...new Set([sender, ...nameTokens].filter(usable))];

  for (const brand of senderBrands) {
    if (site === brand) continue;
    if (site.includes(brand)) {
      const rest = site.replace(brand, '').replace(/[-_\d]/g, '');
      if (rest && IMITATION_WORDS.test(rest)) {
        return {
          ...base, level: 'mismatch', flag: 'imitation',
          reason: `This site (${siteDomain}) looks like an imitation of ${brand}. The code was sent by ${senderDomain}.`,
        };
      }
    } else if (!brand.includes(site) && site.length >= 5 && brand.length >= 5) {
      const d = editDistance(site, brand);
      if (d > 0 && d <= (Math.max(site.length, brand.length) >= 8 ? 2 : 1)) {
        return {
          ...base, level: 'mismatch', flag: 'lookalike',
          reason: `Lookalike warning: you are on ${siteDomain}, but the code was sent by ${senderDomain}.`,
        };
      }
    }
  }

  if (usable(site) && senderBrands.some((b) => b === site || site.includes(b) || b.includes(site))) {
    return {
      ...base, level: 'related',
      reason: `Names look related, but the domains differ: sent by ${senderDomain}, you are on ${siteDomain}.`,
    };
  }
  return {
    ...base, level: 'mismatch',
    reason: `Sender does not match this site: sent by ${senderDomain}, you are on ${siteDomain}.`,
  };
}
