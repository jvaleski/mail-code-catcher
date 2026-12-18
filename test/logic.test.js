import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCode, looksLikeCodeEmail } from '../lib/extract.js';
import { assess, registrableDomain } from '../lib/match.js';

const code = (subject, text = '') => extractCode({ subject, text })?.code ?? null;

test('extracts common code emails', () => {
  assert.equal(code('G-482913 is your Google verification code'), '482913');
  assert.equal(code('Your verification code', 'Hi Sam, your verification code is 739201. It expires in 10 minutes.'), '739201');
  assert.equal(code('Slack confirmation code: XKJ-PQR'), 'XKJ-PQR');
  assert.equal(code('Sign in to Acme', 'Enter this code: 123 456 to finish signing in.'), '123456');
  assert.equal(code('Your single-use code', 'Your single-use code is: 5521'), '5521');
  assert.equal(code('Login', 'Your login code is A1B2C3'), 'A1B2C3');
  assert.equal(code('Security alert', '482913 is your code. Do not share it.'), '482913');
  assert.equal(code('Your code', 'Use code 2024 to sign in'), '2024');
});

test('prefers the code over other numbers', () => {
  assert.equal(
    code('Verify your device', 'Verification code: 664412. Sent Dec 18, 2026 to account 99887766. Call 800 555 1212.'),
    '664412',
  );
  assert.equal(code('Your order #48291', 'Your verification code is 918273'), '918273');
});

test('ignores emails that are not code emails', () => {
  assert.equal(code('Your order #482913 has shipped', 'Tracking number 99887766'), null);
  assert.equal(code('Big sale', 'Save 20% with code SAVE20 at checkout'), null);
  assert.equal(code('Invoice 20261218', 'Amount due $4500.00 by 2026-12-31'), null);
  assert.equal(code('Your verification code', 'The code expires Dec 18, 2026. Open the app to see it.'), null);
  assert.equal(code('Meeting moved', 'See you at 1500 in room 4410'), null);
  assert.equal(code('Promo', 'Use promo code 482913 today'), null);
});

test('looksLikeCodeEmail', () => {
  assert.equal(looksLikeCodeEmail('[GitHub] Please verify your device. Enter the verification code'), true);
  assert.equal(looksLikeCodeEmail('Lunch on Friday?'), false);
});

test('registrableDomain', () => {
  assert.equal(registrableDomain('app.datadoghq.com'), 'datadoghq.com');
  assert.equal(registrableDomain('accounts.google.co.uk'), 'google.co.uk');
  assert.equal(registrableDomain('evil.vercel.app'), 'evil.vercel.app');
  assert.equal(registrableDomain('acme.atlassian.net'), 'atlassian.net');
  assert.equal(registrableDomain('localhost'), 'localhost');
});

const level = (siteHost, senderEmail, senderName, trusted) => {
  const v = assess({ siteHost, senderEmail, senderName, trusted });
  return v.flag ? `${v.level}:${v.flag}` : v.level;
};

test('assess: verified', () => {
  assert.equal(level('github.com', 'noreply@github.com', 'GitHub'), 'verified');
  assert.equal(level('app.datadoghq.com', 'no-reply@dtdg.co', 'Datadog'), 'verified');
  assert.equal(level('acme.atlassian.net', 'noreply@id.atlassian.com', 'Atlassian'), 'verified');
  assert.equal(level('portal.acme.io', 'no-reply@mailer.example', 'Portal', [{ site: 'acme.io', sender: 'mailer.example' }]), 'verified');
});

test('assess: related needs a click', () => {
  assert.equal(level('app.acmehq.com', 'no-reply@acme-mail.net', 'Acme'), 'related');
  assert.equal(level('paypal.net', 'service@paypal.com', 'PayPal'), 'related');
});

test('assess: mismatch and warnings', () => {
  assert.equal(level('example.org', 'noreply@github.com', 'GitHub'), 'mismatch');
  assert.equal(level('githuh.com', 'noreply@github.com', 'GitHub'), 'mismatch:lookalike');
  assert.equal(level('github-login.com', 'noreply@github.com', 'GitHub'), 'mismatch:imitation');
  assert.equal(level('datadog-secure.com', 'no-reply@dtdg.co', 'Datadog'), 'mismatch:imitation');
  assert.equal(level('evil.vercel.app', 'noreply@vercel.com', 'Vercel'), 'mismatch');
  assert.equal(level('', 'noreply@github.com', 'GitHub'), 'unknown');
});
