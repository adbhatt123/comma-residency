// What the review page leans on: the seats and question numbers the list
// hands it, the check that stops one reviewer overwriting another, and a few
// rules the page's own files have to keep.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { NUMBERS, QUESTIONS, SEATS } from '../src/validate.js';
import { versionOf } from '../src/applications.js';
import { SIGN_OFF } from '../src/emails.js';
import { ADMIN, SECOND_ADMIN, boot, valid } from './helpers.js';

const only = async (app) => (await app.store.list())[0];
const file = (path) => readFile(new URL(path, import.meta.url), 'utf8');

// ---------- what the list carries ----------

test('the list hands the review page the seats, the question numbers and a version for each application', async () => {
  const app = await boot();
  await app.apply(valid());
  const cookie = app.cookieFor(ADMIN);
  const list = async () => (await app.call('GET', '/api/applications', { cookie })).json();

  let data = await list();
  assert.deepEqual(data.seats, SEATS);
  assert.deepEqual(data.numbers, NUMBERS);
  // The name the drafts are signed with comes from the emails themselves, and only to a signed-in reviewer.
  assert.equal(data.signOff, SIGN_OFF);
  assert.equal((await (await app.call('GET', '/api/config')).json()).signOff, undefined, 'the sign-off name is not in the public config');
  // Applying is not a reviewer's change, so a fresh application starts at nought.
  assert.equal(data.applications[0].version, 0);

  const { id } = await only(app);
  await app.call('POST', `/api/applications/${id}/status`, { cookie, body: { status: 'call' } });
  data = await list();
  assert.equal(data.applications[0].version, 1);

  await app.call('POST', `/api/applications/${id}/notes`, { cookie, body: { text: 'Worth a call.' } });
  data = await list();
  assert.equal(data.applications[0].version, 2);
  await app.close();
});

test('a version counts what reviewers did, not what the applicant or the service did', () => {
  assert.equal(versionOf({}), 0);
  assert.equal(versionOf({ history: [{ by: 'applicant' }, { by: 'service' }] }), 0);
  assert.equal(versionOf({ history: [{ by: 'applicant' }, { by: 'service' }, { by: ADMIN }, { by: SECOND_ADMIN }] }), 2);
});

test('every written question carries the number it has on the form', async () => {
  // The review page prints these numbers beside the answers, so "question 5"
  // has to mean the same thing on the form and in a reviewer's notes.
  for (const [, key] of QUESTIONS) assert.ok(NUMBERS[key], `${key} has no number`);
  const form = await file('../../index.html');
  for (const [key, number] of Object.entries(NUMBERS)) {
    // The label of a text question (for="f-key") or the legend of a choice (id="l-key"), then its number.
    const found = form.match(new RegExp(`(?:for="f-${key}"|id="l-${key}")[^>]*>\\s*(?:<span[^>]*>\\s*)?(\\d+)`));
    assert.ok(found, `the form has no numbered label for ${key}: the numbers on the form and NUMBERS in validate.js must agree`);
    assert.equal(Number(found[1]), number, `${key} is question ${found[1]} on the form`);
  }
});

// ---------- two reviewers, one application ----------

test('a decision made from a page that is out of date is refused and changes nothing', async () => {
  const app = await boot();
  await app.apply(valid());
  const { id } = await only(app);
  const first = app.cookieFor(ADMIN);
  const second = app.cookieFor(SECOND_ADMIN);
  const status = (cookie, body) => app.call('POST', `/api/applications/${id}/status`, { cookie, body });

  // Both reviewers have the application open as it first arrived.
  assert.equal((await status(second, { status: 'call', seen: 0 })).status, 200);

  const late = await status(first, { status: 'declined', seen: 0 });
  assert.equal(late.status, 409);
  const refusal = await late.json();
  assert.equal(refusal.error, 'changed_elsewhere');
  assert.match(refusal.message, /nothing was changed/);
  assert.equal((await only(app)).status, 'call');
  assert.equal((await only(app)).history.filter((e) => e.action === 'status').length, 1);

  // Once the page has the latest, the same press goes through.
  const again = await status(first, { status: 'declined', seen: 1 });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).application.version, 2);

  // A caller that says nothing about what it saw is let through, as before.
  assert.equal((await status(first, { status: 'call' })).status, 200);
  await app.close();
});

