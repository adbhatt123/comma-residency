import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THANKS } from '../src/server.js';
import { CHOICE_FIELDS, FACTS, FIELDS, LIMITS, QUESTIONS, REQUIRED_FIELDS } from '../src/validate.js';
import { ADMIN, OUTSIDER, SECOND_ADMIN, SITE, boot, valid } from './helpers.js';

const only = async (app) => (await app.store.list())[0];

// ---------- applying ----------

test('applying saves a pending application and nothing more', async () => {
  const app = await boot();
  const res = await app.apply(valid());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, message: THANKS });
  assert.equal(THANKS, 'Thanks for applying. We read every application ourselves and will email you by January 18.');
  assert.equal(res.headers.get('set-cookie'), null, 'applying signs nobody in');

  const saved = await app.store.list();
  assert.equal(saved.length, 1);
  const doc = saved[0];
  assert.equal(doc.status, 'pending');
  assert.equal(doc.review, null);
  assert.equal(doc.invitation.status, 'not_sent');
  assert.equal(doc.notes.text, '');
  assert.equal(doc.createdAt, '2026-11-19T15:00:00.000Z');
  assert.deepEqual(doc.answers, { ...valid(), linkedinUrl: 'https://linkedin.com/in/test-applicant' });
  assert.equal(doc.emailKey, 'test.applicant@example.org');
  await app.close();
});

test('an applicant cannot set their own status or invitation', async () => {
  const app = await boot();
  await app.apply(valid({ status: 'approved', invitation: { status: 'joined' }, review: { by: 'me' }, id: 'x', notes: { text: 'hi' } }));
  const doc = await only(app);
  assert.equal(doc.status, 'pending');
  assert.equal(doc.invitation.status, 'not_sent');
  assert.equal(doc.review, null);
  assert.equal(doc.notes.text, '');
  assert.deepEqual(Object.keys(doc.answers).sort(), Object.keys(valid()).sort());
  await app.close();
});

test('a submission missing any required field is rejected and not stored', async () => {
  const app = await boot({ APPLY_PER_IP: '100' });
  assert.equal(REQUIRED_FIELDS.length, 16);
  for (const field of REQUIRED_FIELDS) {
    const res = await app.apply(valid({ [field]: ' ' }));
    assert.equal(res.status, 422, field);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.deepEqual(Object.keys(body.errors), [field]);
  }
  // A team of two has one more required answer: who the teammate is.
  const pair = await app.apply(valid({ team: 'Me and one teammate', teammate: ' ' }));
  assert.equal(pair.status, 422);
  assert.deepEqual(Object.keys((await pair.json()).errors), ['teammate']);
  // An answer that is not one of the choices on the page is a mistake too.
  const choice = await app.apply(valid({ seat: 'A seat of my own' }));
  assert.equal(choice.status, 422);
  assert.deepEqual(Object.keys((await choice.json()).errors), ['seat']);
  assert.equal((await app.store.list()).length, 0);
  await app.close();
});

test('the optional fields may be left empty, and the application is stored', async () => {
  const app = await boot();
  const optional = FIELDS.filter((f) => !REQUIRED_FIELDS.includes(f));
  assert.deepEqual(optional, ['links', 'teammate', 'raised']);
  const blank = Object.fromEntries(optional.map((f) => [f, ' ']));
  const res = await app.apply(valid(blank));
  assert.equal(res.status, 200);
  const doc = await only(app);
  for (const field of optional) assert.equal(doc.answers[field], '', field);
  assert.deepEqual(Object.keys(doc.answers).sort(), [...FIELDS].sort(), 'every field is stored, empty or not');
  await app.close();
});

