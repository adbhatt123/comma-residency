// Validation for a residency application. The server is the authority; the
// public page repeats these rules only to give faster feedback.
//
// One table (SPEC) says what every field is: how long it may be, whether it is
// required, and for a choice, which answers exist. The page, the review view
// and the tests all read from it, so a question is defined in one place.

export const SEATS = ['Tech-bio', 'Robotics and physical AI', 'AI infra and dev tools', 'Healthcare ops', 'Something else'];
export const STAGES = ['Idea', 'Prototype', 'Users', 'Revenue'];
export const TEAM = ['Just me', 'Me and one teammate'];
export const DAYS = ['2', '3', '4', '5'];
export const START = ['Yes, from Jan 21', 'Later in January', 'Not sure yet'];
// The start moved from Jan 14 to Jan 21 on 2026-12-21. A page opened before that
// still offers the old answer, so it is accepted and stored as it was sent.
export const RETIRED = { canStart: ['Yes, from Jan 14'] };
// Asked from 2026-12-23. The residency is meant for people who have raised
// nothing, or only a little from friends and family, so the first two answers
// are the ones we hope for and the last two tell us to look closer.
export const RAISED = ['Nothing yet', 'A little from friends and family', 'Angel checks or a pre-seed round', 'A seed round or more'];

const CHOOSE = 'Please choose one.';

// required: the message shown when the field is empty, in the question's own words. Absent means optional.
// ask:      the same message for a question the page insists on and the service does not, because a page
//           opened before the question existed cannot send an answer. The page reads it as required.
// options:  a choice. The stored answer is exactly one of these strings.
export const SPEC = {
  // Contact details
  fullName: { limit: 120, required: 'Please enter your full name.' },
  email: { limit: 254, required: 'Please enter your email address.' },
  city: { limit: 120, required: 'Please enter the city you live in now.' },
  linkedinUrl: { limit: 300, required: 'Please add your LinkedIn, or another link about you.' },
  roleAndOrg: { limit: 200, required: 'Please tell us what you do now.' },
  links: { limit: 500 },
  // The nine questions
  workingOn: { limit: 1500, required: 'Please say what you are building or working on.' },
  seat: { limit: 60, options: SEATS, required: 'Please choose the seat that fits best.' },
  stage: { limit: 60, options: STAGES, required: 'Please choose how far along you are.' },
  customer: { limit: 1000, required: 'Please say who your customer is, or your best guess.' },
  hardestThing: { limit: 1500, required: 'Please describe the hardest thing you have done or built.' },
  whyNyc: { limit: 1000, required: 'Please say why New York, and why now.' },
  introWish: { limit: 1000, required: 'Please say who you most need to meet.' },
  canHelpWith: { limit: 1000, required: 'Please say what you could help another resident with.' },
  team: { limit: 60, options: TEAM, required: 'Please say whether it is just you, or you and a teammate.' },
  teammate: { limit: 300 },
  daysPerWeek: { limit: 60, options: DAYS, required: 'Please choose how many days a week you can be in.' },
  canStart: { limit: 60, options: START, required: 'Please say whether you can start on January 21.' },
  raised: { limit: 60, options: RAISED, ask: 'Please say whether you have raised any money.' },
};

export const FIELDS = Object.keys(SPEC);
export const LIMITS = Object.fromEntries(FIELDS.map((f) => [f, SPEC[f].limit]));
export const REQUIRED_FIELDS = FIELDS.filter((f) => SPEC[f].required);
// What the page marks as required: everything the service requires, plus the questions it only asks for.
export const ASKED = Object.fromEntries(FIELDS.filter((f) => SPEC[f].required || SPEC[f].ask).map((f) => [f, SPEC[f].required || SPEC[f].ask]));
export const CHOICE_FIELDS = FIELDS.filter((f) => SPEC[f].options);

// The written answers a reviewer reads, in the order the page asks them.
export const QUESTIONS = [
  ['What are you building or working on, and why this problem?', 'workingOn'],
  ['Who is your customer, or your best guess at who it will be?', 'customer'],
  ['What is the hardest thing you have done or built before this?', 'hardestThing'],
  ['Why New York, and why now?', 'whyNyc'],
  ['Who do you most need to meet in the next three months?', 'introWish'],
  ['What could you help another resident with?', 'canHelpWith'],
];

