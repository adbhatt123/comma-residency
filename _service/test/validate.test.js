import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BAD_LINK, NOT_A_PROFILE, CHOICE_FIELDS, FIELDS, LIMITS, REQUIRED_FIELDS, SPEC, TEAM, normalizeLinkedin, normalizeProfileLink, validateApplication } from '../src/validate.js';
import { valid } from './helpers.js';

const OPTIONAL_FIELDS = FIELDS.filter((f) => !REQUIRED_FIELDS.includes(f));
const TEXT_FIELDS = FIELDS.filter((f) => !CHOICE_FIELDS.includes(f));

test('a complete application passes', () => {
  const r = validateApplication(valid());
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, {});
});

test('there are 19 fields, 16 of them required, and the test application fills in exactly those', () => {
  assert.equal(FIELDS.length, 19);
  assert.equal(REQUIRED_FIELDS.length, 16);
  assert.deepEqual(OPTIONAL_FIELDS, ['links', 'teammate', 'raised']);
  assert.deepEqual(CHOICE_FIELDS, ['seat', 'stage', 'team', 'daysPerWeek', 'canStart', 'raised']);
  assert.deepEqual(Object.keys(valid()).sort(), [...FIELDS].sort());
});

test('every required field is required', () => {
  for (const field of REQUIRED_FIELDS) {
    for (const empty of ['', '   ', undefined, null, 42]) {
      const r = validateApplication(valid({ [field]: empty }));
      assert.equal(r.ok, false, `${field} = ${JSON.stringify(empty)} should fail`);
      assert.deepEqual(Object.keys(r.errors), [field]);
    }
  }
});

test('each optional field may be empty', () => {
  for (const field of OPTIONAL_FIELDS) {
    for (const empty of ['', '   ', undefined, null]) {
      const r = validateApplication(valid({ [field]: empty }));
      assert.equal(r.ok, true, `${field} = ${JSON.stringify(empty)} should pass`);
      assert.deepEqual(r.errors, {});
      assert.equal(r.values[field], '');
    }
  }
  const neither = validateApplication(valid(Object.fromEntries(OPTIONAL_FIELDS.map((f) => [f, '']))));
  assert.equal(neither.ok, true, 'all of them empty at once');
});

test('an empty submission reports every required field, and only those', () => {
  const r = validateApplication({});
  assert.deepEqual(Object.keys(r.errors).sort(), [...REQUIRED_FIELDS].sort());
});

test('a choice must be one of the answers on the page, exactly', () => {
  for (const field of CHOICE_FIELDS) {
    const { options } = SPEC[field];
    assert.ok(options.length >= 2, field);
    const [first, second] = options;
    const unknown = ['Not on the list', `${first}, ${second}`, `${first}!`, `x${first}`];
    // The same words in other letters are not the same answer.
    if (first.toUpperCase() !== first) unknown.push(first.toUpperCase());
    for (const value of unknown) {
      const r = validateApplication(valid({ [field]: value }));
      assert.equal(r.ok, false, `${field} = ${JSON.stringify(value)} should fail`);
      assert.deepEqual(Object.keys(r.errors), [field], `${field} = ${JSON.stringify(value)}`);
    }
    // Every listed answer is accepted. A team of two also names the teammate.
    for (const option of options) {
      const r = validateApplication(valid({ teammate: 'Sam Lee, linkedin.com/in/sam-lee', [field]: option }));
      assert.equal(r.ok, true, `${field} = ${JSON.stringify(option)} should pass`);
      assert.equal(r.values[field], option);
    }
  }
});

test('a teammate must be named for a team of two, and not when applying alone', () => {
  assert.deepEqual(TEAM, ['Just me', 'Me and one teammate']);
  for (const empty of ['', '   ', undefined, null]) {
    const pair = validateApplication(valid({ team: 'Me and one teammate', teammate: empty }));
    assert.equal(pair.ok, false, `teammate = ${JSON.stringify(empty)} should fail`);
    assert.deepEqual(Object.keys(pair.errors), ['teammate']);

    const alone = validateApplication(valid({ team: 'Just me', teammate: empty }));
    assert.equal(alone.ok, true, `teammate = ${JSON.stringify(empty)} should pass`);
  }
  const named = validateApplication(valid({ team: 'Me and one teammate', teammate: ' Sam Lee, linkedin.com/in/sam-lee ' }));
  assert.equal(named.ok, true);
  assert.equal(named.values.teammate, 'Sam Lee, linkedin.com/in/sam-lee');
});

test('email must look like an email', () => {
  for (const bad of ['nope', 'a@b', 'a b@c.org', '@c.org']) {
    assert.ok(validateApplication(valid({ email: bad })).errors.email, bad);
  }
});