test('an application filled to every limit in three-byte characters is accepted, not refused as too large', async () => {
  const app = await boot();
  const han = (n) => '漢'.repeat(n);
  const full = valid({ team: 'Me and one teammate' });
  for (const field of FIELDS.filter((f) => !CHOICE_FIELDS.includes(f))) full[field] = han(LIMITS[field]);
  // Two fields have a shape to keep. The email is three-byte characters up to
  // its domain. A profile link is stored percent-encoded, so plain letters are
  // what makes the longest one a person can send.
  full.email = `${han(LIMITS.email - '@example.org'.length)}@example.org`;
  full.linkedinUrl = `https://linkedin.com/in/${'a'.repeat(LIMITS.linkedinUrl - 'https://linkedin.com/in/'.length)}`;

  const bytes = Buffer.byteLength(JSON.stringify(full));
  const res = await app.apply(full);
  assert.equal(res.status, 200, `an application of ${bytes} bytes got ${res.status}`);
  assert.deepEqual(await res.json(), { ok: true, message: THANKS });

  const doc = await only(app);
  for (const field of FIELDS) {
    if (CHOICE_FIELDS.includes(field)) assert.equal(doc.answers[field], full[field], field);
    else assert.equal(doc.answers[field].length, LIMITS[field], `${field} is stored whole, at its limit`);
  }
  assert.equal(doc.answers.workingOn, han(LIMITS.workingOn));
  await app.close();
});

test('only the residency site may post from a browser', async () => {
  const app = await boot();
  const ok = await app.apply(valid());
  assert.equal(ok.headers.get('access-control-allow-origin'), SITE);
  const other = await app.apply(valid(), { Origin: 'https://evil.example' });
  assert.equal(other.status, 403);
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  const preflight = await fetch(app.base + '/api/apply', { method: 'OPTIONS', headers: { Origin: SITE, 'Access-Control-Request-Method': 'POST' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), SITE);
  assert.equal((await app.store.list()).length, 1);
  await app.close();
});

// The rest of this rule is in test/spamcheck.test.js.
test('the hidden field never drops an application', async () => {
  const app = await boot();
  const res = await app.apply(valid({ leave_blank: 'http://spam.example' }));
  assert.equal(res.status, 200);
  const saved = await app.store.list();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].status, 'pending');
  assert.deepEqual(saved[0].spamCheck, { tripped: true });
  await app.close();
});

test('repeated submissions from one address are slowed down', async () => {
  const app = await boot({ APPLY_PER_IP: '3' });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await app.apply(valid({ email: `a${i}@example.org` }))).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  app.clock.t += 11 * 60_000;
  assert.equal((await app.apply(valid())).status, 200, 'allowed again after the window');
  assert.equal((await app.store.list()).length, 4);
  await app.close();
});

test('oversized and malformed bodies are refused', async () => {
  const app = await boot();
  assert.equal((await app.apply(valid({ workingOn: 'x'.repeat(40_000) }))).status, 413);
  const bad = await fetch(app.base + '/api/apply', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE }, body: '{nope' });
  assert.equal(bad.status, 400);
  const text = await fetch(app.base + '/api/apply', { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: SITE }, body: 'hi' });
  assert.equal(text.status, 415);
  assert.equal((await fetch(app.base + '/api/apply')).status, 405);
  assert.equal((await app.store.list()).length, 0);
  await app.close();
});

test('the form still works without JavaScript', async () => {
  const app = await boot();
  const post = (data) => fetch(app.base + '/api/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: SITE },
    body: new URLSearchParams(data).toString(),
  });
  const res = await post(valid());
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const received = await res.text();
  assert.ok(received.includes(THANKS));
  assert.ok(received.includes('<a href="https://residency.comma.vc/">Back to the residency page</a>'), 'the way back leads to the residency page');
  const bad = await post(valid({ email: '', fullName: '<script>alert(1)</script>' }));
  assert.equal(bad.status, 422);
  const page = await bad.text();
  assert.ok(page.includes('Please enter your email address.'));
  assert.ok(!page.includes('<script>alert'));
  assert.equal((await app.store.list()).length, 1);
  await app.close();
});

// ---------- privacy and access ----------

test('applications cannot be read without signing in', async () => {
  const app = await boot();
  await app.apply(valid());
  const paths = ['/api/applications', '/api/session'];
  for (const path of paths) {
    const res = await app.call('GET', path);
    assert.equal(res.status, 401, path);
    assert.ok(!(await res.text()).includes('example.org'), 'no applicant data leaks');
  }
  const id = (await only(app)).id;
  for (const [path, body] of [[`/api/applications/${id}/status`, { status: 'approved' }], [`/api/applications/${id}/notes`, { text: 'x' }], [`/api/applications/${id}/invitation`, { action: 'sent' }]]) {
    assert.equal((await app.call('POST', path, { body })).status, 401, path);
  }
  assert.equal((await only(app)).status, 'pending');
  await app.close();
});

