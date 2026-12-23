// The public page (index.html) and the service agree on every field. The page
// is plain HTML with no build step, so nothing else keeps the two in step.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { ASKED, BAD_LINK, NOT_A_PROFILE, FIELDS, LIMITS, REQUIRED_FIELDS, CHOICE_FIELDS, SPEC, TEAM, validateApplication } from '../src/validate.js';
import { DECISION_DATE } from '../src/emails.js';
import { TRAP_FIELDS, THANKS } from '../src/server.js';
import { boot, valid, SITE } from './helpers.js';

const page = await readFile(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8');
const form = page.match(/<form[^>]*id="apply-form"[^>]*>([\s\S]*?)<\/form>/);
assert.ok(form, 'the page has the application form');

const attrs = (tag) => {
  const out = {};
  for (const [, name, , value] of tag.matchAll(/\s([a-z][a-z0-9-]*)(="([^"]*)")?/gi)) out[name] = value === undefined ? true : value;
  return out;
};
const unescape = (text) => text.replace(/&rsquo;/g, '’').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const controls = [...form[1].matchAll(/<(input|textarea)\b([^>]*)>/g)].map(([, tag, rest]) => ({ tag, ...attrs(rest) }));
const named = (name) => controls.filter((c) => c.name === name);
const holders = Object.fromEntries(
  [...form[1].matchAll(/<(?:div|fieldset)\b([^>]*data-field="[^"]*"[^>]*)>/g)].map(([, rest]) => {
    const a = attrs(rest);
    return [a['data-field'], a];
  }),
);

test('the form has one control for every field the service knows, and nothing else', () => {
  const names = [...new Set(controls.map((c) => c.name))];
  assert.deepEqual(names.sort(), [...FIELDS, TRAP_FIELDS[0]].sort());
  assert.deepEqual(Object.keys(holders).sort(), [...FIELDS].sort());
});

test('each choice on the page offers exactly the answers the service accepts, in the same order', () => {
  for (const field of CHOICE_FIELDS) {
    const radios = named(field);
    assert.ok(radios.every((r) => r.type === 'radio'), `${field} is a set of radio buttons`);
    assert.deepEqual(radios.map((r) => r.value), SPEC[field].options, field);
  }
});

test('each text field on the page stops at the length the service allows', () => {
  for (const field of FIELDS.filter((f) => !CHOICE_FIELDS.includes(f))) {
    const [control, ...more] = named(field);
    assert.equal(more.length, 0, `${field} appears once`);
    assert.equal(Number(control.maxlength), LIMITS[field], field);
  }
});

test('the page marks as required exactly the fields the service asks for, with the same message', () => {
  for (const field of FIELDS) {
    const required = named(field).some((c) => c.required === true);
    assert.equal(required, field in ASKED, `${field} required`);
    const message = holders[field]['data-msg'];
    if (field in ASKED) assert.equal(message, ASKED[field], `${field} message`);
    else assert.equal(message, undefined, `${field} is optional and has no "missing" message`);
  }
  // The page insists on everything the service requires, and on the money question as well.
  assert.deepEqual(Object.keys(ASKED), [...REQUIRED_FIELDS, 'raised']);
});

test('the page asks for a teammate in the same words as the service, for the same answer', () => {
  const { errors } = validateApplication(valid({ team: TEAM[1], teammate: '' }));
  assert.ok(errors.teammate);
  assert.ok(page.includes(`"${errors.teammate}"`), 'the page script carries the service\'s teammate message');
  assert.ok(page.includes(`var WITH_TEAMMATE = '${TEAM[1]}';`));
});

test('the page and the service give the same decision date', () => {
  assert.ok(THANKS.includes(DECISION_DATE));
  const thanks = page.match(/<p class="thanks"[^>]*>([\s\S]*?)<\/p>/);
  assert.ok(thanks, 'the page has a thank-you line');
  assert.ok(unescape(thanks[1]).includes(`by ${DECISION_DATE}`));
});

test('the page is the residency page: no dashes used as punctuation, nothing left from the page it was copied from', () => {
  assert.ok(!/[—–]/.test(page), 'no em or en dashes');
  assert.ok(!/homology/i.test(page));
  assert.ok(!/slack/i.test(page));
  assert.match(page, /<link rel="canonical" href="https:\/\/(residency\.comma\.vc|adbhatt123\.github\.io\/comma-residency)\/">/);
});

// The page lives at one of two addresses (see _tools/use-address.sh). Its three
// address tags and the CNAME file must all say the same one.
test('the page names one address everywhere, and the CNAME file matches it', async () => {
  const url = page.match(/<link rel="canonical" href="([^"]+)">/)[1];
  assert.ok(['https://residency.comma.vc/', 'https://adbhatt123.github.io/comma-residency/'].includes(url), url);
  const at = url.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  assert.match(page, new RegExp(`<meta property="og:url" content="${at}">`));
  assert.match(page, new RegExp(`<meta property="og:image" content="${at}og\\.png">`));
  let cname = null;
  try { cname = (await readFile(fileURLToPath(new URL('../../CNAME', import.meta.url)), 'utf8')).trim(); } catch { cname = null; }
  assert.equal(cname, url === 'https://residency.comma.vc/' ? 'residency.comma.vc' : null, 'CNAME is there only when the page names the domain');
});

test('the only address on the page is the one set on purpose, in one place', () => {
  // An address appears only when one is set in <body data-contact>. Empty it and there is none anywhere.
  const contact = page.match(/<body[^>]*data-contact="([^"]*)"/)[1];
  assert.ok(contact === '' || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contact), 'data-contact is empty or one address');
  assert.ok(!/mailto:/i.test(page.replace(/<script>[\s\S]*?<\/script>/g, '')), 'no address written into the markup');
  // Written once, in the attribute. The script puts it where it is shown, so changing it is one edit.
  assert.equal((page.match(/@comma\.vc/gi) || []).length, contact ? 1 : 0);
});

