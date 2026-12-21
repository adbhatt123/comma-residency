// The emails applicants get, and who sends each one.
//
// One is sent by this service itself: the receipt, the moment an application
// is saved. It says we have it and nothing about the outcome.
//
// The other three are sent by a reviewer, by hand: the invite to a call, the
// offer of a seat (kept under the name "welcome"), and the note to someone who
// does not get a seat this quarter (kept under the name "decline"). For those
// the service only writes the draft and opens it in the reviewer's own Gmail,
// so each is read by a person and goes out from their own address. The
// reviewer then records that it was sent.
//
// The wording is Adarsh's to approve. It describes what the residency does and
// promises no outcome. To change it, edit the text below. To add the booking
// link, set CALL_BOOKING_URL (see README.md, "The call").

const GMAIL_COMPOSE = 'https://mail.google.com/mail/';

export const RECEIPT_SUBJECT = 'Got your Comma residency application';
export const CALL_INVITE_SUBJECT = 'Comma residency | quick call';
export const WELCOME_SUBJECT = 'A seat in the Comma residency';
export const DECLINE_SUBJECT = 'Your Comma residency application';
export const SIGN_OFF = 'Adarsh';
// The receipt goes out from the service, not from Adarsh's inbox, so it speaks
// for both partners, as the page does. The other three are Adarsh's own drafts.
export const RECEIPT_SIGN_OFF = 'Adarsh and David';

// The dates the wording leans on, in one place.
export const DECISION_DATE = 'January 18';
export const CALL_WEEK = 'the week of January 11';
export const START_DAY = 'Thursday, January 21';
export const OFFICE = '263 W 38th St';

// "Jane" from "Jane Smith". Anything that does not look like a first name
// ("Dr.", "J", a handle) gets a neutral greeting, since the reviewer may not notice.
export function firstName(fullName) {
  const first = String(fullName ?? '').trim().split(/\s+/)[0] || '';
  return /^[\p{L}][\p{L}'’-]{1,39}$/u.test(first) ? first : '';
}

const greeting = (app) => {
  const name = firstName(app.answers.fullName);
  return name ? `Hi ${name},` : 'Hi there,';
};

const letter = (app, subject, paragraphs, signOff = SIGN_OFF) => ({
  to: app.answers.email,
  subject,
  body: [greeting(app), ...paragraphs, signOff].join('\n\n'),
});

// Sent automatically when an application is saved. The applicant's name is
// the only thing in it that they typed, and firstName() lets through letters
// only, so nobody can use the form to make us send their own text to someone.
export function receiptEmail(app) {
  return letter(app, RECEIPT_SUBJECT, [
    'Got your application for the Comma residency. Thanks for sending it in.',
    `We read every one ourselves. You'll hear from us by ${DECISION_DATE}, sooner if a call makes sense.`,
  ], RECEIPT_SIGN_OFF);
}

// The note inviting an applicant to a short call. With a booking link it
// points there. Without one it asks for a couple of times instead, so the
// call stage works before the link exists.
export function callInviteEmail(app, { bookingUrl = '' } = {}) {
  return letter(app, CALL_INVITE_SUBJECT, [
    "Thanks for applying to the residency. I read your application and I'd like to talk.",
    bookingUrl
      ? `Do you have 20 minutes ${CALL_WEEK}? You can grab a time here:\n${bookingUrl}`
      : `Do you have 20 minutes ${CALL_WEEK}? Send me a couple of times that work and I'll confirm one.`,
    "Mostly I want to hear what you're building and who you need to meet, so we can both tell whether the residency is the right fit.",
  ]);
}

// The offer of a seat, sent once an application is marked "Offer made".
export function welcomeEmail(app) {
  return letter(app, WELCOME_SUBJECT, [
    "I'd like to offer you a seat in the residency this quarter.",
    `It starts ${START_DAY} at the office, ${OFFICE}, and runs through mid April. The desk is yours and one teammate's, and we ask for two days a week or more in person.`,
    "In the first week I'll sit down with you to work out who your customers are, so the monthly dinners bring people who are useful to you.",
    "Can you let me know this week if you're in?",
  ]);
}

// For someone who does not get a seat this quarter. Short, and it gives no
// reason, because the service cannot know the real one. The reviewer adds one
// if they want to. It leaves the door open with the happy hours, which are
// planned, so it names no date.
export function declineEmail(app) {
  return letter(app, DECLINE_SUBJECT, [
    "Thanks for applying to the residency and for telling me about what you're building.",
    "I can't offer you a seat this quarter. We only have five.",
    "I'd still like to have you around. We're planning engineering happy hours at the office this winter, and I'll send you an invite to the next one.",
  ]);
}

// A link that opens a ready-to-send draft in Gmail. Nothing is sent by
// following it. `authuser` picks which signed-in Google account writes it.
export function gmailDraftUrl({ to, subject, body }, { authuser = '' } = {}) {
  const params = new URLSearchParams();
  if (authuser) params.set('authuser', authuser);
  params.set('view', 'cm');
  params.set('fs', '1');
  params.set('to', to);
  params.set('su', subject);
  if (body) params.set('body', body);
  return `${GMAIL_COMPOSE}?${params.toString()}`;
}

// Every draft a reviewer might need for one application. `maxLength` is for
// places that cap how long a link can be: a draft that would not fit opens
// with the address and subject only.
export function draftUrls(app, { bookingUrl = '', authuser = '', maxLength = Infinity } = {}) {
  const link = (email) => {
    const full = gmailDraftUrl(email, { authuser });
    return full.length <= maxLength ? full : gmailDraftUrl({ ...email, body: '' }, { authuser });
  };
  return {
    call: link(callInviteEmail(app, { bookingUrl })),
    welcome: link(welcomeEmail(app)),
    decline: link(declineEmail(app)),
  };
}