test('forged or expired sessions are refused', async () => {
  const app = await boot();
  const good = app.cookieFor(ADMIN);
  assert.equal((await app.call('GET', '/api/applications', { cookie: good })).status, 200);
  assert.equal((await app.call('GET', '/api/applications', { cookie: good.slice(0, -3) + 'abc' })).status, 401);
  assert.equal((await app.call('GET', '/api/applications', { cookie: 'residency_review=' + Buffer.from(JSON.stringify({ e: ADMIN, x: 9e15 })).toString('base64url') + '.AAAA' })).status, 401);
  // A session is read from this service's own cookie only: the same signed value under another name is nobody.
  assert.equal((await app.call('GET', '/api/applications', { cookie: good.replace('residency_review=', 'homology_review=') })).status, 401);
  app.clock.t += 2 * 3600_000;
  assert.equal((await app.call('GET', '/api/applications', { cookie: good })).status, 401, 'expired');
  await app.close();
});

test('a signed-in Google account that is not on the list gets nothing', async () => {
  const app = await boot({}, { identities: { 'tok-admin': { email: ADMIN }, 'tok-outsider': { email: OUTSIDER } } });
  await app.apply(valid());

  const refused = await app.call('POST', '/api/session', { body: { credential: 'tok-outsider' } });
  assert.equal(refused.status, 403);
  assert.equal(refused.headers.get('set-cookie'), null);

  const fake = await app.call('POST', '/api/session', { body: { credential: 'made-up-token' } });
  assert.equal(fake.status, 401);
  assert.equal(fake.headers.get('set-cookie'), null);

  // Even a correctly signed session for a non-admin address is refused.
  assert.equal((await app.call('GET', '/api/applications', { cookie: app.cookieFor(OUTSIDER) })).status, 403);

  const ok = await app.call('POST', '/api/session', { body: { credential: 'tok-admin' } });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const list = await app.call('GET', '/api/applications', { cookie: cookie.split(';')[0] });
  assert.equal((await list.json()).applications.length, 1);
  await app.close();
});

test('removing a reviewer from the list takes effect immediately', async () => {
  const app = await boot();
  const cookie = app.cookieFor(SECOND_ADMIN);
  assert.equal((await app.call('GET', '/api/applications', { cookie })).status, 200);
  app.cfg.adminEmails.splice(app.cfg.adminEmails.indexOf(SECOND_ADMIN), 1);
  assert.equal((await app.call('GET', '/api/applications', { cookie })).status, 403);
  await app.close();
});

test('changes must come from the review page itself', async () => {
  const app = await boot();
  await app.apply(valid());
  const id = (await only(app)).id;
  const cookie = app.cookieFor(ADMIN);
  const body = { status: 'approved' };
  assert.equal((await app.call('POST', `/api/applications/${id}/status`, { cookie, body, review: false })).status, 403, 'missing header');
  assert.equal((await app.call('POST', `/api/applications/${id}/status`, { cookie, body, review: false, headers: { 'X-Homology-Review': '1' } })).status, 403, 'a header by another name');
  assert.equal((await app.call('POST', `/api/applications/${id}/status`, { cookie, body, review: false, headers: { 'X-Residency-Review': '0' } })).status, 403, 'the header with another value');
  assert.equal((await app.call('POST', `/api/applications/${id}/status`, { cookie, body, headers: { Origin: 'https://evil.example' } })).status, 403, 'other site');
  assert.equal((await only(app)).status, 'pending');
  const list = await app.call('GET', '/api/applications', { cookie, headers: { Origin: 'https://evil.example' } });
  assert.equal(list.headers.get('access-control-allow-origin'), null, 'other sites cannot read responses');
  await app.close();
});