test('the page says when a reply comes, beside the Send button, with the service\'s date', () => {
  const before = page.match(/<p class="before-send[^"]*"[^>]*>([\s\S]*?)<\/p>/);
  assert.ok(before, 'the page has a line above the Send button');
  assert.ok(unescape(before[1]).includes(`by ${DECISION_DATE}`));
});

test('the review page is told the same decision date', async () => {
  const app = await boot();
  const config = await (await fetch(app.base + '/api/config')).json();
  assert.equal(config.decisionDate, DECISION_DATE);
  await app.close();
});

test('answers in progress are kept in the browser until they are sent, and the page says so', () => {
  assert.ok(page.includes('window.localStorage'), 'drafts outlive a closed tab');
  assert.ok(!page.includes('sessionStorage'));
  assert.match(page, /Your answers save in this browser as you type\. Nothing is sent until you press Send\./);
  assert.match(page, /id="draft-reset"/, 'there is a way to start over');
});

test('each long answer states its limit up front, as the service has it', () => {
  for (const field of FIELDS.filter((f) => LIMITS[f] >= 1000)) {
    const note = page.match(new RegExp(`<p class="count" id="c-${field}">([^<]*)</p>`));
    assert.ok(note, `${field} has a note under it`);
    assert.equal(note[1], `Up to ${LIMITS[field].toLocaleString('en-US')} characters`, field);
    assert.ok(named(field)[0]['aria-describedby'].split(' ').includes(`c-${field}`), `${field} reads its limit out`);
  }
});

test('the teammate line is reachable without JavaScript', () => {
  const holder = form[1].match(/<div\b[^>]*data-field="teammate"[^>]*>/);
  assert.ok(holder);
  assert.ok(!/\shidden\b/.test(holder[0]), 'the script hides it, the markup does not');
});

test('applications close with one switch on the page, and by themselves after the closing day', () => {
  const body = page.match(/<body\b([^>]*data-applications[^>]*)>/);
  assert.ok(body);
  const a = attrs(body[1]);
  assert.equal(a['data-applications'], 'open');
  const closes = Date.parse(a['data-closes']);
  // After the end of January 9 in New York, and before the calls start on January 11.
  assert.ok(closes >= Date.parse('2027-01-10T05:00:00Z'), 'not before the end of January 9 in New York');
  assert.ok(closes < Date.parse('2027-01-11T05:00:00Z'));
  assert.match(page, /\[data-applications="closed"\] \.when-open \{ display: none !important; \}/);
  assert.match(form[0], /class="form when-open"/, 'the form goes away when applications close');
  assert.match(page, /class="closed when-closed"/, 'and a line says so in its place');
});