test('recording an email from a page that is out of date is refused', async () => {
  const app = await boot();
  await app.apply(valid());
  const { id } = await only(app);
  const first = app.cookieFor(ADMIN);
  const second = app.cookieFor(SECOND_ADMIN);
  const post = (path, cookie, body) => app.call('POST', `/api/applications/${id}/${path}`, { cookie, body });

  await post('status', first, { status: 'call', seen: 0 });
  // The other reviewer records the invite. The first one's page still shows it as not sent.
  assert.equal((await post('call', second, { action: 'sent', seen: 1 })).status, 200);
  const late = await post('call', first, { action: 'sent', seen: 1 });
  assert.equal(late.status, 409);
  assert.equal((await late.json()).error, 'changed_elsewhere');
  assert.equal((await only(app)).call.inviteSentBy, SECOND_ADMIN);

  await post('status', first, { status: 'approved', seen: 2 });
  const stale = await post('email', second, { kind: 'welcome', action: 'sent', seen: 2 });
  assert.equal(stale.status, 409);
  assert.equal((await only(app)).emails.welcome.sentAt, null);
  assert.equal((await post('email', second, { kind: 'welcome', action: 'sent', seen: 3 })).status, 200);
  await app.close();
});

test('notes are checked against the notes, so a decision made meanwhile does not block them', async () => {
  const app = await boot();
  await app.apply(valid());
  const { id } = await only(app);
  const first = app.cookieFor(ADMIN);
  const second = app.cookieFor(SECOND_ADMIN);
  const notes = (cookie, body) => app.call('POST', `/api/applications/${id}/notes`, { cookie, body });

  // The second reviewer decides while the first is still writing.
  await app.call('POST', `/api/applications/${id}/status`, { cookie: second, body: { status: 'call', seen: 0 } });
  app.clock.t += 60_000;
  const saved = await notes(first, { text: 'Strong on infrastructure.', seenNotesAt: null });
  assert.equal(saved.status, 200);
  const savedAt = (await saved.json()).application.notes.updatedAt;
  assert.ok(savedAt);

  // The second reviewer started typing before that save, and would wipe it out.
  app.clock.t += 60_000;
  const late = await notes(second, { text: 'Ask about the teammate.', seenNotesAt: null });
  assert.equal(late.status, 409);
  const refusal = await late.json();
  assert.equal(refusal.error, 'notes_changed');
  assert.match(refusal.message, /yours were not saved/);
  assert.equal((await only(app)).notes.text, 'Strong on infrastructure.');

  // Having seen the other notes, they can save over them.
  const merged = await notes(second, { text: 'Strong on infrastructure. Ask about the teammate.', seenNotesAt: savedAt });
  assert.equal(merged.status, 200);
  assert.equal((await only(app)).notes.updatedBy, SECOND_ADMIN);

  // A caller that says nothing about what it saw is let through, as before.
  assert.equal((await notes(first, { text: 'Replaced.' })).status, 200);
  await app.close();
});

test('the record of a sent email can be taken back after the decision has moved on', async () => {
  const app = await boot();
  await app.apply(valid());
  const { id } = await only(app);
  const cookie = app.cookieFor(ADMIN);
  const post = (path, body) => app.call('POST', `/api/applications/${id}/${path}`, { cookie, body });

  await post('status', { status: 'call' });
  await post('call', { action: 'sent' });
  await post('status', { status: 'approved' });
  await post('email', { kind: 'welcome', action: 'sent' });
  await post('status', { status: 'declined' });
  let saved = await only(app);
  assert.ok(saved.call.inviteSentAt);
  assert.ok(saved.emails.welcome.sentAt);

  // Neither record belongs to the stage this person is at now, and both can still be cleared.
  assert.equal((await post('call', { action: 'clear' })).status, 200);
  assert.equal((await post('email', { kind: 'welcome', action: 'clear' })).status, 200);
  saved = await only(app);
  assert.equal(saved.call.inviteSentAt, null);
  assert.equal(saved.emails.welcome.sentAt, null);
  assert.equal(saved.status, 'declined');
  await app.close();
});