test('local sign-in does not exist unless switched on, and never in production', async () => {
  const off = await boot();
  assert.equal((await off.call('POST', '/api/dev-session', { body: { email: ADMIN } })).status, 404);
  assert.equal((await (await off.call('GET', '/api/config')).json()).devLogin, false);
  await off.close();
  const on = await boot({ ALLOW_DEV_LOGIN: '1' });
  assert.equal((await on.call('POST', '/api/dev-session', { body: { email: OUTSIDER } })).status, 403);
  assert.equal((await on.call('POST', '/api/dev-session', { body: { email: ADMIN } })).status, 200);
  await on.close();
});

test('the review page shell holds no applicant data', async () => {
  const app = await boot();
  await app.apply(valid());
  for (const path of ['/review', '/review.js', '/review.css', '/api/config']) {
    const res = await fetch(app.base + path);
    assert.equal(res.status, 200, path);
    const text = await res.text();
    assert.ok(!text.includes('Test Applicant') && !text.includes('example.org'), path);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
  const page = await fetch(app.base + '/review');
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  await app.close();
});

// ---------- applying, approval and invitation stay separate ----------

test('review, notes and invitation are separate, ordered and attributed', async () => {
  const app = await boot();
  await app.apply(valid());
  const id = (await only(app)).id;
  const first = app.cookieFor(ADMIN);
  const second = app.cookieFor(SECOND_ADMIN);
  const post = async (cookie, path, body) => {
    const res = await app.call('POST', `/api/applications/${id}/${path}`, { cookie, body });
    return { status: res.status, body: await res.json() };
  };

  // Not approved yet: no invitation can be recorded.
  let r = await post(first, 'invitation', { action: 'sent' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'not_approved');
  assert.equal((await only(app)).invitation.status, 'not_sent');

  // Declined: still no invitation.
  app.clock.t += 60_000;
  r = await post(first, 'status', { status: 'declined' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.application.review, { by: ADMIN, at: '2026-11-19T15:01:00.000Z' });
  assert.equal((await post(first, 'invitation', { action: 'sent' })).status, 409);
  assert.equal((await post(first, 'invitation', { action: 'joined' })).status, 409);

  // A second reviewer approves. Approval alone invites nobody.
  app.clock.t += 60_000;
  r = await post(second, 'status', { status: 'approved' });
  assert.equal(r.body.application.status, 'approved');
  assert.deepEqual(r.body.application.review, { by: SECOND_ADMIN, at: '2026-11-19T15:02:00.000Z' });
  assert.equal(r.body.application.invitation.status, 'not_sent');
  assert.equal((await post(second, 'invitation', { action: 'joined' })).status, 409, 'cannot skip the invitation');

  // Notes are saved with who and when.
  r = await post(first, 'notes', { text: '  Strong fit. Introduce to the trials group.  ' });
  assert.deepEqual(r.body.application.notes, { text: 'Strong fit. Introduce to the trials group.', updatedBy: ADMIN, updatedAt: '2026-11-19T15:02:00.000Z' });
  assert.equal((await post(first, 'notes', { text: 'x'.repeat(5001) })).status, 400);

  // The explicit invitation step, recorded separately from the approval.
  app.clock.t += 60_000;
  r = await post(first, 'invitation', { action: 'sent' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.application.invitation, {
    status: 'sent', method: 'manual', sentBy: ADMIN, sentAt: '2026-11-19T15:03:00.000Z', joinedRecordedBy: null, joinedAt: null,
  });
  assert.deepEqual(r.body.application.review, { by: SECOND_ADMIN, at: '2026-11-19T15:02:00.000Z' }, 'approval record untouched');
  assert.equal((await post(first, 'invitation', { action: 'sent' })).status, 409, 'not twice');

  // While an invitation is on record the decision cannot be quietly reversed.
  r = await post(first, 'status', { status: 'declined' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'invitation_on_record');

  r = await post(second, 'invitation', { action: 'joined' });
  assert.equal(r.body.application.invitation.status, 'joined');
  assert.equal(r.body.application.invitation.joinedRecordedBy, SECOND_ADMIN);

  r = await post(first, 'invitation', { action: 'clear' });
  assert.equal(r.body.application.invitation.status, 'not_sent');
  assert.equal((await post(first, 'status', { status: 'declined' })).status, 200);

  const doc = await only(app);
  assert.deepEqual(doc.answers, { ...valid(), linkedinUrl: 'https://linkedin.com/in/test-applicant' }, 'answers never change');
  assert.deepEqual(doc.history.map((e) => [e.by, e.action, e.to || '']), [
    ['applicant', 'submitted', ''],
    [ADMIN, 'status', 'declined'],
    [SECOND_ADMIN, 'status', 'approved'],
    [ADMIN, 'notes', ''],
    [ADMIN, 'invitation', 'sent'],
    [SECOND_ADMIN, 'invitation', 'joined'],
    [ADMIN, 'invitation', 'not_sent'],
    [ADMIN, 'status', 'declined'],
  ]);

  assert.equal((await post(first, 'status', { status: 'banana' })).status, 400);
  assert.equal((await post(first, 'invitation', { action: 'banana' })).status, 409, 'declined: nothing but clear is possible');
  assert.equal((await app.call('POST', '/api/applications/00000000-0000-4000-8000-000000000000/status', { cookie: first, body: { status: 'approved' } })).status, 404);
  await app.close();
});

test('no step of the flow contacts Slack or any other outside service', async () => {
  const app = await boot();
  const real = globalThis.fetch;
  const outbound = [];
  globalThis.fetch = (url, ...rest) => {
    if (!String(url).startsWith(app.base)) outbound.push(String(url));
    return real(url, ...rest);
  };
  try {
    await app.apply(valid());
    const id = (await only(app)).id;
    const cookie = app.cookieFor(ADMIN);
    for (const [path, body] of [['status', { status: 'approved' }], ['invitation', { action: 'sent' }], ['invitation', { action: 'joined' }]]) {
      assert.equal((await app.call('POST', `/api/applications/${id}/${path}`, { cookie, body })).status, 200);
    }
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(outbound, []);
  await app.close();
});

test('the service never publishes an invitation link', async () => {
  // The workspace is a setting with no default. With it set, the page is told
  // where members sign in and where an admin invites by hand, and nothing else.
  const app = await boot({ SLACK_WORKSPACE_URL: 'https://example.slack.com/' });
  const config = await (await fetch(app.base + '/api/config')).json();
  assert.deepEqual(config.slack, {
    workspaceUrl: 'https://example.slack.com',
    invitePeopleUrl: 'https://example.slack.com/admin/invites',
    integration: 'manual',
  });
  // With it unset, as the residency runs, no workspace is named at all.
  const bare = await boot();
  assert.equal((await (await fetch(bare.base + '/api/config')).json()).slack.workspaceUrl, '');
  for (const server of [app, bare]) {
    for (const path of ['/review', '/review.js', '/api/config']) {
      const text = await (await fetch(server.base + path)).text();
      assert.ok(!/shared_invite|join\.slack\.com/.test(text), path);
      assert.ok(!/homologybio/i.test(text), `${path} names no workspace of its own`);
    }
  }
  await app.close();
  await bare.close();
});

test('logs record events without applicant answers', async () => {
  const app = await boot();
  await app.apply(valid());
  const joined = app.logs.join('\n');
  assert.match(joined, /application\.submitted/);
  assert.ok(!joined.includes('example.org') && !joined.includes('Test Applicant') && !joined.includes('oncology'));
  await app.close();
});

test('the review page is told the questions and the facts, and each one is a field of the form', async () => {
  const app = await boot();
  await app.apply(valid());
  const list = await (await app.call('GET', '/api/applications', { cookie: app.cookieFor(ADMIN) })).json();
  for (const name of ['questions', 'facts']) {
    assert.ok(Array.isArray(list[name]) && list[name].length > 0, name);
    for (const entry of list[name]) {
      assert.ok(Array.isArray(entry) && entry.length === 2, `${name}: a label and a field`);
      const [label, key] = entry;
      assert.ok(typeof label === 'string' && label.trim().length > 0, `${name}: ${key} has a label`);
      assert.ok(FIELDS.includes(key), `${name}: "${key}" is not a field of the form`);
      assert.ok(Object.hasOwn(list.applications[0].answers, key), `${name}: "${key}" is not among the saved answers`);
    }
  }
  assert.deepEqual(list.questions, QUESTIONS);
  assert.deepEqual(list.facts, FACTS);
  // No answer is drawn twice, and none is left out: the page shows the name,
  // the email and the LinkedIn profile itself, and everything else from these lists.
  const keys = [...list.questions, ...list.facts].map(([, key]) => key);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual([...keys, 'fullName', 'email', 'linkedinUrl'].sort(), [...FIELDS].sort());
  await app.close();
});

test('a repeat application from the same email is kept and flagged for reviewers', async () => {
  const app = await boot();
  await app.apply(valid());
  app.clock.t += 1000;
  await app.apply(valid({ email: 'TEST.applicant@example.org', workingOn: 'A newer answer.' }));
  const list = await (await app.call('GET', '/api/applications', { cookie: app.cookieFor(ADMIN) })).json();
  assert.equal(list.applications.length, 2);
  assert.deepEqual(list.applications.map((a) => a.otherApplications), [1, 1]);
  assert.equal(list.applications[0].answers.workingOn, 'A newer answer.', 'newest first');
  await app.close();
});

test('until Google sign-in is configured, nobody can get into the review view', async () => {
  const app = await boot({ K_SERVICE: 'comma-residency', STORE: 'firestore' }, { identities: {} });
  assert.equal(app.cfg.production, true);
  assert.equal(app.cfg.googleClientId, '');
  await app.apply(valid());
  assert.equal((await app.store.list()).length, 1, 'applications are still received');
  assert.equal((await app.call('POST', '/api/session', { body: { credential: 'anything' } })).status, 401);
  assert.equal((await app.call('POST', '/api/dev-session', { body: { email: ADMIN } })).status, 404);
  assert.equal((await app.call('GET', '/api/applications')).status, 401);
  const config = await (await fetch(app.base + '/api/config')).json();
  assert.equal(config.devLogin, false);
  await app.close();
});

test('a failed save or an oversized body still answers the page with CORS headers', async () => {
  const app = await boot();
  const headers = { 'Content-Type': 'application/json', Origin: SITE };
  const create = app.store.create;
  app.store.create = async () => { throw new Error('store down'); };
  const failed = await fetch(`${app.base}/api/apply`, { method: 'POST', headers, body: JSON.stringify(valid()) });
  app.store.create = create;
  assert.equal(failed.status, 500);
  assert.equal(failed.headers.get('access-control-allow-origin'), SITE);
  const big = await fetch(`${app.base}/api/apply`, { method: 'POST', headers, body: JSON.stringify({ ...valid(), workingOn: 'x'.repeat(40_000) }) });
  assert.equal(big.status, 413);
  assert.equal(big.headers.get('access-control-allow-origin'), SITE);
  const stranger = await fetch(`${app.base}/api/apply`, { method: 'POST', headers: { ...headers, Origin: 'https://elsewhere.example' }, body: JSON.stringify(valid()) });
  assert.equal(stranger.status, 403);
  assert.equal(stranger.headers.get('access-control-allow-origin'), null);
  await app.close();
});

test('a path that cannot be parsed is refused, and the service keeps answering', async () => {
  const { request } = await import('node:http');
  const app = await boot();
  const raw = (path) => new Promise((resolve, reject) => {
    const { hostname, port } = new URL(app.base);
    request({ hostname, port, path, method: 'GET' }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject).end();
  });
  for (const path of ['//', '//[', '//a:b:c', '///x']) assert.equal(await raw(path), 400, path);
  assert.equal(await raw('/health?x=//'), 200);
  assert.equal(await raw('/review#//'), 200);
  assert.equal((await fetch(`${app.base}/health`)).status, 200);
  await app.close();
});

test('a handler that throws is answered with a 500, and the server keeps going', async () => {
  const { createServer } = await import('node:http');
  const { guarded } = await import('../src/server.js');
  const logged = [];
  let calls = 0;
  const server = createServer(guarded(async (req, res) => {
    calls += 1;
    if (calls === 1) throw new Error('boom');
    if (calls === 2) return Promise.reject(new Error('later'));
    res.end('fine');
  }, { error: (line) => logged.push(line) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const _ of [1, 2]) {
    const res = await fetch(base);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { ok: false, error: 'server_error' });
  }
  assert.equal(await (await fetch(base)).text(), 'fine');
  assert.equal(logged.length, 2);
  await new Promise((r) => server.close(r));
});