test('a shared link shows a picture: the page names one, and it is in the repository at the size it claims', async () => {
  assert.match(page, /<meta property="og:image" content="https:\/\/[^"]+\/og\.png">/);
  const png = await readFile(fileURLToPath(new URL('../../og.png', import.meta.url)));
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
});

test('a page without JavaScript can post the longest valid application, in any language', async () => {
  const app = await boot();
  const han = (n) => '漢'.repeat(n);
  const full = valid({ team: TEAM[1] });
  for (const field of FIELDS.filter((f) => !CHOICE_FIELDS.includes(f))) full[field] = han(LIMITS[field]);
  full.email = `${han(LIMITS.email - '@example.org'.length)}@example.org`;
  full.linkedinUrl = `https://linkedin.com/in/${'a'.repeat(LIMITS.linkedinUrl - 'https://linkedin.com/in/'.length)}`;

  const body = new URLSearchParams({ ...full, [TRAP_FIELDS[0]]: '' }).toString();
  assert.ok(Buffer.byteLength(body) > 32 * 1024, 'this is larger than the limit for a normal post');
  const res = await fetch(app.base + '/api/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: SITE },
    body,
  });
  assert.equal(res.status, 200, `a form post of ${Buffer.byteLength(body)} bytes got ${res.status}`);
  const [doc] = await app.store.list();
  assert.equal(doc.answers.workingOn, han(LIMITS.workingOn));

  // The larger allowance is for form posts only, and it still has a ceiling.
  const huge = new URLSearchParams({ ...valid(), workingOn: 'x'.repeat(120_000) }).toString();
  const refused = await fetch(app.base + '/api/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: SITE },
    body: huge,
  });
  assert.equal(refused.status, 413);
  assert.equal((await app.apply(valid({ workingOn: 'x'.repeat(40_000) }))).status, 413);
  await app.close();
});

// ----- what the page does around the form -----

// The page has two scripts: a few lines beside the map, and the application's own.
const script = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).sort((a, b) => b.length - a.length)[0];

test('every field has a short name of its own for the still-to-do list', () => {
  const shorts = FIELDS.map((field) => holders[field]['data-short']);
  for (const [i, short] of shorts.entries()) assert.ok(short, `${FIELDS[i]} has a short name`);
  assert.equal(new Set(shorts).size, shorts.length, 'no two fields share a name');
  assert.match(form[1], /<div class="todo" id="todo"[^>]*\shidden>/, 'the list is not shown until a Send falls short');
});