test('a refused email record is worded the way the review page names things', async () => {
  const app = await boot();
  await app.apply(valid());
  const { id } = await only(app);
  const cookie = app.cookieFor(ADMIN);
  const email = async (kind) => (await app.call('POST', `/api/applications/${id}/email`, { cookie, body: { kind, action: 'sent' } })).json();

  // Nothing has been decided yet, so neither email can be recorded.
  const offer = await email('welcome');
  assert.equal(offer.error, 'wrong_status');
  assert.match(offer.message, /^An offer email can only be recorded for someone under Offer made, so nothing was changed\.$/);
  const no = await email('decline');
  assert.match(no.message, /^A not this time email can only be recorded for someone under Not this time, so nothing was changed\.$/);
  // The names the service keeps the two emails and stages under never reach a reviewer.
  for (const said of [offer.message, no.message]) assert.doesNotMatch(said, /welcome|decline|approved/i);

  await app.call('POST', `/api/applications/${id}/status`, { cookie, body: { status: 'approved' } });
  assert.ok((await email('welcome')).application.emails.welcome.sentAt);
  assert.match((await email('welcome')).message, /^An offer email is already on record/);
  await app.close();
});

// ---------- the page's own files ----------

test('the review page gives each email one name, and never calls one a note', async () => {
  const js = await file('../public/review.js');
  for (const name of ['Call invite', 'Offer email', 'Not this time email']) assert.ok(js.includes(`title: '${name}'`), `no step is titled ${name}`);
  for (const write of ['Write the invite in Gmail', 'Write the offer in Gmail', 'Write the email in Gmail']) assert.ok(js.includes(write), `no button reads ${write}`);
  for (const chip of ['Call invite not sent', 'Offer email not sent', 'Email not sent']) assert.ok(js.includes(`'${chip}'`), `no chip reads ${chip}`);
  assert.doesNotMatch(js, /Write the note|Note not sent|the note to/, 'an email is called a note');
});

test('the single-key shortcuts can be turned off, and the legend names every key', async () => {
  const js = await file('../public/review.js');
  assert.match(js, /Turn keys off/);
  assert.match(js, /Turn keys on/);
  // Remembered in this browser, and read before any key is acted on.
  assert.match(js, /localStorage\.setItem\(KEYS_KEY/);
  for (const key of ['J', 'K', 'D', '/', 'Esc']) assert.ok(js.includes(`key('${key}')`), `the legend does not show ${key}`);
});


test('the review page keeps every colour in one place, and uses every one it names', async () => {
  const css = await file('../public/review.css');
  const rootBlock = css.match(/:root\s*\{[^}]*\}/);
  assert.ok(rootBlock, 'review.css has no :root block');
  const rest = css.replace(rootBlock[0], '');
  assert.deepEqual(rest.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|color-mix)\(/gi) || [], [], 'a colour is written outside :root');

  const defined = [...rootBlock[0].matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]);
  const used = new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]));
  assert.deepEqual(defined.filter((name) => !used.has(name)), [], 'a token is defined and never used');
  assert.deepEqual([...used].filter((name) => !defined.includes(name)), [], 'a token is used and never defined');
});