// The number each question carries on the public form. The review view shows
// the same numbers, so "question 5" means the same thing in both places.
// Question 9 is the group of short ones (team, days a week, start, money raised).
export const NUMBERS = { workingOn: 1, seat: 2, stage: 3, customer: 4, hardestThing: 5, whyNyc: 6, introWish: 7, canHelpWith: 8 };

// The short facts shown beside the name.
export const FACTS = [
  ['Current role', 'roleAndOrg'],
  ['City', 'city'],
  ['Seat', 'seat'],
  ['Stage', 'stage'],
  ['Team', 'team'],
  ['Teammate', 'teammate'],
  ['Days a week', 'daysPerWeek'],
  ['Can start', 'canStart'],
  ['Raised', 'raised'],
  ['Other links', 'links'],
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Answers are kept as written. The only changes are ones a reader cannot see:
// consistent line endings, no control characters, no stray space at the ends.
export function clean(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

// Accepts "linkedin.com/in/name" with or without a scheme and returns a clean
// https URL, or null when it is not a LinkedIn profile.
export function normalizeLinkedin(raw) {
  let s = clean(raw);
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s.replace(/^\/+/, '');
  let url;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) return null;
  if (!/^\/(in|pub)\/[^/]+/.test(url.pathname)) return null;
  url.protocol = 'https:';
  url.search = '';
  url.hash = '';
  return url.toString();
}

// The profile line asks for LinkedIn, and takes another page about the person
// when they have no LinkedIn: a site, a GitHub profile, a lab page. Returns a
// clean https URL, or null. A linkedin.com address that is not a profile is
// refused, because it is almost always a slip (the home page, a company page).
export const BAD_LINK = 'Please enter a link, for example linkedin.com/in/yourname or your own site.';
// Said instead when the link is on LinkedIn but is not a person: the page asked for a link and got one, so the message names what is wrong with it.
export const NOT_A_PROFILE = 'That LinkedIn link is not a personal profile. Use yours, for example linkedin.com/in/yourname, or your own site.';
const ON_LINKEDIN = /^(https?:\/\/)?([a-z0-9-]+\.)*linkedin\.com(\/|$)/i;
export function normalizeProfileLink(raw) {
  const linkedin = normalizeLinkedin(raw);
  if (linkedin) return linkedin;
  let s = clean(raw);
  if (!s || /\s/.test(s)) return null;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s.replace(/^\/+/, '');
  let url;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) return null;
  // A real site has a name and an ending: "ana.dev", not "ana" or "localhost".
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host)) return null;
  url.protocol = 'https:';
  url.hash = '';
  return url.toString();
}

export function validateApplication(input) {
  const src = input && typeof input === 'object' ? input : {};
  const values = {};
  const errors = {};

  for (const field of FIELDS) {
    values[field] = clean(src[field]);
    if (!values[field] && SPEC[field].required) errors[field] = SPEC[field].required;
  }

  if (!errors.email && !EMAIL.test(values.email)) {
    errors.email = 'Please enter a valid email address.';
  }

  if (!errors.linkedinUrl) {
    const url = normalizeProfileLink(values.linkedinUrl);
    if (url) values.linkedinUrl = url;
    else errors.linkedinUrl = ON_LINKEDIN.test(values.linkedinUrl) ? NOT_A_PROFILE : BAD_LINK;
  }

  // A choice must be one of the answers on the page, exactly as written there.
  for (const field of CHOICE_FIELDS) {
    // A choice the service does not require may be left out. Any answer given must still be a real one.
    if (!values[field] && !SPEC[field].required) continue;
    const allowed = SPEC[field].options.includes(values[field]) || (RETIRED[field] || []).includes(values[field]);
    if (!errors[field] && !allowed) errors[field] = CHOOSE;
  }

  // A seat is for one person and at most one teammate, so we need to know who.
  if (values.team === TEAM[1] && !values.teammate) {
    errors.teammate = "Please add your teammate's name and LinkedIn.";
  }

  for (const field of FIELDS) {
    if (!errors[field] && values[field].length > LIMITS[field]) {
      errors[field] = `Please keep this under ${LIMITS[field].toLocaleString('en-US')} characters.`;
    }
  }

  return { ok: Object.keys(errors).length === 0, values, errors };
}