test('the form is in four parts, and each is linked from beside it', () => {
  const parts = [...form[1].matchAll(/<h3 class="part[^"]*" id="(part-[a-z]+)">/g)].map((m) => m[1]);
  assert.equal(parts.length, 4);
  for (const id of parts) {
    assert.ok(page.includes(`<a href="#${id}">`), `${id} is linked`);
    assert.ok(page.includes(`id="left-${id}"`), `${id} says how much is left`);
  }
});

test('an answer box grows with the answer, with and without browser support', () => {
  assert.match(page, /textarea \{[^}]*field-sizing: content;/);
  assert.match(script, /scrollHeight/, 'browsers without field-sizing are sized by the script');
});

test('starting over asks first, offers the safe answer first, and can be undone', () => {
  const keep = page.indexOf('id="draft-keep"');
  const clear = page.indexOf('id="draft-clear"');
  assert.ok(keep > 0 && clear > keep, 'keeping the answers comes before clearing them');
  assert.match(page, /id="draft-undo-btn"/);
  assert.match(script, /UNDO_MS/);
});

test('a sent application is remembered in the browser, can be read back, sent again, and removed', () => {
  assert.match(script, /var SENT = 'comma-residency-sent';/);
  for (const id of ['thanks-copy', 'thanks-fix', 'thanks-forget']) assert.match(page, new RegExp(`id="${id}"`), id);
  // Nothing about the person is kept anywhere but their own browser and the service.
  assert.ok(!/document\.cookie/.test(script));
});

test('the Send button keeps keyboard focus while an application is being sent', () => {
  assert.ok(!/send\.disabled/.test(script), 'a disabled button drops focus');
  assert.match(script, /send\.setAttribute\('aria-disabled'/);
});

test('the thank-you line mentions a receipt only when the page is told one is sent', () => {
  const body = attrs(page.match(/<body\b([^>]*data-applications[^>]*)>/)[1]);
  assert.ok(['on', 'off'].includes(body['data-receipt']));
  assert.match(page, /<p class="after-note" id="thanks-receipt" hidden>/);
});

test('a closed page says what happens next, with the service\'s date', () => {
  const closed = page.match(/<div class="closed when-closed"[^>]*>([\s\S]*?)<\/details>/);
  assert.ok(closed);
  const text = unescape(closed[1]);
  assert.ok(text.includes(`by ${DECISION_DATE}`), 'someone who applied is told when they will hear');
  assert.match(text, /invited/, 'someone who was invited is told what to do');
  assert.match(text, /id="closed-answers"/, 'answers written but never sent are shown back');
});

test('the words a shared link carries do not go out of date when applications close', () => {
  for (const name of ['name="description"', 'property="og:description"']) {
    const meta = page.match(new RegExp(`<meta ${name} content="([^"]*)">`));
    assert.ok(meta, name);
    assert.ok(!/Apply by/.test(meta[1]), `${name} does not tell a late reader to apply`);
  }
});

test('the calendar on the page carries the dates the emails promise', () => {
  const calendar = page.match(/<ol class="calendar"[^>]*>([\s\S]*?)<\/ol>/);
  assert.ok(calendar);
  // A row's words may sit in spans (the first row reads "close" or "closed" by state), so the tags are dropped.
  const rows = [...calendar[1].matchAll(/<li[^>]*><span class="when">([^<]*)<\/span><span class="what">([\s\S]*?)<\/span><\/li>/g)]
    .map((m) => [m[1], m[2].replace(/<span class="when-closed">[\s\S]*?<\/span>/g, '').replace(/<[^>]+>/g, '')]);
  const day = DECISION_DATE.replace('January', 'Jan');
  assert.ok(rows.some(([when, what]) => when === day && what === 'Decisions'), `decisions on ${day}`);
  assert.ok(rows.some(([when, what]) => when === 'Jan 9' && /close/.test(what)));
  assert.ok(rows.some(([when, what]) => when === 'Jan 21' && /First day/.test(what)));
  assert.match(calendar[1], /<span class="when-closed">Applications closed<\/span>/, 'the first row is in the past tense once closed');
  assert.ok(rows.some(([when, what]) => when === 'After April' && /Comma Blueprint/.test(what)), 'what follows the quarter');
});

test('the page says what the house is and what follows the quarter, in the words already public', () => {
  assert.match(page, /Comma x Rho House is our workspace for founders in the Comma network/);
  assert.match(page, /Rho is our banking and financial operations partner and the title partner of the house\./);
  // Rho is never called a bank.
  assert.ok(!/\bbank\b/i.test(page));
  assert.match(page, /<dt>After<\/dt><dd>Access to Comma Blueprint/);
  assert.match(page, /equity-free program in New York for people making the jump to founder/);
});

test('the closed page gives every visitor a next step, and the page says so from the top', () => {
  assert.match(page, /<p class="cta-invited when-closed" id="closed-next">If we invited you directly, reply to our note\./);
  assert.match(page, /id="closed-next-contact" hidden> For anything else, write to <a data-contact-link><\/a>\./);
  assert.match(page, /<p id="closed-ask" hidden>For anything else, write to <a class="addr" data-contact-link><\/a>\.<\/p>/);
  assert.ok(script.includes("closedNext('Your application is in.', 'See what you sent');"));
  assert.ok(script.includes("closedNext('You have unsent answers saved in this browser.', 'See them');"));
  assert.ok(script.includes("topApply.textContent = 'Applied';"));
});

test('nothing above the form grows at the first key, and answers can be copied while writing', () => {
  assert.match(page, /<span id="draft-time"> Nothing saved yet\.<\/span>/);
  assert.ok(script.includes("var NOT_SAVED = ' Nothing saved yet.';"));
  assert.match(page, /\.tools\.held\[hidden\] \{ display: flex !important; visibility: hidden; \}/);
  assert.match(page, /<button type="button" class="linkish" id="draft-copy" hidden>Copy my answers<\/button>/);
  assert.ok(script.includes("copyButton(byId('draft-copy'), answersNow);"));
  // Question 9 counts once beside the form, as it does in the list of what is left.
  assert.ok(script.includes("if (part.id === 'part-logistics' && n) n = 1;"));
});

test('a failed send links the address, and a phone reader knows who is writing before the button', () => {
  assert.ok(script.includes("to.href = 'mailto:' + contact;"));
  assert.match(page, /<p class="byline">Adarsh Bhatt and David Ongchoco, partners at Comma Capital<\/p>/);
  assert.ok(page.indexOf('class="byline"') < page.indexOf('id="hero-apply"'));
});

test('the page refuses a bad profile link in the same words as the service', () => {
  assert.ok(script.includes(`var BAD_LINK = '${BAD_LINK}';`));
  assert.ok(script.includes(`var NOT_A_PROFILE = '${NOT_A_PROFILE}';`));
});

test('someone who applied is still told so after applications close', () => {
  // The sent copy is read before the page decides it is closed and stops.
  const closedAt = script.indexOf("if (body.getAttribute('data-applications') === 'closed') {");
  const sentRead = script.indexOf('read(SENT, KEEP_SENT_MS)', closedAt);
  assert.ok(closedAt > 0 && sentRead > closedAt);
  assert.match(script.slice(closedAt, closedAt + 400), /showSent\(wasSent, false, true\)/);
});

test('someone who was invited is told what to do before they reach the form', () => {
  const hero = page.match(/<section class="wrap hero"[\s\S]*?<figure>/);
  assert.ok(hero);
  assert.match(unescape(hero[0]), /If we invited you directly,<\/strong> skip the form and reply to our note\./);
});

test('the map is whole without its animation, which ends inside five seconds', () => {
  const motion = page.match(/@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n  \}/);
  assert.ok(motion);
  const rules = motion[1].split('\n').filter((line) => line.includes('animation'));
  assert.ok(rules.length > 0);
  for (const rule of rules) assert.ok(rule.trim().startsWith('.map.draw '), `only under .draw: ${rule.trim()}`);
  // name, duration, easing, delay, then how many times.
  let longest = 0;
  for (const [, duration, delay, times] of motion[1].matchAll(/animation: \w+ (\d+)ms var\(--ease\) (\d+)ms(?: backwards| (\d+))?/g)) {
    longest = Math.max(longest, Number(delay) + Number(duration) * Number(times || 1));
  }
  assert.ok(longest > 0 && longest <= 5000, `the sequence takes ${longest}ms`);
});

test('before the service is switched on, the page does not invite an application it cannot take', () => {
  const at = script.indexOf("if (!endpoint) {");
  assert.ok(at > 0);
  const block = script.slice(at, script.indexOf('return;', at) + 7);
  assert.match(block, /classList\.add\('soon'\)/);
  // The buttons that lead to the form give way to one plain line, said one way.
  for (const gone of ['skip.hidden = true', 'topApply.hidden = true', 'heroApply.parentNode.hidden = true', 'invited.hidden = true']) assert.ok(block.includes(gone), gone);
  assert.ok(block.includes("byId('hero-soon').hidden = false"));
  assert.ok(!/Opening soon|Opens soon|open soon|check back shortly/i.test(page), 'not open yet is said one way');
  assert.equal((page.match(/Applications are not open yet\./g) || []).length, 2, 'once in the hero, once where the form would be');
  assert.match(block, /return;/);
  assert.match(page, /\.soon \.sheet-intro, \.soon \.parts, \.soon \.form > :not\(#apply-notopen\) \{ display: none; \}/);
});

test('every required question has its own message, so a list of problems does not repeat one line', () => {
  const messages = REQUIRED_FIELDS.map((f) => SPEC[f].required);
  assert.equal(new Set(messages).size, messages.length);
});

test('only Send carries the solid button fill inside the application', () => {
  const apply = page.match(/<section class="apply"[\s\S]*?<\/section>/)[0];
  const filled = [...apply.matchAll(/class="btn[^"]*\bdark\b[^"]*"[^>]*id="([^"]+)"|id="([^"]+)"[^>]*class="btn[^"]*\bdark\b[^"]*"/g)].map((m) => m[1] || m[2]);
  assert.deepEqual(filled, ['send']);
  assert.ok(!/\.choice input:checked \+ span \{[^}]*background: var\(--ink\)/.test(page));
});

test('with scripts off, a form that has no address to send to is not offered', () => {
  const rule = page.match(/<noscript><style>([\s\S]*?)<\/style><\/noscript>/);
  assert.ok(rule, 'a noscript style block in the head');
  assert.ok(page.indexOf('<noscript>') < page.indexOf('</head>'));
  assert.match(rule[1], /#apply-form\[action=""\] > \* \{ display: none; \}/);
  assert.match(rule[1], /#apply-form\[action=""\] > #apply-notopen \{ display: block !important; \}/);
  // The rule only bites while the address is empty, so setting it at deploy needs no other change.
  assert.match(page, /<form class="form when-open" id="apply-form" method="post" action="[^"]*">/);
});

test('removing the browser copy of a sent application asks first and can be undone', () => {
  for (const id of ['forget-row', 'forget-confirm', 'forget-keep', 'forget-go', 'forget-undo', 'forget-undo-btn']) {
    assert.match(page, new RegExp(`id="${id}"`), id);
  }
  // The button that removes is a quiet link, and the first press only asks.
  assert.match(page, /<button type="button" class="linkish" id="thanks-forget">/);
  const ask = script.slice(script.indexOf("byId('thanks-forget').addEventListener"), script.indexOf("byId('forget-keep').addEventListener"));
  assert.ok(ask.length > 0 && !ask.includes('drop('));
  const undo = script.slice(script.indexOf("byId('forget-undo-btn').addEventListener"));
  assert.match(undo.slice(0, 500), /write\(SENT, kept\.sent\)/);
});

test('what is left is counted in the words the top of the page uses', () => {
  assert.match(unescape(page), /Nine questions and a few details/);
  assert.match(script, /function leftWords\(/);
  assert.match(script, /' detail' : ' details'/);
  assert.match(script, /' question' : ' questions'/);
  // No count of raw fields is shown: sixteen answers is not what the page promised.
  assert.ok(!/' more'/.test(script));
});

test('the page takes a link with a query or a hash straight after the host, as the service does', async () => {
  const page = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
  const source = /var LINK = (\/.+\/i);/.exec(page)[1];
  const LINK = new RegExp(source.slice(1, source.lastIndexOf('/')), 'i');
  for (const ok of ['example.com', 'https://janedoe.dev?utm_source=x', 'example.com#about', 'example.com/a?b=1']) assert.ok(LINK.test(ok), ok);
  for (const bad of ['example', 'example.com:8080', 'two words.com', 'user@example.com']) assert.ok(!LINK.test(bad), bad);
  // Cancelling a correction is not a fresh send: no receipt line, nothing claimed.
  assert.match(page, /if \(!record\) return;\s*showSent\(record, false, false\);/);
});

test('a correction sent the same day does not promise a second receipt', async () => {
  const page = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
  assert.match(page, /id="thanks-again" hidden>We don&rsquo;t send a second confirmation on the same day\./);
  assert.match(page, /var again = on && sameAddress && Boolean\(lastReceipt\) && now - lastReceipt < DAY_MS;/);
  assert.match(page, /receipt: on && !again, again: again,/);
  assert.match(page, /byId\('thanks-noreceipt'\)\.hidden = !\(fresh && !record\.receipt && !record\.again\);/);
});
