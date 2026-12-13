// Review view. Everything an applicant wrote is placed on the page as text,
// never as markup, so nothing in an application can run in a reviewer's browser.

(function () {
  'use strict';

  const root = document.getElementById('app');
  const whoBox = document.getElementById('who');
  const whoEmail = document.getElementById('who-email');
  const live = document.getElementById('live'); // read out politely
  const alarm = document.getElementById('alarm'); // read out at once

  const state = {
    config: null,
    me: null,
    view: 'loading', // loading | gate | list
    gateNote: '',
    apps: [],
    labels: { pending: 'New', call: 'Call', approved: 'Offer made', declined: 'Not this time' },
    questions: [],
    facts: [],
    numbers: {},
    seats: [],
    filter: 'pending',
    opened: false, // the first load picks the stage with work waiting
    query: '',
    beforeSearch: null, // the tab that was open before a search began
    seat: '', // one seat to look at, or all of them
    owing: '', // only the people still owed one thing: '' | 'invite' | 'email'
    signOff: '', // the name the drafts are signed with
    cutOff: 0, // how many the list was cut at, when the service had more than it sends
    seatsOpen: false, // small screens tuck the seats away until asked
    open: new Set(),
    kept: new Set(), // just-decided applications stay in view until the tab changes
    historyOpen: new Set(),
    drafts: {}, // notes being written, by application
    draftBase: {}, // when the saved notes were last edited, as of the first keystroke
    saved: {}, // when this page last saved notes, by application
    recorded: new Set(), // sends recorded from this page, so their button can say Undo
    busy: null, // { key, label } while a request is out
    error: null, // { id, panel, text }
    fetchedAt: 0,
    refreshing: false,
    stale: '', // why the last refresh did not work

    // Introductions between approved members.
    section: 'applications', // applications | introductions
    intros: [],
    introLabels: { suggested: 'Suggested', asked: 'Both asked', made: 'Made', happened: 'Happened', dropped: 'Dropped' },
    introForm: null,
    introOpen: new Set(),
    owedOpen: new Set(),
    introDrafts: {},
  };

  const blankIntro = () => ({ forId: '', other: 'member', withId: '', outsideName: '', outsideAbout: '', reason: '', status: 'suggested' });
  state.introForm = blankIntro();

  const INVITATION_LABELS = { not_sent: 'Not invited', sent: 'Invitation sent', joined: 'Joined Slack' };
  const SIGNED_OUT = 'Your session ended. Sign in again and you are back where you were. Anything you had typed in a notes box is still there.';
  const NOT_ALLOWED = 'This account is not authorized to review applications.';

  // Gmail drafts opened from this page in this browser session. Until a draft
  // has been opened, writing it is the step that stands out. After that,
  // recording it is. Kept across a reload.
  const DRAFTED_KEY = 'residency-review-drafted';
  const drafted = new Set();
  try {
    for (const mark of JSON.parse(sessionStorage.getItem(DRAFTED_KEY) || '[]')) drafted.add(String(mark));
  } catch (_) { /* no storage: the page still works */ }
  function markDrafted(mark) {
    drafted.add(mark);
    try { sessionStorage.setItem(DRAFTED_KEY, JSON.stringify([...drafted])); } catch (_) { /* as above */ }
  }

  // Single keys (J, K, D, /) can be switched off, for anyone whose speech or
  // switch software would set them off by accident. Remembered in this browser.
  const KEYS_KEY = 'residency-review-keys';
  let keysOn = true;
  try { keysOn = localStorage.getItem(KEYS_KEY) !== 'off'; } catch (_) { /* no storage: keys stay on */ }
  function setKeys(on) {
    keysOn = on;
    try { localStorage.setItem(KEYS_KEY, on ? 'on' : 'off'); } catch (_) { /* as above */ }
  }

  // ---------- helpers ----------

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, value);
    }
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      el.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  // Dates leave the year off unless it is not this one.
  const thisYear = new Date().getFullYear();
  const dayOnly = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
  const dayAndYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
  const onDay = (iso) => {
    const d = new Date(iso);
    return (d.getFullYear() === thisYear ? dayOnly : dayAndYear).format(d);
  };
  const fmt = (iso) => (iso ? `${onDay(iso)}, ${clock.format(new Date(iso))}` : '');

  // A reviewer, as the other reviewer would say it.
  const by = (email) => (!email ? 'someone' : email === state.me ? 'you' : email === 'service' ? 'the service' : String(email).split('@')[0]);
  // The same, at the start of a sentence. A name taken from an address is left as it is written.
  const By = (email) => {
    const name = by(email);
    return /^(you|someone|the service)$/.test(name) ? name[0].toUpperCase() + name.slice(1) : name;
  };

  let sayTimer = 0;
  function say(text, urgent) {
    const region = urgent ? alarm : live;
    if (!region) return;
    region.textContent = '';
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => { region.textContent = text; }, 60);
  }

  // A short line that shows for a moment, for what would otherwise only be
  // spoken: the end of the list, a key that had nothing to act on.
  const cueBox = document.getElementById('cue');
  let cueTimer = 0;
  function cue(text) {
    say(text);
    if (!cueBox) return;
    cueBox.textContent = text;
    cueBox.hidden = false;
    clearTimeout(cueTimer);
    cueTimer = setTimeout(() => { cueBox.hidden = true; }, 2400);
  }

  async function api(method, path, body) {
    let res;
    try {
      res = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Residency-Review': '1' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (_) {
      throw Object.assign(new Error('offline'), { offline: true });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.message || data.error || 'request_failed'), { status: res.status, code: data.error });
    return data;
  }

  // What went wrong, whether anything changed, and what to do next.
  function explain(err) {
    if (err.offline) return 'You look to be offline, so nothing changed. Check your connection, then press it again.';
    // The server writes its own refusals as full sentences. A bare code is not one.
    if (err.message && !/^[a-z_]+$/.test(err.message)) return err.message;
    if (err.status === 404) return 'This application is no longer on file, so nothing changed. The list now shows what is there.';
    if (err.status === 429) return 'Too many requests in a short time, so nothing changed. Wait a minute, then press it again.';
    if (err.status === 413) return 'That was too long to save, so nothing changed. Shorten it, then save again.';
    if (err.status >= 500) return 'The server had a problem, so nothing changed. Press it again in a minute. If it keeps happening, the service may be down.';
    return 'The server refused that, so nothing changed. Reload the page, then try again.';
  }

  // The page about this person: a LinkedIn profile, or another link they gave
  // instead. Only ever linked over https, and never with a name or password in it.
  function safeProfileUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password && url.hostname.includes('.')) return url.toString();
    } catch (_) { /* fall through */ }
    return null;
  }
  const onLinkedin = (value) => {
    try {
      const host = new URL(value).hostname.toLowerCase();
      return host === 'linkedin.com' || host.endsWith('.linkedin.com');
    } catch (_) {
      return /(^|[/.])linkedin\.com(\/|$)/i.test(String(value || ''));
    }
  };

  // Addresses an applicant typed (other links, a teammate's profile) are shown
  // as links, and only ever to an http or https address.
  const KNOWN_ENDINGS = /\.(com|org|net|io|ai|dev|co|edu|app|bio|vc|me|xyz|tech|so|us|uk|ca|in|de|fr)$/i;
  function linked(value) {
    const text = String(value);
    const out = [];
    let last = 0;
    for (const m of text.matchAll(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s,;)]*)?/gi)) {
      const raw = m[0].replace(/[.!?]+$/, '');
      const end = m.index + raw.length;
      const hasScheme = /^https?:\/\//i.test(raw);
      // Part of an email address, or a word with a dot in it ("Node.js"): leave as text.
      if (text[m.index - 1] === '@' || text[end] === '@') continue;
      if (!hasScheme && !raw.includes('/') && !KNOWN_ENDINGS.test(raw)) continue;
      let url = null;
      try { url = new URL(hasScheme ? raw : `https://${raw}`); } catch (_) { /* not an address */ }
      if (!url || !/^https?:$/.test(url.protocol)) continue;
      out.push(text.slice(last, m.index), h('a', { href: url.toString(), target: '_blank', rel: 'noopener noreferrer' }, raw));
      last = end;
    }
    out.push(text.slice(last));
    return out;
  }
  const LINKED_FACTS = ['links', 'teammate'];

  // ---------- data ----------

  async function start() {
    try {
      state.config = await api('GET', '/api/config');
    } catch (_) {
      state.config = { googleClientId: '', devLogin: false, slack: { workspaceUrl: '', invitePeopleUrl: '', integration: 'manual' }, call: { bookingLinkSet: false }, receipt: { on: false }, decisionDate: '' };
    }
    try {
      state.me = (await api('GET', '/api/session')).email;
      await load();
    } catch (err) {
      showGate(err.status === 403 ? NOT_ALLOWED : '');
    }
  }

  function adopt(data, intro) {
    state.apps = data.applications;
    state.labels = data.statusLabels || state.labels;
    // Every question and fact is worded on the server (validate.js) and drawn from these lists.
    state.questions = data.questions || [];
    state.facts = data.facts || [];
    state.numbers = data.numbers || {};
    state.seats = data.seats || [];
    state.signOff = data.signOff || '';
    state.cutOff = data.cutOff ? Number(data.listLimit) || 0 : 0;
    state.intros = intro.introductions;
    state.introLabels = intro.statusLabels || state.introLabels;
  }

  // Each action bumps this, so a refresh that was already on its way when the
  // action ran is thrown away instead of putting old news back on the page.
  let epoch = 0;

  async function pull() {
    const [data, intro] = await Promise.all([api('GET', '/api/applications'), api('GET', '/api/introductions')]);
    adopt(data, intro);
    state.fetchedAt = Date.now();
    state.stale = '';
  }

  async function load() {
    await pull();
    // Open on the first stage that has something waiting. Only once: after
    // that the reviewer's own choice of tab stands.
    if (!state.opened) {
      state.opened = true;
      const has = (status) => state.apps.some((a) => a.status === status);
      state.filter = has('pending') ? 'pending' : has('call') ? 'call' : state.apps.length ? 'all' : 'pending';
    }
    state.view = 'list';
    render();
  }

  function showGate(note) {
    state.me = null;
    state.apps = [];
    state.intros = [];
    state.busy = null;
    state.error = null;
    state.view = 'gate';
    state.gateNote = note || '';
    render();
  }

  // Where focus should be once the page has been redrawn: the first of these
  // that exists. An action sets it. Without one, focus stays where it was.
  let target = null;

  // One request at a time. opts says which button was pressed (key), what it
  // reads while the request is out (busy), where a problem should be shown
  // (id, panel), where focus goes afterwards (focus) and what is read out (say).
  async function act(opts, run) {
    if (state.busy) return;
    epoch += 1;
    const owedBefore = owedSentence();
    state.busy = { key: opts.key || '', label: opts.busy || '' };
    state.error = null;
    render();
    let done = false;
    try {
      await run();
      done = true;
    } catch (err) {
      if (err.status === 401) return showGate(SIGNED_OUT);
      if (err.status === 403 && err.code === 'not_authorized') return showGate(NOT_ALLOWED);
      // Someone else got there first, or the record is gone: show what is true now.
      if (err.status === 409 || err.status === 404) await pull().catch(() => {});
      state.error = { id: opts.id || null, panel: opts.panel || 'decision', text: explain(err) };
    }
    epoch += 1;
    state.busy = null;
    if (done && opts.focus) target = { keys: opts.focus, scroll: true };
    render();
    if (done) {
      const owedAfter = owedSentence();
      const said = [opts.say ? opts.say() : '', owedAfter !== owedBefore ? owedAfter : ''].filter(Boolean).join(' ');
      if (said) say(said);
    } else if (state.error) {
      say(state.error.text, true);
    }
  }

  function replace(updated) {
    const i = state.apps.findIndex((a) => a.id === updated.id);
    if (i >= 0) state.apps[i] = { ...updated, otherApplications: state.apps[i].otherApplications };
  }

  // The email that goes with each stage. A reviewer writes it in their own
  // Gmail, sends it there, and records it here. This page sends nothing.
  const STEP_OF = { call: 'call', approved: 'welcome', declined: 'decline' };
  const STEPS = {
    call: {
      title: 'Call invite',
      what: 'call invite',
      write: 'Write the invite in Gmail',
      owed: 'a call invite',
      hint: () => (state.config.call && state.config.call.bookingLinkSet
        ? 'The draft includes the booking link.'
        : 'No booking link is set yet, so the draft asks them to suggest a couple of times.'),
    },
    welcome: {
      title: 'Offer email',
      what: 'offer email',
      write: 'Write the offer in Gmail',
      owed: 'an offer email',
      hint: () => 'The draft offers the seat and asks them to confirm this week.',
    },
    decline: {
      title: 'Not this time email',
      what: 'not this time email',
      write: 'Write the email in Gmail',
      owed: 'a not this time email',
      hint: () => 'The draft is short, gives no reason, and says an invite to the next engineering happy hour will follow.',
    },
  };
  // Every draft is signed with one name. A reviewer who is not that person is told.
  function signedHint() {
    const name = state.signOff;
    if (!name) return '';
    const me = String(state.me || '').split('@')[0].split(/[.+_-]/)[0].toLowerCase();
    if (me === name.toLowerCase()) return '';
    return `Signed ${name}. Change that if you send it.`;
  }
  const sentOf = (app, kind) => (kind === 'call'
    ? { at: app.call.inviteSentAt, by: app.call.inviteSentBy }
    : { at: app.emails[kind].sentAt, by: app.emails[kind].sentBy });

  const BUSY = { pending: 'Moving back…', call: 'Moving…', approved: 'Offering…', declined: 'Marking…' };

  const setStatus = (app, status) =>
    act({
      key: `status-${status}-${app.id}`,
      busy: BUSY[status],
      id: app.id,
      panel: 'decision',
      // On to the step that decision opens, or back to the decision when there is none.
      focus: status === 'pending'
        ? [`panel-decision-${app.id}`]
        : [`panel-step-${app.id}`, `panel-decision-${app.id}`],
      say: () => {
        const step = STEPS[STEP_OF[status]];
        return `${app.answers.fullName} is now under ${state.labels[status]}.${step ? ` Next: the ${step.what}.` : ''}`;
      },
    }, async () => {
      replace((await api('POST', `/api/applications/${app.id}/status`, { status, seen: app.version })).application);
      state.kept.add(app.id);
    });

  const saveNotes = (app) =>
    act({
      key: `save-${app.id}`,
      busy: 'Saving…',
      id: app.id,
      panel: 'notes',
      say: () => 'Notes saved.',
    }, async () => {
      const body = { text: state.drafts[app.id] ?? '', seenNotesAt: app.notes.updatedAt || null };
      replace((await api('POST', `/api/applications/${app.id}/notes`, body)).application);
      delete state.drafts[app.id];
      delete state.draftBase[app.id];
      state.saved[app.id] = new Date().toISOString();
    });

  // Record that an email went out, or take that record back.
  const record = (app, kind, action) => {
    const mark = `${kind}-${app.id}`;
    const what = STEPS[kind].what;
    const current = STEP_OF[app.status] === kind;
    return act({
      key: `${action === 'sent' ? 'record' : 'clear'}-${kind}-${app.id}`,
      busy: action === 'sent' ? 'Recording…' : 'Clearing…',
      id: app.id,
      panel: current ? kind : 'earlier',
      // Focus lands on the panel itself after a record, so a second press of Enter cannot undo it.
      focus: action === 'sent' ? [`panel-step-${app.id}`, `panel-decision-${app.id}`]
        : current ? [`draft-${kind}-${app.id}`, `panel-step-${app.id}`, `panel-decision-${app.id}`]
        : [`panel-decision-${app.id}`],
      say: () => (action === 'sent'
        ? `Recorded: the ${what} to ${app.answers.fullName} went out. Undo is the next button.`
        : `The record of the ${what} is cleared.`),
    }, async () => {
      const path = kind === 'call' ? 'call' : 'email';
      const body = kind === 'call' ? { action, seen: app.version } : { kind, action, seen: app.version };
      replace((await api('POST', `/api/applications/${app.id}/${path}`, body)).application);
      // In a list narrowed to who is owed this, they stay in view until the list changes.
      if (state.owing) state.kept.add(app.id);
      if (action === 'sent') state.recorded.add(mark);
      else state.recorded.delete(mark);
    });
  };

  const invitation = (app, action) =>
    act({ key: `inv-${action}-${app.id}`, id: app.id, panel: 'decision' },
      async () => replace((await api('POST', `/api/applications/${app.id}/invitation`, { action })).application));

  // Only ever open a draft in Gmail.
  function safeDraftUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && url.hostname === 'mail.google.com') return url.toString();
    } catch (_) { /* fall through */ }
    return null;
  }

  async function copy(text, button, what) {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
      say(`${what} copied.`);
    } catch (_) {
      button.textContent = 'Copy failed';
      say(`${what} could not be copied. Select it and copy it by hand.`, true);
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 1600);
  }

  // A button that changes something. While any request is out every such
  // button is switched off without losing focus, and the one that was pressed
  // says what it is doing.
  function actionButton({ key, label, busy, primary, quiet, off, name, onclick }) {
    const running = Boolean(state.busy && state.busy.key === key);
    return h('button', {
      type: 'button',
      class: quiet ? 'link' : `btn${primary ? ' primary' : ''}`,
      'data-focus': key,
      'aria-disabled': state.busy || off ? 'true' : null,
      'aria-label': running ? null : name || null,
      onclick: () => { if (!state.busy && !off) onclick(); },
    }, running ? busy || label : label);
  }

  // ---------- sign-in ----------

  async function onCredential(response) {
    try {
      state.me = (await api('POST', '/api/session', { credential: response.credential })).email;
      await load();
    } catch (err) {
      showGate(err.status === 403
        ? 'This Google account is not authorized to review applications.'
        : 'Sign-in did not work. Please try again.');
    }
  }

  function mountGoogle(place) {
    const clientId = state.config.googleClientId;
    if (!clientId) {
      place.append(h('p', { class: 'dev-note' }, 'Google sign-in is not configured on this server.'));
      return;
    }
    const draw = () => {
      window.google.accounts.id.initialize({ client_id: clientId, callback: onCredential, auto_select: false, ux_mode: 'popup' });
      window.google.accounts.id.renderButton(place, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'rectangular' });
    };
    if (window.google && window.google.accounts) return draw();
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = draw;
    script.onerror = () => place.append(h('p', { class: 'dev-note' }, 'Google sign-in could not load. Check your connection and reload.'));
    document.head.append(script);
  }

  function gate() {
    const google = h('div', { class: 'google' });
    const view = h('section', { class: 'gate' },
      state.gateNote ? h('p', { class: 'message', role: 'alert' }, state.gateNote) : null,
      h('h2', {}, 'Sign in to review applications'),
      h('p', {}, 'Use the Google account that has been authorized to review residency applications. Answers and notes here are private.'),
      google,
    );
    mountGoogle(google);

    if (state.config.devLogin) {
      const input = h('input', { type: 'email', name: 'email', placeholder: 'reviewer email', 'aria-label': 'Reviewer email (local testing)', required: true });
      view.append(
        h('form', {
          onsubmit: async (e) => {
            e.preventDefault();
            try {
              state.me = (await api('POST', '/api/dev-session', { email: input.value })).email;
              await load();
            } catch (err) {
              showGate(err.status === 403 ? 'That address is not on the reviewer list.' : 'Sign-in did not work.');
            }
          },
        }, input, h('button', { class: 'btn', type: 'submit' }, 'Local sign-in')),
        h('p', { class: 'dev-note' }, 'Local testing only. This form does not exist in production.'),
      );
    }
    return view;
  }

  // ---------- what is waiting ----------

  const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;

  // Who is still waiting on a reviewer. Someone is owed an answer until their
  // offer or their "not this time" email is recorded as sent.
  // The two things a reviewer can owe someone who is past the first read, and
  // the stage to look in for the people owed each.
  const OWING = {
    invite: {
      test: (a) => a.status === 'call' && !a.call.inviteSentAt,
      stage: 'call',
      what: 'a call invite',
    },
    email: {
      test: (a) => (a.status === 'approved' && !a.emails.welcome.sentAt) || (a.status === 'declined' && !a.emails.decline.sentAt),
      stage: 'all',
      what: 'a decision email',
    },
  };
  function owed() {
    if (state.apps.length === 0) return null;
    const count = (test) => state.apps.filter(test).length;
    const fresh = count((a) => a.status === 'pending');
    const calls = count((a) => a.status === 'call');
    const invites = count(OWING.invite.test);
    const emails = count(OWING.email.test);
    const total = fresh + calls + emails;
    const date = state.config && state.config.decisionDate ? ` by ${state.config.decisionDate}` : '';
    const parts = [
      fresh ? { key: 'fresh', text: `${fresh} new to read` } : null,
      invites ? { key: 'invite', text: many(invites, 'call invite to send', 'call invites to send') } : null,
      emails ? { key: 'email', text: many(emails, 'decision email to send', 'decision emails to send') } : null,
    ].filter(Boolean);
    return {
      headline: total === 0 ? 'Everyone who applied has their answer.' : `${many(total, 'person is', 'people are')} still owed an answer${date}.`,
      parts,
      rest: parts.length ? `${parts.map((part) => part.text).join(', ')}.` : '',
    };
  }
  function owedSentence() {
    const o = owed();
    return o ? [o.headline, o.rest].filter(Boolean).join(' ') : '';
  }

  // Each count in that sentence is a way in. Pressing one shows exactly those
  // people: the right stage, every seat, no search, and only who is still owed.
  function showOwed(key) {
    state.query = '';
    state.beforeSearch = null;
    state.seat = '';
    state.kept.clear();
    state.owing = key === 'fresh' ? '' : key;
    state.filter = key === 'fresh' ? 'pending' : OWING[key].stage;
    render();
    say(listLine());
  }
  function owingText() {
    const n = state.apps.filter((a) => inSeat(a) && OWING[state.owing].test(a)).length;
    const seat = state.seat ? ` for ${state.seat}` : '';
    return n
      ? `Showing ${many(n, 'person', 'people')} owed ${OWING[state.owing].what}${seat}.`
      : `Nobody is owed ${OWING[state.owing].what}${seat} now.`;
  }
  // The line above the list that says it is narrowed, with the way out.
  function owingLine() {
    if (!state.owing || !visible().length) return null;
    return h('p', { class: 'owing' }, owingText(), ' ',
      h('button', { type: 'button', class: 'link', 'data-focus': 'owing-clear', onclick: () => { state.owing = ''; state.kept.clear(); landOn('list'); } }, 'Show everyone'));
  }

  // What the list holds now, in a few words. Read out whenever a stage, a seat
  // or the search changes it, since the change itself makes no sound.
  function listLine() {
    if (state.owing) return owingText();
    const n = visible().length;
    const q = state.query.trim();
    const where = [state.filter === 'all' ? (q ? 'Every stage' : 'All') : state.labels[state.filter], state.seat].filter(Boolean).join(', ');
    return q ? `${where}: ${many(n, 'match', 'matches')} for "${q}".` : `${where}: ${many(n, 'application', 'applications')}.`;
  }
  // Typing changes the list on every key, so the count waits for a pause.
  let listTimer = 0;
  function sayListSoon() {
    clearTimeout(listTimer);
    listTimer = setTimeout(() => say(listLine()), 700);
  }
  // After a button that changes what is listed and is then gone: focus moves to
  // the search box or the first row, and the new count is read out.
  function landOn(where) {
    const list = visible();
    const first = list.length ? [`row-${list[0].id}`] : [];
    target = { keys: where === 'search' ? ['search'] : [...first, `filter-${state.filter}`, 'search'], scroll: true };
    render();
    clearTimeout(listTimer);
    say(listLine());
  }
  function clearSearch() {
    state.query = '';
    if (state.beforeSearch) state.filter = state.beforeSearch;
    state.beforeSearch = null;
  }

  // On a phone this line shares a row with the seats toggle, so there it is
  // kept short and never grows: the row does not reflow as the minutes pass.
  const phone = window.matchMedia('(max-width: 40rem)');
  function freshText() {
    if (state.refreshing) return 'Refreshing…';
    const mins = Math.floor((Date.now() - state.fetchedAt) / 60000);
    const ago = mins < 1 ? 'just now'
      : !phone.matches ? `${mins} min ago`
      : mins < 60 ? `${mins}m ago` : `${Math.floor(mins / 60)}h ago`;
    if (state.stale) return `${state.stale} Updated ${ago}`;
    if (pendingRender) return 'New changes held while you type';
    return `Updated ${ago}`;
  }
  function paintFresh() {
    const el = document.getElementById('fresh-text');
    if (el) el.textContent = freshText();
  }
  phone.addEventListener('change', paintFresh);

  // The decision is five seats, one per field. Each seat shows how many people
  // stand where, and pressing one narrows the list to it.
  // Like the stage counts, a seat's counts follow the search. A seat shows
  // only the stages it has someone in, so the strip is not a row of noughts.
  // The count that matters most: offers out, against the seats there are.
  const offers = () => state.apps.filter((a) => a.status === 'approved');
  function seatsLine() {
    const n = offers().length;
    return `${n} of ${state.seats.length} seats offered`;
  }

  function seats() {
    if (!state.seats.length || !state.apps.length) return null;
    const searching = Boolean(state.query.trim());
    const pool = state.apps.filter((a) => hit(a).ok);
    const tally = (list, seat, status) => list.filter((a) => a.answers.seat === seat && a.status === status).length;
    const offered = offers().length;
    const buttons = state.seats.map((seat) => {
      const parts = [[tally(pool, seat, 'pending'), 'new'], [tally(pool, seat, 'call'), 'at call'], [tally(pool, seat, 'approved'), 'offered']]
        .filter(([n]) => n > 0)
        .map(([n, word]) => `${n} ${word}`);
      const passed = tally(pool, seat, 'declined');
      // Nobody in play: say whether that is because nobody applied, or nobody is left.
      const none = passed ? `${passed} ${state.labels.declined.toLowerCase()}` : searching ? 'No matches' : 'No one yet';
      const counts = parts.length ? parts.join(', ') : none.toLowerCase();
      return h('button', {
        type: 'button',
        class: 'seat',
        'data-focus': `seat-${seat}`,
        'aria-pressed': String(state.seat === seat),
        'aria-label': `${seat}: ${counts}${searching && (parts.length || passed) ? ', matching the search' : ''}`,
        onclick: () => {
          state.seat = state.seat === seat ? '' : seat;
          state.kept.clear();
          if (state.seat && !state.owing && !visible().length && state.apps.some((a) => inSeat(a) && hit(a).ok)) state.filter = 'all';
          render();
          say(listLine());
        },
      },
        h('span', { class: 'seat-name' }, seat),
        h('span', { class: `seat-counts${parts.length ? ' some' : ''}` }, parts.length ? parts.join(' · ') : none));
    });
    // A seat in use as a filter is never hidden.
    const open = state.seatsOpen || Boolean(state.seat);
    const flip = () => {
      state.seatsOpen = !open;
      if (open) state.seat = '';
      render();
      say(open ? 'Seats hidden.' : 'Seats shown. Each one filters the list.');
    };
    return {
      open,
      flip,
      toggle: h('button', {
        type: 'button',
        class: 'seats-toggle',
        'data-focus': 'seats-toggle',
        'aria-expanded': String(open),
        'aria-controls': 'seats',
        onclick: flip,
      }, state.seat ? `Seat: ${state.seat}` : `Seats: ${offered} of ${state.seats.length} offered`),
      group: h('div', { class: 'seats', id: 'seats', role: 'group', 'aria-label': 'Filter by seat', 'data-open': String(open) }, buttons),
    };
  }

  // One run of elements, in the order they are read: who is waiting, the seats
  // (behind a toggle on a small screen), and how fresh the list is.
  function summary() {
    const o = owed();
    const s = seats();
    const waiting = h('p', { class: 'waiting' });
    if (o) {
      waiting.append(h('strong', {}, o.headline));
      o.parts.forEach((part, i) => {
        waiting.append(i === 0 ? ' ' : ', ', h('button', {
          type: 'button',
          class: 'link',
          'data-focus': `owed-${part.key}`,
          title: 'Show these people',
          onclick: () => showOwed(part.key),
        }, part.text));
      });
      if (o.parts.length) waiting.append('.');
    }
    // The count of seats offered opens the seats. On a small screen the toggle under the sentence does.
    if (s) {
      waiting.append(' ', h('span', { class: `seats-said${offers().length > state.seats.length ? ' over' : ''}` },
        h('button', {
          type: 'button',
          class: 'link',
          'data-focus': 'seats-said',
          'aria-expanded': String(s.open),
          'aria-controls': 'seats',
          title: s.open ? 'Hide the seats' : 'Show each seat',
          onclick: s.flip,
        }, seatsLine()), '.'));
    }
    return h('div', { class: 'summary' },
      waiting,
      s ? s.toggle : null,
      h('p', { class: 'fresh' },
        h('span', { id: 'fresh-text' }, freshText()),
        h('button', { type: 'button', class: 'link roomy', 'data-focus': 'refresh', onclick: () => refresh({ manual: true }) }, 'Refresh')),
      s ? s.group : null);
  }

  // ---------- list ----------

  const inSeat = (app) => !state.seat || app.answers.seat === state.seat;
  const inStage = (app) => state.filter === 'all' || app.status === state.filter || state.kept.has(app.id);
  const inOwing = (app) => !state.owing || OWING[state.owing].test(app) || state.kept.has(app.id);

  // Does this application match the search? Search reads everything a reviewer
  // can see: who they are, what they wrote, and the private notes. When the
  // match is not in the row itself, the row shows the words around it.
  function hit(app) {
    const q = state.query.trim().toLowerCase();
    if (!q) return { ok: true };
    const a = app.answers;
    if ([a.fullName, a.email, a.roleAndOrg, a.city, a.seat, a.stage].some((v) => String(v || '').toLowerCase().includes(q))) return { ok: true };
    const places = [
      ...state.questions.map(([, key]) => ['their answers', a[key]]),
      ['the team answer', [a.team, a.teammate].filter(Boolean).join(': ')],
      ['their links', [a.linkedinUrl, a.links].filter(Boolean).join(' ')],
      ['your notes', app.notes.text],
    ];
    for (const [where, value] of places) {
      const text = String(value || '').replace(/\s+/g, ' ');
      const at = text.toLowerCase().indexOf(q);
      if (at === -1) continue;
      const from = Math.max(0, at - 32);
      const to = Math.min(text.length, at + q.length + 56);
      return { ok: true, where, snippet: `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}` };
    }
    return { ok: false };
  }

  const visible = () => state.apps.filter((a) => inSeat(a) && inStage(a) && inOwing(a) && hit(a).ok);

  // A phone has no "/" key to point at.
  const touchOnly = window.matchMedia('(hover: none) and (pointer: coarse)');

  function toolbar() {
    const searching = Boolean(state.query.trim());
    const pool = state.apps.filter((a) => inSeat(a) && hit(a).ok);
    const counts = { pending: 0, call: 0, approved: 0, declined: 0, all: pool.length };
    for (const a of pool) counts[a.status] = (counts[a.status] || 0) + 1;
    const tabs = [['pending', state.labels.pending], ['call', state.labels.call], ['approved', state.labels.approved], ['declined', state.labels.declined], ['all', 'All']];
    return h('div', { class: 'toolbar' },
      h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter by stage' },
        tabs.map(([key, label]) =>
          h('button', {
            type: 'button',
            class: 'filter',
            'data-focus': `filter-${key}`,
            'aria-pressed': String(state.filter === key),
            'aria-label': `${label}, ${counts[key]}${searching ? (counts[key] === 1 ? ' match' : ' matches') : ''}`,
            onclick: () => { state.filter = key; state.beforeSearch = null; state.owing = ''; state.kept.clear(); render(); say(listLine()); },
          }, label, h('span', { class: 'count' }, counts[key])))),
      h('input', {
        type: 'search',
        class: 'search',
        'data-focus': 'search',
        placeholder: keysOn && !touchOnly.matches ? 'Type / to search names, answers, notes' : 'Search names, answers, notes',
        'aria-label': 'Search every stage: names, answers and notes',
        value: state.query,
        oninput: (e) => {
          const was = Boolean(state.query.trim());
          state.query = e.target.value;
          const is = Boolean(state.query.trim());
          // A search looks in every stage. Clearing it goes back to the tab that was open.
          if (!was && is) { state.beforeSearch = state.filter; state.filter = 'all'; state.owing = ''; }
          if (was && !is && state.beforeSearch) { state.filter = state.beforeSearch; state.beforeSearch = null; }
          if (!e.isComposing) { render(); sayListSoon(); }
        },
        oncompositionend: () => { render(); sayListSoon(); },
      }),
    );
  }

  function emptyState() {
    const box = (title, body, action) =>
      h('div', { class: 'empty' }, h('div', { class: 'empty-text' }, h('strong', {}, title), body, action || null));
    // Each of these buttons changes what is listed and is then gone, so it says where focus goes next.
    const offer = (label, key, run, where) => h('button', { type: 'button', class: 'btn', 'data-focus': key, onclick: () => { run(); landOn(where); } }, label);
    if (state.apps.length === 0) {
      return box('No applications yet.', 'When someone applies on the residency page, their application appears here as new.');
    }
    if (state.owing) {
      return box(owingText(), '', offer('Show everyone', 'empty-all', () => { state.owing = ''; }));
    }
    const q = state.query.trim();
    const pool = state.apps.filter((a) => inSeat(a) && hit(a).ok);
    const stage = state.filter === 'all' ? '' : state.labels[state.filter];
    if (q && pool.length === 0) {
      return box(`No matches for "${q}"${state.seat ? ` in ${state.seat}` : ''}.`,
        'Search looks at names, answers and your notes, in every stage.',
        offer('Clear the search', 'empty-clear', clearSearch, 'search'));
    }
    if (q) {
      return box(`No matches under ${stage}.`,
        `${many(pool.length, 'match', 'matches')} in other stages.`,
        offer('Show all matches', 'empty-all', () => { state.filter = 'all'; }));
    }
    if (state.seat) {
      return pool.length
        ? box(`Nobody under ${stage} for ${state.seat}.`,
            `${many(pool.length, 'person', 'people')} for this seat in other stages.`,
            offer('Show everyone for this seat', 'empty-all', () => { state.filter = 'all'; }))
        : box(`Nobody has applied for ${state.seat} yet.`, '', offer('Show every seat', 'empty-seats', () => { state.seat = ''; }));
    }
    const messages = {
      pending: ['Nothing new to read.', 'New applications land here first.'],
      call: ['Nobody is at the call stage.', 'Move someone to a call to invite them to 20 minutes before you decide.'],
      approved: ['No offers yet.', 'When you offer someone a seat, they move here.'],
      declined: ['Nobody has been turned down.', 'People you pass on move here.'],
    };
    const [title, body] = messages[state.filter] || ['Nothing here.', ''];
    return box(title, body);
  }

  // The form's hidden spam-check field was filled in (see README, "The spam check").
  function tripped(app) {
    return Boolean(app.spamCheck && app.spamCheck.tripped);
  }

  const notesDirty = (app) => state.drafts[app.id] !== undefined && state.drafts[app.id].trim() !== app.notes.text;

  function chips(app) {
    const out = [h('span', { class: `chip ${app.status}` }, state.labels[app.status])];
    if (tripped(app)) out.push(h('span', { class: 'chip warn' }, 'Check for spam'));
    // What this person is still owed from a reviewer, if anything.
    if (app.status === 'call') {
      out.push(h('span', { class: `chip ${app.call.inviteSentAt ? '' : 'quiet'}` }, app.call.inviteSentAt ? 'Call invite sent' : 'Call invite not sent'));
    }
    if (app.status === 'approved' && !app.emails.welcome.sentAt) out.push(h('span', { class: 'chip quiet' }, 'Offer email not sent'));
    if (app.status === 'declined' && !app.emails.decline.sentAt) out.push(h('span', { class: 'chip quiet' }, 'Email not sent'));
    if (notesDirty(app)) out.push(h('span', { class: 'chip quiet' }, 'Unsaved notes'));
    else if (app.notes.text) out.push(h('span', { class: 'chip quiet' }, 'Notes'));
    // The Slack invitation step is not used for the residency. A record only shows if one somehow exists.
    if (app.invitation.status !== 'not_sent') out.push(h('span', { class: 'chip' }, INVITATION_LABELS[app.invitation.status]));
    return out;
  }

  // Opening an application brings its decision buttons into view.
  const narrow = window.matchMedia('(max-width: 52rem)');
  // The two layouts put the panels in a different order, so crossing between them redraws.
  narrow.addEventListener('change', () => { if (state.view === 'list') render(); });
  function reveal(id) {
    const detail = document.getElementById(`detail-${id}`);
    const decision = detail && detail.querySelector('.decision');
    if (!decision) return;
    let gap;
    if (narrow.matches) {
      // The decision is pinned to the bottom of the window, but only once the
      // application under the row has come far enough into view to hold it.
      gap = detail.getBoundingClientRect().top - (window.innerHeight - decision.offsetHeight - 72);
    } else {
      const buttons = detail.querySelector('.decision .actions') || decision;
      gap = buttons.getBoundingClientRect().bottom - window.innerHeight + 16;
    }
    if (gap <= 0) return;
    // Never so far that the row that was pressed leaves the top of the window.
    const rowTop = detail.parentElement.getBoundingClientRect().top - 8;
    window.scrollBy({ top: Math.max(0, Math.min(gap, rowTop)), behavior: 'instant' });
  }

  // Closing an application puts away any problem that was showing in it.
  function shut(id) {
    state.open.delete(id);
    if (state.error && state.error.id === id) state.error = null;
  }

  function toggle(id) {
    if (state.open.has(id)) shut(id);
    else state.open.add(id);
    render();
    if (state.open.has(id)) reveal(id);
  }

  function row(app) {
    const open = state.open.has(app.id);
    const a = app.answers;
    const meta = [a.seat, a.stage, a.roleAndOrg].filter(Boolean).join(' · ');
    const found = hit(app);
    const moved = state.kept.has(app.id) && state.filter !== 'all' && app.status !== state.filter;
    return h('li', { class: 'app', 'data-app': app.id },
      h('h3', { class: 'row-head' },
        h('button', {
          type: 'button',
          class: 'row',
          'data-focus': `row-${app.id}`,
          'aria-expanded': String(open),
          'aria-controls': open ? `detail-${app.id}` : null,
          onclick: () => toggle(app.id),
        },
          h('span', { class: 'row-who' },
            h('span', { class: 'row-name' }, a.fullName),
            h('span', { class: 'row-meta' }, meta)),
          h('span', { class: 'row-side' }, chips(app), h('span', { class: 'row-date' }, onDay(app.createdAt))),
          found.snippet ? h('span', { class: 'row-note' }, `In ${found.where}: ${found.snippet}`) : null,
          moved ? h('span', { class: 'row-note' }, `Now under ${state.labels[app.status]}. It stays in this list until you switch tabs.`) : null,
        )),
      open ? detail(app) : null,
    );
  }

  // ---------- one application ----------

  function detail(app) {
    const a = app.answers;
    const step = STEP_OF[app.status] || null;
    const earlierKinds = Object.keys(STEPS).filter((kind) => kind !== step && sentOf(app, kind).at);

    // A problem is shown in the panel whose button was pressed. If that panel
    // is no longer there (the stage changed under it), the decision panel has it.
    const present = new Set(['decision', 'notes', step, earlierKinds.length ? 'earlier' : null]);
    const mine = state.error && state.error.id === app.id ? state.error : null;
    const at = mine ? (present.has(mine.panel) ? mine.panel : 'decision') : null;
    const problem = (panel) => (at === panel ? h('p', { class: 'message' }, mine.text) : null);

    // Seat and stage are questions 2 and 3 on the form. They are in the row above
    // too, and are repeated here in a line each so the numbers run without a gap.
    const short = state.facts.filter(([, key]) => ['seat', 'stage'].includes(key)).map(([label, key]) => [state.numbers[key], label, a[key], true]);
    const answers = state.questions.map(([q, key]) => [state.numbers[key], q, a[key], false]).concat(short)
      .filter(([, , text]) => text)
      .sort((x, y) => (x[0] || 99) - (y[0] || 99));

    const written = h('div', { class: 'written' },
      tripped(app)
        ? h('p', { class: 'spam-check' },
            h('strong', {}, 'Check this one before you trust it. '),
            "It filled in a field on the form that people can't see. That is usually a bot, but a browser's autofill can do it for a real person too. It was kept so you can decide. No receipt email was sent.")
        : null,
      h('div', { class: 'answers' }, answers.map(([n, q, text, brief]) =>
        h('div', { class: `answer${brief ? ' brief' : ''}` }, h('h4', {}, n ? h('span', { class: 'qn' }, `${n}. `) : null, q), h('p', {}, text)))),
      // Notes are written while reading, so they sit under the answers.
      notesPanel(app, problem),
      app.otherApplications > 0
        ? h('p', { class: 'also' }, `This email address has ${many(app.otherApplications, 'other application', 'other applications')} on file.`)
        : null,
      history(app),
    );

    const id = `detail-${app.id}`;
    // On a small screen, an email that is still owed is the pinned bar.
    const stepFirst = narrow.matches && Boolean(step) && !sentOf(app, step).at;
    const stepHere = step ? stepPanel(app, step, problem, stepFirst) : null;
    const earlier = earlierPanel(app, earlierKinds, problem);

    // The decision comes straight after the row in the page, so Tab reaches its
    // buttons first and a screen reader meets it before the answers. Where it is
    // drawn is the stylesheet's business. On a small screen it is pinned to the
    // bottom of the window, and the email step sits above the answers where it
    // is found without scrolling to the end.
    if (stepFirst) {
      // The filled button is the next thing to do, so it is the one kept in reach
      // and the first stop for Tab. The decision waits under the answers.
      return h('div', { class: 'detail step-first', id }, stepHere, factsStrip(app), earlier, written, decisionPanel(app, problem));
    }
    if (narrow.matches) {
      return h('div', { class: 'detail', id }, decisionPanel(app, problem), factsStrip(app), stepHere, earlier, written);
    }
    // On a wide screen the decision and its step sit beside the answers.
    return h('div', { class: 'detail', id },
      h('div', { class: 'rail' }, h('div', { class: 'rail-pin' }, decisionPanel(app, problem), stepHere, earlier)),
      factsStrip(app), written);
  }

  // The short facts, in a strip above the answers. Seat, stage and where they
  // are now are already in the row above, which shows them in full once open.
  const IN_THE_ROW = ['seat', 'stage', 'roleAndOrg'];
  function factsStrip(app) {
    const a = app.answers;
    const fact = (label, value, wide) => h('div', { class: `fact${wide ? ' wide' : ''}` }, h('dt', {}, label), h('dd', {}, value));
    // Short facts sit two to a line. Anything longer than about this takes a line to itself.
    const long = (text) => String(text || '').length > 22;
    const profile = safeProfileUrl(a.linkedinUrl);
    const profileText = profile ? profile.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '') : a.linkedinUrl;
    const copyEmail = h('button', { type: 'button', class: 'link copy roomy', 'data-focus': `copy-${app.id}`, 'aria-label': 'Copy email address' }, 'Copy');
    copyEmail.addEventListener('click', () => copy(a.email, copyEmail, 'Email address'));

    const items = [];
    for (const [label, key] of state.facts) {
      if (IN_THE_ROW.includes(key) || key === 'teammate' || !a[key]) continue;
      // A teammate belongs with the team answer, not in a box of its own.
      if (key === 'team' && a.teammate) items.push(fact(label, [a.team, ': ', linked(a.teammate)], true));
      else items.push(fact(label, LINKED_FACTS.includes(key) ? linked(a[key]) : a[key], key === 'links' || long(a[key])));
    }
    // The automatic "we got it" email. Shown once it exists, or when it should have gone out and did not.
    const receipt = app.receipt && app.receipt.sentAt ? `Emailed ${fmt(app.receipt.sentAt)}`
      : state.config.receipt && state.config.receipt.on ? (tripped(app) ? 'Not emailed, because of the spam check' : 'Not emailed')
      : '';
    items.push(
      fact(onLinkedin(profile || a.linkedinUrl) ? 'LinkedIn' : 'Link', profile ? h('a', { href: profile, target: '_blank', rel: 'noopener noreferrer' }, profileText) : a.linkedinUrl, long(profileText)),
      fact('Email', h('span', { class: 'with-copy' }, h('a', { href: `mailto:${encodeURIComponent(a.email).replace(/%40/g, '@')}` }, a.email), copyEmail), true),
      fact('Applied', fmt(app.createdAt)),
      receipt ? fact('Receipt', receipt, long(receipt)) : null,
    );
    return h('dl', { class: 'facts' }, items);
  }

  // Where this person stands, and the buttons that change it. No button here
  // is ever the filled one: a decision is a choice between equals.
  function decisionPanel(app, problem) {
    const move = (label, status) => actionButton({
      key: `status-${status}-${app.id}`,
      label,
      busy: BUSY[status],
      onclick: () => setStatus(app, status),
    });
    // Each stage keeps its place in the row. Where this person stands is marked
    // there, not offered, so a second press in the same spot changes nothing.
    const slot = (status, label) => (app.status === status
      ? h('span', { class: 'btn here', 'aria-current': 'true' }, state.labels[status], h('span', { class: 'vh' }, ', where this one stands now'))
      : move(label, status));
    const locked = app.invitation.status !== 'not_sent';
    const at = app.review ? ` by ${by(app.review.by)} on ${fmt(app.review.at)}` : '';
    // Who else is up for the same seat, at the moment of deciding. Pressing it lists them.
    const seat = app.answers.seat;
    const rivals = state.apps.filter((a) => a.id !== app.id && a.answers.seat === seat);
    const standing = [['pending', 'new'], ['call', 'at call'], ['approved', 'offered']]
      .map(([status, word]) => [rivals.filter((a) => a.status === status).length, word])
      .filter(([n]) => n > 0)
      .map(([n, word]) => `${n} ${word}`)
      .join(', ');
    const seatLine = !state.seats.length || !seat ? null
      : !standing ? h('p', { class: 'meta seat-line' }, `Nobody else is in play for ${seat}.`)
      : h('p', { class: 'meta seat-line' }, `Also up for ${seat}: `,
          h('button', {
            type: 'button',
            class: 'link',
            'data-focus': `seat-line-${app.id}`,
            'aria-label': `${standing}. Show everyone up for ${seat}`,
            onclick: () => {
              state.seat = seat;
              state.owing = '';
              state.filter = 'all';
              state.kept.clear();
              render();
              say(listLine());
            },
          }, standing), '.');
    const stands = !app.review ? 'Nobody has acted on this one yet. A decision sends nothing: each email is a draft you send yourself.'
      : app.status === 'call' ? `Moved to a call${at}.`
      : app.status === 'pending' ? `Moved back to new${at}.`
      : app.status === 'approved' ? `Seat offered${at}.`
      : `Marked not this time${at}.`;
    // Nothing stops a sixth offer, or two for one seat. The page says so first.
    const out = offers().filter((a) => a.id !== app.id);
    const sameSeat = out.filter((a) => a.answers.seat === app.answers.seat);
    const caution = app.status === 'approved' || locked || !state.seats.length ? ''
      : out.length >= state.seats.length ? `All ${state.seats.length} seats already have an offer out. An offer here would be number ${out.length + 1}.`
      : sameSeat.length ? `${app.answers.seat} already has an offer out, to ${sameSeat.map((a) => a.answers.fullName).join(' and ')}.`
      : '';
    return h('section', { class: 'panel decision', tabindex: '-1', 'data-focus': `panel-decision-${app.id}`, 'aria-label': `Decision for ${app.answers.fullName}` },
      h('h4', {}, 'Decision'),
      h('div', { class: 'state' },
        h('span', { class: `chip ${app.status}` }, state.labels[app.status]),
        h('span', { class: 'for' }, app.answers.fullName),
        // Going back is kept apart from the three ways forward, and quieter than them.
        !locked && app.status !== 'pending' ? actionButton({
          key: `status-pending-${app.id}`,
          label: 'Back to new',
          busy: BUSY.pending,
          quiet: true,
          onclick: () => setStatus(app, 'pending'),
        }) : null),
      h('p', { class: 'meta' }, stands),
      seatLine,
      caution ? h('p', { class: 'meta caution' }, caution) : null,
      problem('decision'),
      locked
        ? h('p', { class: 'meta' }, 'A Slack invitation is on record. To change this decision, revoke the invitation in Slack and clear the record first.')
        : h('div', { class: 'actions' },
            slot('call', app.status === 'pending' ? 'Move to call' : 'Back to call'),
            slot('approved', 'Offer a seat'),
            slot('declined', 'Not this time')),
    );
  }

  // The email that goes with the stage this person is at. Writing it is the
  // step that stands out. Once the draft has been opened, recording it is.
  function draftLink(app, kind, primary) {
    const url = safeDraftUrl(kind === 'call' ? app.callInviteUrl : app.emailUrls && app.emailUrls[kind]);
    if (!url) return null;
    const mark = `${kind}-${app.id}`;
    const opened = () => { markDrafted(mark); setTimeout(render, 0); };
    return h('a', {
      class: `btn${primary ? ' primary' : ''}`,
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      'data-focus': `draft-${kind}-${app.id}`,
      onclick: opened,
      onauxclick: opened,
    },
      drafted.has(mark) ? 'Open the draft again' : STEPS[kind].write,
      h('span', { class: 'out', 'aria-hidden': 'true' }, '↗'),
      h('span', { class: 'vh' }, ' (opens Gmail in a new tab)'));
  }

  function stepPanel(app, kind, problem, bar) {
    const spec = STEPS[kind];
    const sent = sentOf(app, kind);
    const mark = `${kind}-${app.id}`;
    const title = `step-title-${app.id}`;
    const body = [];

    if (sent.at) {
      const mineJustNow = state.recorded.has(mark);
      body.push(
        h('p', { class: 'meta' },
          `Recorded by ${by(sent.by)} on ${fmt(sent.at)}.`,
          kind === 'call' ? ' After the call, add what you learned to the notes, then decide.' : ''),
        problem(kind),
        h('div', { class: 'actions' }, actionButton({
          key: `clear-${kind}-${app.id}`,
          label: mineJustNow ? 'Undo' : 'Clear record',
          busy: 'Clearing…',
          name: mineJustNow ? `Undo, the ${spec.what} was not sent` : `Clear record of the ${spec.what}`,
          onclick: () => record(app, kind, 'clear'),
        })));
    } else {
      const opened = drafted.has(mark);
      const link = draftLink(app, kind, !opened);
      body.push(
        h('p', { class: `meta${opened || !link ? ' nudge' : ''}` },
          !link ? `No draft could be made for this one. Write to ${app.answers.email} yourself, then record it here.`
            : opened ? `You opened this draft from here. Once it has gone to ${app.answers.email}, record it.`
            : `Opens a Gmail draft to ${app.answers.email}. Send it there, then record it here. `,
          link && !opened ? spec.hint() : ''),
        link && !opened && signedHint() ? h('p', { class: 'meta nudge signed' }, signedHint()) : null,
        problem(kind),
        h('div', { class: 'actions' },
          link,
          actionButton({
            key: `record-${kind}-${app.id}`,
            label: 'Record as sent',
            busy: 'Recording…',
            primary: opened || !link,
            onclick: () => record(app, kind, 'sent'),
          })));
    }

    return h('section', { class: 'panel step', tabindex: '-1', 'data-focus': `panel-step-${app.id}`, 'aria-labelledby': title },
      h('h4', { id: title }, spec.title, ' ', h('span', { class: `chip${sent.at ? '' : ' quiet'}` }, sent.at ? 'Sent' : 'Not sent'),
        // As a pinned bar it says whose email this is.
        bar ? h('span', { class: 'for' }, app.answers.fullName) : null),
      body);
  }

  // Emails that went out at an earlier stage. If the decision changes
  // afterwards the record stays, because the email did go out.
  function earlierPanel(app, kinds, problem) {
    if (!kinds.length) return null;
    return h('section', { class: 'panel earlier' },
      h('h4', {}, 'Sent earlier'),
      problem('earlier'),
      h('ul', {}, kinds.map((kind) => {
        const sent = sentOf(app, kind);
        return h('li', {},
          h('span', {}, `${STEPS[kind].title}, recorded by ${by(sent.by)} on ${fmt(sent.at)}.`),
          actionButton({
            key: `clear-${kind}-${app.id}`,
            label: 'Clear record',
            busy: 'Clearing…',
            quiet: true,
            name: `Clear record of the ${STEPS[kind].what}`,
            onclick: () => record(app, kind, 'clear'),
          }));
      })));
  }

  // Browsers that cannot size a text box to what is in it get a little help.
  const selfSizing = window.CSS && CSS.supports && CSS.supports('field-sizing', 'content');
  function fit(area) {
    if (selfSizing || !area.isConnected) return;
    area.style.height = 'auto';
    area.style.height = `${Math.min(area.scrollHeight + 2, Math.round(window.innerHeight * 0.6))}px`;
  }

  function notesPanel(app, problem) {
    const draft = state.drafts[app.id];
    const value = draft ?? app.notes.text;
    const dirty = notesDirty(app);
    const base = state.draftBase[app.id];
    // The saved notes changed after this reviewer started typing: show both.
    const clash = dirty && base !== undefined && (app.notes.updatedAt || '') !== base;

    // Typing does not redraw the page, so this button looks at the box when it is pressed.
    const saving = Boolean(state.busy && state.busy.key === `save-${app.id}`);
    const save = h('button', {
      type: 'button',
      class: 'btn',
      'data-focus': `save-${app.id}`,
      'aria-disabled': state.busy || !dirty ? 'true' : null,
      onclick: () => { if (!state.busy && notesDirty(app)) saveNotes(app); },
    }, saving ? 'Saving…' : 'Save notes');
    const unsaved = h('span', { class: 'unsaved', hidden: !dirty }, 'Not saved yet');
    const savedAt = state.saved[app.id];
    // When it was saved is in the line under the box, so this only says that it was.
    const saved = h('span', { class: 'saved', hidden: dirty || !savedAt }, savedAt ? 'Saved' : '');
    const area = h('textarea', {
      id: `notes-${app.id}`,
      'data-focus': `notes-${app.id}`,
      'data-fit': true,
      maxlength: '5000',
      placeholder: 'Context for the other reviewer, who they should meet, anything to follow up on.',
      oninput: (e) => {
        if (state.draftBase[app.id] === undefined) state.draftBase[app.id] = app.notes.updatedAt || '';
        state.drafts[app.id] = e.target.value;
        const changed = e.target.value.trim() !== app.notes.text;
        if (changed && !state.busy) save.removeAttribute('aria-disabled');
        else save.setAttribute('aria-disabled', 'true');
        // Said once, when the notes first differ from what is saved.
        if (changed && unsaved.hidden) say('These notes are not saved yet.');
        unsaved.hidden = !changed;
        saved.hidden = changed || !state.saved[app.id];
        fit(e.target);
      },
      onkeydown: (e) => {
        if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
        e.preventDefault();
        if (notesDirty(app)) saveNotes(app);
      },
    });
    area.value = value;

    return h('section', { class: 'panel notes', tabindex: '-1', 'data-focus': `panel-notes-${app.id}`, 'aria-labelledby': `notes-title-${app.id}` },
      h('h4', { id: `notes-title-${app.id}` }, h('label', { for: `notes-${app.id}` }, 'Private notes')),
      h('p', { class: 'meta' }, 'Only reviewers see these. The applicant never does.'),
      clash
        ? h('div', { class: 'theirs' },
            h('p', { class: 'meta' }, `${By(app.notes.updatedBy)} saved these notes on ${fmt(app.notes.updatedAt)}, after you started typing. Saving yours replaces them, so bring across what you need first.`),
            h('p', { class: 'theirs-text' }, app.notes.text || '(They cleared the notes.)'))
        : null,
      area,
      problem('notes'),
      h('div', { class: 'actions' }, save, unsaved, saved),
      app.notes.updatedAt ? h('p', { class: 'meta' }, `Last edited by ${by(app.notes.updatedBy)} on ${fmt(app.notes.updatedAt)}.`) : null,
    );
  }

  function invitationPanel(app) {
    const inv = app.invitation;
    const slack = state.config.slack;
    const body = [];
    const button = (label, action, primary) =>
      actionButton({ key: `inv-${action}-${app.id}`, label, primary, onclick: () => invitation(app, action) });

    if (inv.status === 'not_sent' && app.status !== 'approved') {
      body.push(h('p', { class: 'meta' }, 'Available once this application is approved. Applying or being approved never adds anyone to Slack on its own.'));
    } else if (inv.status === 'not_sent') {
      const copyBtn = h('button', { type: 'button', class: 'link copy', 'data-focus': `copyinv-${app.id}`, 'aria-label': 'Copy email address' }, 'Copy');
      copyBtn.addEventListener('click', () => copy(app.answers.email, copyBtn, 'Email address'));
      body.push(
        h('div', { class: 'state' }, h('span', { class: 'chip quiet' }, INVITATION_LABELS.not_sent)),
        h('p', { class: 'meta' }, 'Slack has no approved way for this tool to send invitations on your plan, so this step is done by hand.'),
        h('ol', { class: 'steps' },
          h('li', {}, h('a', { href: slack.invitePeopleUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Open invitations in Slack'), ' and choose Invite people.'),
          h('li', {}, 'Invite this one address as a member: ', app.answers.email, ' ', copyBtn),
          h('li', {}, 'Come back and record it, so the other reviewers know.')),
        h('p', { class: 'meta' }, 'Do not send a shared invite link. Each approved applicant gets an individual invitation.'),
        h('div', { class: 'actions' }, button('Record invitation sent', 'sent', Boolean(app.emails.welcome.sentAt))),
      );
    } else if (inv.status === 'sent') {
      body.push(
        h('div', { class: 'state' }, h('span', { class: 'chip' }, INVITATION_LABELS.sent)),
        h('p', { class: 'meta' }, `Recorded by ${by(inv.sentBy)} on ${fmt(inv.sentAt)}.`),
        h('div', { class: 'actions' }, button('Mark as joined', 'joined', true), button('Clear record', 'clear', false)),
      );
    } else {
      body.push(
        h('div', { class: 'state' }, h('span', { class: 'chip' }, INVITATION_LABELS.joined)),
        h('p', { class: 'meta' }, `Invited by ${by(inv.sentBy)} on ${fmt(inv.sentAt)}. Joined, recorded by ${by(inv.joinedRecordedBy)} on ${fmt(inv.joinedAt)}.`),
        h('div', { class: 'actions' }, button('Clear record', 'clear', false)),
      );
    }
    return h('section', { class: 'panel' }, h('h4', {}, 'Slack invitation'), body);
  }

  function history(app) {
    const describe = (e) => {
      const they = By(e.by);
      if (e.action === 'submitted') return e.spamCheck ? 'Application received, with the hidden spam-check field filled in' : 'Application received';
      if (e.action === 'receipt') return 'Receipt emailed to the applicant';
      if (e.action === 'notes') return `${they} edited the private notes`;
      if (e.action === 'status') return `${they} moved it from ${state.labels[e.from].toLowerCase()} to ${state.labels[e.to].toLowerCase()}`;
      if (e.action === 'invitation') return `${they} changed the invitation record from ${INVITATION_LABELS[e.from].toLowerCase()} to ${INVITATION_LABELS[e.to].toLowerCase()}`;
      if (e.action === 'call_invite') return e.to === 'sent' ? `${they} recorded the call invite as sent` : `${they} cleared the call invite record`;
      if (e.action === 'email') {
        const what = e.kind === 'welcome' ? 'offer' : 'not this time';
        return e.to === 'sent' ? `${they} recorded the ${what} email as sent` : `${they} cleared the ${what} email record`;
      }
      return e.action;
    };
    return h('details', {
      class: 'history',
      open: state.historyOpen.has(app.id),
      ontoggle: (e) => { if (e.target.open) state.historyOpen.add(app.id); else state.historyOpen.delete(app.id); },
    },
      h('summary', { 'data-focus': `history-${app.id}` }, `History (${app.history.length})`),
      h('ol', {}, app.history.map((e) => h('li', {}, `${fmt(e.at)}: ${describe(e)}`))));
  }

  // ---------- introductions (built, not used for the residency) ----------
  //
  // Who has been introduced to whom. Nothing here contacts anyone: a reviewer
  // makes the introduction themselves and records it.

  const INTRO_DONE = new Set(['made', 'happened']);
  const INTRO_NEXT = { suggested: 'asked', asked: 'made', made: 'happened' };
  const INTRO_ACTIONS = { suggested: 'Back to suggested', asked: 'Both asked', made: 'Made', happened: 'Happened', dropped: 'Drop' };
  const INTRO_CHIP = { suggested: 'quiet', asked: '', made: 'approved', happened: 'approved', dropped: 'declined' };

  const appById = (id) => state.apps.find((a) => a.id === id);
  const nameOf = (id) => { const a = appById(id); return a ? a.answers.fullName : 'Someone no longer on file'; };
  const otherName = (intro) => (intro.withId ? nameOf(intro.withId) : `${intro.outside.name} (outside the residency)`);
  const approvedAt = (a) => (a.review && a.review.at) || a.createdAt;
  const members = () => state.apps
    .filter((a) => a.status === 'approved')
    .sort((a, b) => a.answers.fullName.localeCompare(b.answers.fullName));

  // Approved members nobody has been introduced to yet, longest wait first.
  function owedIntros() {
    const introduced = new Set();
    for (const i of state.intros) {
      if (!INTRO_DONE.has(i.status)) continue;
      introduced.add(i.forId);
      if (i.withId) introduced.add(i.withId);
    }
    return members().filter((m) => !introduced.has(m.id)).sort((a, b) => (approvedAt(a) < approvedAt(b) ? -1 : 1));
  }

  // A rough guide only: other members whose answers share words with what
  // this person asked for. It runs in the browser and sends nothing anywhere.
  const COMMON = new Set(('about above after again also another because been before being between both could does doing down during each '
    + 'from further have having here into just like more most much need only other over same should some such than that their them then '
    + 'there these they this those through under until very want what when where which while will with within would your yours people '
    + 'someone anyone work working works building build help meet looking interested would').split(' '));
  const wordsIn = (text) => new Set((String(text || '').toLowerCase().match(/[a-zÀ-ɏ][a-zÀ-ɏ-]{3,}/g) || []).filter((w) => !COMMON.has(w)));
  function fitsFor(member) {
    const wants = wordsIn(`${member.answers.introWish} ${member.answers.workingOn}`);
    return members()
      .filter((m) => m.id !== member.id)
      .map((m) => {
        const has = wordsIn(`${m.answers.canHelpWith} ${m.answers.roleAndOrg} ${m.answers.workingOn}`);
        return { member: m, shared: [...wants].filter((w) => has.has(w)) };
      })
      .filter((f) => f.shared.length >= 2) // one shared word is noise
      .sort((a, b) => b.shared.length - a.shared.length)
      .slice(0, 3);
  }

  const replaceIntro = (updated) => {
    const i = state.intros.findIndex((x) => x.id === updated.id);
    if (i >= 0) state.intros[i] = updated;
  };

  const recordIntro = () =>
    act({ key: 'intro-record', panel: 'intro' }, async () => {
      const f = state.introForm;
      const body = { forId: f.forId, reason: f.reason, status: f.status };
      if (f.other === 'member') body.withId = f.withId;
      else body.outside = { name: f.outsideName, about: f.outsideAbout };
      const created = (await api('POST', '/api/introductions', body)).introduction;
      state.intros.unshift(created);
      state.introOpen.add(created.id);
      state.introForm = blankIntro();
    });

  const setIntroStatus = (intro, status) =>
    act({ key: `intro-${status}-${intro.id}`, panel: 'intro' },
      async () => replaceIntro((await api('POST', `/api/introductions/${intro.id}/status`, { status })).introduction));

  const saveIntroReason = (intro) =>
    act({ key: `intro-save-${intro.id}`, panel: 'intro' }, async () => {
      replaceIntro((await api('POST', `/api/introductions/${intro.id}/reason`, { text: state.introDrafts[intro.id] ?? '' })).introduction);
      delete state.introDrafts[intro.id];
    });

  // Fills the form for one member and brings it into view.
  function startIntro(forId, withId) {
    state.introForm = { ...blankIntro(), forId, withId: withId || '' };
    state.error = null;
    render();
    const form = document.getElementById('intro-form');
    if (form) form.scrollIntoView({ block: 'start' });
    const next = document.getElementById(withId ? 'intro-reason' : 'intro-with');
    if (next) next.focus({ preventScroll: true });
  }

  function introFormPanel() {
    const f = state.introForm;
    const all = members();
    const memberSelect = (id, key, exclude) => {
      const select = h('select', { id, 'data-focus': id, onchange: (e) => { f[key] = e.target.value; render(); } },
        h('option', { value: '' }, 'Choose a member'),
        all.filter((m) => m.id !== exclude).map((m) => h('option', { value: m.id }, `${m.answers.fullName} · ${m.answers.roleAndOrg}`)));
      select.value = all.some((m) => m.id === f[key] && m.id !== exclude) ? f[key] : '';
      return select;
    };
    const textInput = (id, key, attrs) => {
      const input = h('input', { type: 'text', id, 'data-focus': id, oninput: (e) => { f[key] = e.target.value; }, ...attrs });
      input.value = f[key];
      return input;
    };
    const choice = (value, text) => {
      const radio = h('input', { type: 'radio', name: 'intro-other', id: `intro-other-${value}`, 'data-focus': `intro-other-${value}`, onchange: () => { f.other = value; render(); } });
      radio.checked = f.other === value;
      return h('label', { class: 'option', for: `intro-other-${value}` }, radio, text);
    };
    const reason = h('textarea', {
      id: 'intro-reason',
      'data-focus': 'intro-reason',
      maxlength: '1000',
      placeholder: 'What each of them gets out of it. Only reviewers see this.',
      oninput: (e) => { f.reason = e.target.value; },
    });
    reason.value = f.reason;
    const status = h('select', { id: 'intro-status', 'data-focus': 'intro-status', onchange: (e) => { f.status = e.target.value; } },
      ['suggested', 'asked', 'made', 'happened'].map((key) => h('option', { value: key }, state.introLabels[key])));
    status.value = f.status;

    return h('section', { class: 'panel intro-form', id: 'intro-form' },
      h('h2', {}, 'Record an introduction'),
      h('p', { class: 'meta' }, 'This records it for you and the other reviewers. It does not contact anyone: you make the introduction yourself.'),
      h('div', { class: 'fields' },
        h('div', { class: 'field' }, h('label', { for: 'intro-for' }, 'For'), memberSelect('intro-for', 'forId', '')),
        h('fieldset', { class: 'field choice' },
          h('legend', {}, 'Introduce them to'),
          choice('member', 'Another member'),
          choice('outside', 'Someone outside the residency')),
        f.other === 'member'
          ? h('div', { class: 'field' }, h('label', { for: 'intro-with' }, 'Member'), memberSelect('intro-with', 'withId', f.forId))
          : [
              h('div', { class: 'field' }, h('label', { for: 'intro-outside-name' }, 'Their name'), textInput('intro-outside-name', 'outsideName', { maxlength: '120' })),
              h('div', { class: 'field' }, h('label', { for: 'intro-outside-about' }, 'Who they are'), textInput('intro-outside-about', 'outsideAbout', { maxlength: '200', placeholder: 'Role and organization' })),
            ],
        h('div', { class: 'field wide' }, h('label', { for: 'intro-reason' }, 'Why they should meet'), reason),
        h('div', { class: 'field' }, h('label', { for: 'intro-status' }, 'Where it stands'), status)),
      h('div', { class: 'actions' }, actionButton({ key: 'intro-record', label: 'Record introduction', busy: 'Recording…', primary: true, onclick: recordIntro })));
  }

  function owedRow(m) {
    const open = state.owedOpen.has(m.id);
    const a = m.answers;
    const days = Math.max(0, Math.floor((Date.now() - Date.parse(approvedAt(m))) / 86400000));
    const underway = state.intros.filter((i) => ['suggested', 'asked'].includes(i.status) && (i.forId === m.id || i.withId === m.id)).length;
    return h('li', { class: 'app' },
      h('button', {
        type: 'button',
        class: 'row',
        'data-focus': `owed-${m.id}`,
        'aria-expanded': String(open),
        onclick: () => { open ? state.owedOpen.delete(m.id) : state.owedOpen.add(m.id); render(); },
      },
        h('span', { class: 'row-who' },
          h('span', { class: 'row-name' }, a.fullName),
          h('span', { class: 'row-meta' }, `${a.roleAndOrg} · ${a.city}`)),
        h('span', { class: 'row-side' },
          underway ? h('span', { class: 'chip quiet' }, `${underway} under way`) : null,
          h('span', { class: 'row-date' }, days === 0 ? 'approved today' : `approved ${many(days, 'day', 'days')} ago`))),
      open ? owedDetail(m) : null);
  }

  function owedDetail(m) {
    const a = m.answers;
    const fits = fitsFor(m);
    const asked = [
      ['Who they asked to meet', a.introWish],
      ['What they can help with', a.canHelpWith],
      ['What they are working on', a.workingOn],
    ];
    return h('div', { class: 'detail' },
      h('div', { class: 'answers' }, asked.map(([q, text]) => h('div', { class: 'answer' }, h('h4', {}, q), h('p', {}, text)))),
      h('div', {},
        h('section', { class: 'panel' },
          h('h4', {}, 'Possible fits'),
          h('p', { class: 'meta' }, 'Other members whose answers share words with what this person asked for. A rough guide, not a recommendation.'),
          fits.length
            ? h('ul', { class: 'fits' }, fits.map((f) => h('li', {},
                h('span', { class: 'fit-who' }, h('strong', {}, f.member.answers.fullName), ` · ${f.member.answers.roleAndOrg}`),
                h('span', { class: 'meta' }, `Shared words: ${f.shared.slice(0, 6).join(', ')}`),
                h('button', { type: 'button', class: 'link', 'data-focus': `fit-${m.id}-${f.member.id}`, onclick: () => startIntro(m.id, f.member.id) }, 'Introduce them'))))
            : h('p', { class: 'meta' }, 'No obvious fit among the current members.'),
          h('div', { class: 'actions' },
            h('button', { type: 'button', class: 'btn', 'data-focus': `owed-start-${m.id}`, onclick: () => startIntro(m.id, '') }, 'Record an introduction for them')))));
  }

  function introRow(intro) {
    const open = state.introOpen.has(intro.id);
    return h('li', { class: 'app' },
      h('button', {
        type: 'button',
        class: 'row',
        'data-focus': `intro-${intro.id}`,
        'aria-expanded': String(open),
        onclick: () => { open ? state.introOpen.delete(intro.id) : state.introOpen.add(intro.id); render(); },
      },
        h('span', { class: 'row-who' }, h('span', { class: 'row-name' }, `${nameOf(intro.forId)} and ${otherName(intro)}`)),
        h('span', { class: 'row-side' },
          h('span', { class: `chip ${INTRO_CHIP[intro.status]}` }, state.introLabels[intro.status]),
          h('span', { class: 'row-date' }, onDay(intro.updatedAt)))),
      open ? introDetail(intro) : null);
  }

  function introDetail(intro) {
    const person = (id) => {
      const a = appById(id);
      return a ? `${a.answers.fullName} · ${a.answers.roleAndOrg}` : 'Someone no longer on file';
    };
    const draft = state.introDrafts[intro.id];
    const save = h('button', {
      type: 'button',
      class: 'btn',
      'data-focus': `intro-save-${intro.id}`,
      disabled: Boolean(state.busy) || draft === undefined || draft.trim() === intro.reason,
      onclick: () => saveIntroReason(intro),
    }, 'Save');
    const area = h('textarea', {
      id: `intro-reason-${intro.id}`,
      'data-focus': `intro-reason-${intro.id}`,
      maxlength: '1000',
      oninput: (e) => {
        state.introDrafts[intro.id] = e.target.value;
        save.disabled = Boolean(state.busy) || e.target.value.trim() === intro.reason;
      },
    });
    area.value = draft ?? intro.reason;
    const describe = (e) => {
      if (e.action === 'created') return `${by(e.by)} recorded it as ${state.introLabels[e.to].toLowerCase()}`;
      if (e.action === 'status') return `${by(e.by)} moved it from ${state.introLabels[e.from].toLowerCase()} to ${state.introLabels[e.to].toLowerCase()}`;
      if (e.action === 'reason') return `${by(e.by)} edited the reason`;
      return e.action;
    };
    const next = INTRO_NEXT[intro.status];
    return h('div', { class: 'detail' },
      h('div', {},
        h('dl', { class: 'facts' },
          h('div', { class: 'fact wide' }, h('dt', {}, 'For'), h('dd', {}, person(intro.forId))),
          h('div', { class: 'fact wide' }, h('dt', {}, 'With'), h('dd', {}, intro.withId ? person(intro.withId) : `${intro.outside.name}${intro.outside.about ? ` · ${intro.outside.about}` : ''} (outside the residency)`))),
        h('div', { class: 'field wide spaced' },
          h('label', { for: `intro-reason-${intro.id}` }, 'Why they should meet'),
          area,
          h('div', { class: 'actions' }, save)),
        h('details', { class: 'history' },
          h('summary', { 'data-focus': `intro-history-${intro.id}` }, `History (${intro.history.length})`),
          h('ol', {}, intro.history.map((e) => h('li', {}, `${fmt(e.at)}: ${describe(e)}`))))),
      h('div', {},
        h('section', { class: 'panel' },
          h('h4', {}, 'Where it stands'),
          h('div', { class: 'state' }, h('span', { class: `chip ${INTRO_CHIP[intro.status]}` }, state.introLabels[intro.status])),
          h('p', { class: 'meta' }, `Recorded by ${by(intro.createdBy)} on ${fmt(intro.createdAt)}.${intro.updatedAt !== intro.createdAt ? ` Last changed by ${by(intro.updatedBy)} on ${fmt(intro.updatedAt)}.` : ''}`),
          h('div', { class: 'actions' },
            Object.keys(INTRO_ACTIONS).filter((key) => key !== intro.status).map((key) =>
              actionButton({ key: `intro-${key}-${intro.id}`, label: INTRO_ACTIONS[key], primary: key === next, onclick: () => setIntroStatus(intro, key) }))))));
  }

  function introductionsView() {
    if (members().length === 0) {
      return [h('div', { class: 'empty' },
        h('div', { class: 'empty-text' },
          h('strong', {}, 'No members yet.'),
          'Introductions start once an application is approved. Approved members appear here with who they asked to meet.'))];
    }
    const waitingFor = owedIntros();
    return [
      state.error && state.error.panel === 'intro' ? h('p', { class: 'message' }, state.error.text) : null,
      introFormPanel(),
      h('section', { class: 'block' },
        h('h2', {}, 'Owed an introduction', h('span', { class: 'count' }, waitingFor.length)),
        h('p', { class: 'meta' }, 'Approved members nobody has been introduced to yet, longest wait first. An introduction counts once it is made.'),
        waitingFor.length ? h('ul', { class: 'apps' }, waitingFor.map(owedRow)) : h('p', { class: 'meta' }, 'Every approved member has had at least one introduction.')),
      h('section', { class: 'block' },
        h('h2', {}, 'Introductions', h('span', { class: 'count' }, state.intros.length)),
        state.intros.length ? h('ul', { class: 'apps' }, state.intros.map(introRow)) : h('p', { class: 'meta' }, 'None recorded yet.')),
    ];
  }

  function sections() {
    // The Introductions section is built but not used for the residency, so
    // there is one section and no switcher. Add it back here to bring it out.
    const tabs = [['applications', 'Applications', state.apps.length]];
    if (tabs.length < 2) return null;
    return h('nav', { class: 'views', 'aria-label': 'Sections' },
      tabs.map(([key, label, count]) =>
        h('button', {
          type: 'button',
          class: 'view',
          'data-focus': `view-${key}`,
          'aria-pressed': String(state.section === key),
          onclick: () => { state.section = key; state.error = null; render(); },
        }, label, h('span', { class: 'count' }, count))));
  }

  // ---------- keys ----------

  const onMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  // The legend sits under the list, so nothing stands between the filters and
  // the first applicant. Its switch turns the single keys off for anyone they
  // would get in the way of.
  function keysLine() {
    const key = (text) => h('kbd', {}, text);
    const save = [key(onMac ? '⌘' : 'Ctrl'), ' ', key('Enter'), ' save notes'];
    return h('p', { class: 'keys' },
      h('span', {}, keysOn
        ? ['Keys: ', key('J'), ' next, ', key('K'), ' previous, ', key('D'), ' decision, ', key('/'), ' search, ', key('Esc'), ' close, ', save, '.']
        : ['The single keys J, K, D and / are off. Still on: ', key('Esc'), ' close, ', save, '.']),
      h('button', {
        type: 'button',
        class: 'link roomy',
        'data-focus': 'keys-toggle',
        onclick: () => {
          setKeys(!keysOn);
          render();
          say(keysOn ? 'Keys are on: J, K, D and slash.' : 'The single keys are off. Escape and saving notes still work.');
        },
      }, keysOn ? 'Turn keys off' : 'Turn keys on'));
  }

  // What had focus when "/" was pressed, so Esc in an empty search box can go back to it.
  let searchFrom = null;

  document.addEventListener('keydown', (e) => {
    if (state.view !== 'list' || state.section !== 'applications') return;
    if (typeof e.key !== 'string' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || e.isComposing) return;
    const el = e.target instanceof Element ? e.target : null;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    // Never while typing: a key in a text box is a letter, not a command. Esc
    // is the one exception, and there it only ever leaves the box. Closing the
    // application takes a second press.
    const field = el && el.closest('input, textarea, select, [contenteditable="true"]');
    if (field) {
      if (key !== 'Escape') return;
      e.preventDefault();
      if (field.getAttribute('data-focus') === 'search') {
        if (state.query) {
          clearSearch();
          render();
          clearTimeout(listTimer);
          say(`Search cleared. ${listLine()}`);
          return;
        }
        const list = visible();
        const back = [searchFrom, list.length ? `row-${list[0].id}` : null, `filter-${state.filter}`].filter(Boolean);
        searchFrom = null;
        const to = back.map((name) => root.querySelector(`[data-focus="${CSS.escape(name)}"]`)).find(Boolean);
        if (to) to.focus({ preventScroll: true });
        else field.blur();
        return;
      }
      const panel = field.closest('.panel[data-focus]');
      if (panel) panel.focus({ preventScroll: true });
      else field.blur();
      return;
    }

    if (key === '/') {
      if (!keysOn) return;
      const search = root.querySelector('[data-focus="search"]');
      if (!search) return;
      e.preventDefault();
      searchFrom = el ? el.getAttribute('data-focus') : null;
      search.focus();
      search.select();
      return;
    }

    const here = el && el.closest('li.app');
    const hereId = here ? here.getAttribute('data-app') : null;

    if (key === 'Escape') {
      const id = hereId && state.open.has(hereId) ? hereId : state.open.size === 1 ? [...state.open][0] : null;
      if (!id) return;
      e.preventDefault();
      shut(id);
      target = { keys: [`row-${id}`], scroll: true };
      render();
      say('Closed.');
      return;
    }

    // D goes to the decision buttons of the application in hand, opening it
    // first if need be. It moves focus and nothing else: no key ever decides.
    if (key === 'd') {
      if (!keysOn) return;
      const open = visible().find((a) => state.open.has(a.id));
      const id = hereId || (open ? open.id : null);
      if (!id) {
        cue('No application is open. J goes to the first one, then D to its decision.');
        return;
      }
      e.preventDefault();
      if (!state.open.has(id)) {
        state.open.add(id);
        render();
      }
      reveal(id);
      const detail = document.getElementById(`detail-${id}`);
      const first = detail && (detail.querySelector('.decision .actions [data-focus]') || detail.querySelector('.decision'));
      if (first) {
        first.focus({ preventScroll: true });
        first.scrollIntoView({ block: 'nearest' });
      }
      return;
    }

    const onRow = Boolean(el && el.classList.contains('row'));
    // With the single keys off, the arrow keys still move along the rows.
    const down = (keysOn && key === 'j') || (onRow && key === 'ArrowDown');
    const up = (keysOn && key === 'k') || (onRow && key === 'ArrowUp');
    if (!down && !up) return;
    const ids = visible().map((a) => a.id);
    if (!ids.length) return;
    e.preventDefault();
    const at = hereId ? ids.indexOf(hereId) : -1;
    const next = at === -1 ? (down ? 0 : ids.length - 1) : at + (down ? 1 : -1);
    if (next < 0 || next >= ids.length) {
      cue(down ? 'That is the last one.' : 'That is the first one.');
      return;
    }
    // While reading one, J and K turn the page: this one closes and the next opens.
    const reading = (key === 'j' || key === 'k') && hereId && state.open.has(hereId);
    if (reading) {
      shut(hereId);
      state.open.add(ids[next]);
    }
    target = { keys: [`row-${ids[next]}`], scroll: true };
    render();
    if (reading) reveal(ids[next]);
  });

  // ---------- keeping the list fresh ----------
  //
  // Two people work this list, so it is fetched again when the window comes
  // back into view and once a minute while it is in view. A redraw never
  // happens under a reviewer's hands: not while they type, not mid-click.

  let pendingRender = false;
  let pressing = false;
  const typing = () => {
    const el = document.activeElement;
    return Boolean(el && /^(TEXTAREA|INPUT|SELECT)$/.test(el.tagName));
  };

  // Redraw, keeping the application at the top of the window where it was.
  function renderInPlace() {
    const first = [...root.querySelectorAll('li.app')].find((li) => li.getBoundingClientRect().bottom > 0);
    const id = first && first.getAttribute('data-app');
    const top = first ? first.getBoundingClientRect().top : 0;
    render();
    const again = id && root.querySelector(`li.app[data-app="${CSS.escape(id)}"]`);
    if (!again) return;
    const shift = again.getBoundingClientRect().top - top;
    if (Math.abs(shift) > 1) window.scrollBy({ top: shift, behavior: 'instant' });
  }

  function flush() {
    if (!pendingRender || state.view !== 'list' || state.busy || pressing || typing()) return;
    renderInPlace();
    say('The list has new changes.');
  }

  async function refresh({ manual = false } = {}) {
    if (state.view !== 'list' || state.busy || state.refreshing) return;
    state.refreshing = true;
    paintFresh();
    const startedAt = epoch;
    const before = JSON.stringify(state.apps);
    const stood = new Map(state.apps.map((a) => [a.id, a.status]));
    let changed = false;
    try {
      const [data, intro] = await Promise.all([api('GET', '/api/applications'), api('GET', '/api/introductions')]);
      // An action ran while this was on its way: what came back may be older than the page.
      if (startedAt === epoch && state.view === 'list') {
        adopt(data, intro);
        state.fetchedAt = Date.now();
        state.stale = '';
        changed = JSON.stringify(state.apps) !== before;
        // An open application the other reviewer has just moved stays where it
        // is being read, and says where it went.
        for (const a of state.apps) {
          if (state.open.has(a.id) && stood.has(a.id) && stood.get(a.id) !== a.status) state.kept.add(a.id);
        }
      }
    } catch (err) {
      state.refreshing = false;
      if (err.status === 401) return showGate(SIGNED_OUT);
      if (err.status === 403) return showGate(NOT_ALLOWED);
      state.stale = err.offline ? 'Offline.' : 'Refresh failed.';
    }
    state.refreshing = false;
    if (changed) {
      pendingRender = true;
      flush();
    } else if (manual) {
      say(state.stale ? `${state.stale} The list may be out of date.` : 'Nothing new.');
    }
    paintFresh();
  }

  setInterval(() => {
    if (state.view !== 'list') return;
    paintFresh();
    flush();
    if (document.visibilityState === 'visible' && Date.now() - state.fetchedAt > 60000) refresh();
  }, 15000);
  const onReturn = () => {
    if (document.visibilityState === 'visible' && state.view === 'list' && Date.now() - state.fetchedAt > 5000) refresh();
  };
  document.addEventListener('visibilitychange', onReturn);
  window.addEventListener('focus', onReturn);
  document.addEventListener('pointerdown', () => { pressing = true; }, true);
  for (const type of ['pointerup', 'pointercancel']) {
    document.addEventListener(type, () => { pressing = false; setTimeout(flush, 80); }, true);
  }
  document.addEventListener('focusout', () => setTimeout(flush, 400), true);

  // ---------- render ----------

  // A name or a role too long for its closed row is cut short there. Hovering
  // shows it whole, and so does opening the row.
  function markCut() {
    for (const el of root.querySelectorAll('.row-name, .row-meta')) {
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) el.title = el.textContent;
      else el.removeAttribute('title');
    }
  }
  let cutTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(cutTimer);
    cutTimer = setTimeout(() => { if (state.view === 'list') markCut(); }, 150);
  });

  function render() {
    const focused = document.activeElement;
    const key = focused && focused.getAttribute && focused.getAttribute('data-focus');
    const caret = key && typeof focused.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd] : null;
    // An action says where focus goes next. Otherwise it stays where it was.
    const want = target || (key ? { keys: [key], scroll: false, caret } : null);
    target = null;
    pendingRender = false;

    whoBox.hidden = !state.me;
    document.getElementById('skip').hidden = !state.me;
    whoEmail.textContent = state.me || '';

    if (state.view === 'loading') return;
    if (state.view === 'gate') {
      root.replaceChildren(gate());
      return;
    }

    const list = state.section === 'introductions' ? [] : visible();
    const body = state.section === 'introductions'
      ? introductionsView()
      : [h('h2', { class: 'vh' }, 'Applications'), summary(),
        state.cutOff ? h('p', { class: 'message' }, `Only the newest ${state.cutOff.toLocaleString('en-US')} applications are shown. Older ones are on file but not listed here, so the counts above leave them out.`) : null,
        toolbar(), owingLine(), h('div', { id: 'list', tabindex: '-1' }, list.length ? h('ul', { class: 'apps' }, list.map(row)) : emptyState()), keysLine()];
    root.replaceChildren(...[sections(), ...body].filter(Boolean));
    for (const area of root.querySelectorAll('textarea[data-fit]')) fit(area);
    markCut();
    // On a phone the stages are one line that slides. The page is redrawn on
    // every change, so the stage in use is brought back into sight each time.
    const strip = root.querySelector('.filters');
    const on = strip && strip.querySelector('[aria-pressed="true"]');
    if (on && strip.scrollWidth > strip.clientWidth) {
      const a = strip.getBoundingClientRect();
      const b = on.getBoundingClientRect();
      if (b.right > a.right || b.left < a.left) strip.scrollLeft += b.left - a.left - (a.width - b.width) / 2;
    }

    if (!want) return;
    const find = (name) => root.querySelector(`[data-focus="${CSS.escape(name)}"]`);
    let again = null;
    for (const name of want.keys) {
      again = find(name);
      if (again) break;
    }
    if (!again) {
      // What had focus is gone (a decision changes which buttons exist). Stay on that application.
      const app = state.apps.find((a) => want.keys.some((name) => name.endsWith(`-${a.id}`)));
      again = app ? find(`panel-decision-${app.id}`) || find(`row-${app.id}`) : null;
    }
    if (!again) return;
    again.focus({ preventScroll: !want.scroll });
    if (want.scroll) again.scrollIntoView({ block: 'nearest' });
    if (want.caret && again.setSelectionRange) {
      try { again.setSelectionRange(want.caret[0], want.caret[1]); } catch (_) { /* not a text field */ }
    }
  }

  // Notes are saved with a button. Leaving with unsaved notes asks first.
  window.addEventListener('beforeunload', (e) => {
    if (!state.apps.some(notesDirty)) return;
    e.preventDefault();
    e.returnValue = '';
  });

  document.getElementById('sign-out').addEventListener('click', async () => {
    try { await api('DELETE', '/api/session'); } catch (_) { /* signed out either way */ }
    if (window.google && window.google.accounts) window.google.accounts.id.disableAutoSelect();
    showGate('');
  });

  start();
})();