test('the review page has the two regions its announcements are written to', async () => {
  const html = await file('../public/review.html');
  assert.match(html, /<p[^>]*id="live"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(html, /<p[^>]*id="alarm"[^>]*role="alert"/);
  // They sit outside the part of the page that is redrawn, or a redraw would cut them off.
  assert.ok(html.indexOf('id="live"') > html.indexOf('</main>'));
});

test('the review page files use no long dashes', async () => {
  for (const name of ['review.html', 'review.css', 'review.js']) {
    const text = await file(`../public/${name}`);
    assert.equal(/[–—]/.test(text), false, `${name} has an en dash or an em dash`);
  }
});

test('the review page files are sent compressed to a browser that asks, and plain to one that does not', async () => {
  const { gunzipSync } = await import('node:zlib');
  const { readFile } = await import('node:fs/promises');
  const app = await boot();
  const onDisk = await readFile(new URL('../public/review.js', import.meta.url));
  const plain = await fetch(`${app.base}/review.js`, { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.deepEqual(Buffer.from(await plain.arrayBuffer()), onDisk);
  const res = await new Promise((resolve, reject) => {
    import('node:http').then(({ get }) => get(`${app.base}/review.js`, { headers: { 'Accept-Encoding': 'gzip' } }, (r) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => resolve({ headers: r.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject));
  });
  assert.equal(res.headers['content-encoding'], 'gzip');
  assert.equal(res.headers.vary, 'Accept-Encoding');
  assert.ok(res.body.length < onDisk.length / 2);
  assert.deepEqual(gunzipSync(res.body), onDisk);
  await app.close();
});

test('the list of applications is sent compressed to a browser that asks', async () => {
  const { gunzipSync } = await import('node:zlib');
  const app = await boot();
  await app.apply(valid());
  const cookie = app.cookieFor(ADMIN);
  const res = await new Promise((resolve, reject) => {
    import('node:http').then(({ get }) => get(`${app.base}/api/applications`, { headers: { 'Accept-Encoding': 'gzip', Cookie: cookie } }, (r) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject));
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-encoding'], 'gzip');
  assert.equal(res.headers.vary, 'Accept-Encoding');
  assert.equal(JSON.parse(gunzipSync(res.body).toString()).applications.length, 1);
  await app.close();
});

test('the three decisions keep fixed places, and going back is kept apart from them', async () => {
  const js = await readFile(new URL('../public/review.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/review.css', import.meta.url), 'utf8');
  // Call, Offer, Not this time: always three, always in that order. The current one is a mark, not a button.
  const row = js.match(/h\('div', \{ class: 'actions' \},\s*slot\('call', [^\n]*\),\s*slot\('approved', 'Offer a seat'\),\s*slot\('declined', 'Not this time'\)\)/);
  assert.ok(row, 'three slots in a fixed order');
  assert.match(js, /h\('span', \{ class: 'btn here', 'aria-current': 'true' \}/);
  assert.match(css, /\.decision \.actions \{ display: grid; grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\) minmax\(0, 1\.08fr\); \}/);
  assert.match(js, /label: 'Back to new',\s*busy: BUSY\.pending,\s*quiet: true,/);
  // Who else is up for the seat is said in the panel, and stays in the phone bar.
  assert.match(js, /`Also up for \$\{seat\}: `/);
  assert.match(css, /\.decision \.meta\.seat-line \{ display: block;/);
  // The sign-off note is its own line, so the phone bar keeps it.
  assert.match(js, /h\('p', \{ class: 'meta nudge signed' \}, signedHint\(\)\)/);
});

test('the review view is told when the list was cut off, and not otherwise', async () => {
  const { LIST_LIMIT } = await import('../src/store.js');
  const app = await boot();
  await app.apply(valid());
  const cookie = app.cookieFor(ADMIN);
  const first = await (await app.call('GET', '/api/applications', { cookie })).json();
  assert.equal(first.cutOff, false);
  assert.equal(first.listLimit, LIST_LIMIT);
  const [one] = await app.store.list();
  const many = (n) => async () => Array.from({ length: n }, (_, i) => ({ ...one, id: `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000` }));
  app.store.list = many(LIST_LIMIT);
  const exact = await (await app.call('GET', '/api/applications', { cookie })).json();
  assert.equal(exact.cutOff, false, 'exactly the limit hides nothing');
  assert.equal(exact.applications.length, LIST_LIMIT);
  app.store.list = many(LIST_LIMIT + 1);
  const full = await (await app.call('GET', '/api/applications', { cookie })).json();
  assert.equal(full.cutOff, true);
  assert.equal(full.applications.length, LIST_LIMIT);
  const js = await readFile(new URL('../public/review.js', import.meta.url), 'utf8');
  assert.match(js, /Only the newest \$\{state\.cutOff\.toLocaleString\('en-US'\)\} applications are shown/);
  await app.close();
});