test('a LinkedIn address must be a profile and is tidied', () => {
  assert.equal(normalizeLinkedin('linkedin.com/in/jane'), 'https://linkedin.com/in/jane');
  assert.equal(normalizeLinkedin('  HTTP://www.LinkedIn.com/in/jane/?utm=x#top '), 'https://www.linkedin.com/in/jane/');
  for (const bad of ['example.com/in/jane', 'linkedin.com', 'linkedin.com/company/acme', 'linkedin.com.evil.org/in/x', 'javascript:alert(1)', 'https://user:pw@linkedin.com/in/x']) {
    assert.equal(normalizeLinkedin(bad), null, bad);
  }
});

test('someone without LinkedIn can give another page about them, and nothing that is not a link gets through', () => {
  const ok = {
    'linkedin.com/in/jane': 'https://linkedin.com/in/jane',
    'ana.dev': 'https://ana.dev/',
    'github.com/ana': 'https://github.com/ana',
    ' HTTP://Lab.Example.edu/people/ana?tab=work#top ': 'https://lab.example.edu/people/ana?tab=work',
  };
  for (const [typed, saved] of Object.entries(ok)) {
    assert.equal(normalizeProfileLink(typed), saved, typed);
    const r = validateApplication(valid({ linkedinUrl: typed }));
    assert.equal(r.ok, true, typed);
    assert.equal(r.values.linkedinUrl, saved);
  }
  const refused = [
    'linkedin.com', 'linkedin.com/company/acme', 'https://www.linkedin.com/feed/', // LinkedIn, but not a profile
    'not a profile', 'none', 'ana', 'localhost', 'ana@example.org', // not a link
    'javascript:alert(1)', 'ftp://ana.dev', 'https://user:pw@ana.dev', 'https://ana.dev:8443', 'http://10.0.0.1/', // not a page to open
  ];
  for (const bad of refused) {
    assert.equal(normalizeProfileLink(bad), null, bad);
    // A LinkedIn address that is not a person gets its own message, so it names the real problem.
    const message = /linkedin\.com/.test(bad) ? NOT_A_PROFILE : BAD_LINK;
    assert.equal(validateApplication(valid({ linkedinUrl: bad })).errors.linkedinUrl, message, bad);
  }
});

test('answers are kept as written', () => {
  const text = 'Line one.\r\n\r\n  Indented line with  two spaces.\tTab. Ünïcode ok.';
  const r = validateApplication(valid({ workingOn: `  ${text}  ` }));
  assert.equal(r.values.workingOn, 'Line one.\n\n  Indented line with  two spaces.\tTab. Ünïcode ok.');
});

test('each field has a length limit', () => {
  for (const field of FIELDS) assert.ok(Number.isInteger(LIMITS[field]) && LIMITS[field] > 0, field);

  // Free text: one character over is refused, exactly at the limit is fine.
  for (const field of TEXT_FIELDS.filter((f) => f !== 'linkedinUrl' && f !== 'email')) {
    const r = validateApplication(valid({ [field]: 'x'.repeat(LIMITS[field] + 1) }));
    assert.deepEqual(Object.keys(r.errors), [field]);
    assert.match(r.errors[field], /^Please keep this under [\d,]+ characters\.$/, field);
    assert.equal(validateApplication(valid({ [field]: 'x'.repeat(LIMITS[field]) })).ok, true, field);
  }

  // A choice is one of a few short answers, so nothing long gets through at
  // all, and every answer on the list fits.
  for (const field of CHOICE_FIELDS) {
    for (const length of [LIMITS[field], LIMITS[field] + 1]) {
      const r = validateApplication(valid({ [field]: 'x'.repeat(length) }));
      assert.deepEqual(Object.keys(r.errors), [field]);
    }
    for (const option of SPEC[field].options) assert.ok(option.length <= LIMITS[field], `${field}: ${option}`);
  }
});

test('people without a company or a title can apply', () => {
  for (const roleAndOrg of ['Student', 'Independent researcher', 'Exploring my next step']) {
    assert.equal(validateApplication(valid({ roleAndOrg })).ok, true);
  }
});

test('an answer from a page opened before the start date moved is still accepted', () => {
  const old = validateApplication(valid({ canStart: 'Yes, from Jan 14' }));
  assert.deepEqual(old.errors, {});
  assert.equal(old.values.canStart, 'Yes, from Jan 14');
  const made = validateApplication(valid({ canStart: 'Yes, from Jan 7' }));
  assert.ok(made.errors.canStart);
});

test('money raised: a page opened before the question existed still gets through, and an answer must be a real one', () => {
  const { raised, ...before } = valid();
  const old = validateApplication(before);
  assert.equal(old.ok, true, 'an application with no answer is accepted');
  assert.equal(old.values.raised, '');
  for (const answer of SPEC.raised.options) {
    const r = validateApplication(valid({ raised: answer }));
    assert.equal(r.ok, true, answer);
    assert.equal(r.values.raised, answer);
  }
  const made = validateApplication(valid({ raised: 'Series A' }));
  assert.deepEqual(Object.keys(made.errors), ['raised']);
});
