# Comma residency application service

The public page (`index.html`, served by GitHub Pages; see "Where the page lives" below) is a static page and cannot keep anything private. This small service does the two things the page cannot:

1. **Receives applications** from the form on the page and stores them privately as "New".
2. **Serves the review view** at `/review`, where the two partners read applications, move them to a call, decide, and keep private notes.

The folder name starts with an underscore so GitHub Pages leaves it out of the published site.

It began as a copy of the Homology application service (commit `397f479`). The parts of that service the residency does not use are still in the code and are listed under "Left switched off".

## The flow

| Step | Who | What happens | What does not happen |
| --- | --- | --- | --- |
| Apply | Anyone | One record is stored with status `pending` (shown as "New"). If the receipt is switched on, the applicant is emailed a short "got it" note | Nothing is promised. The receipt says nothing about the outcome |
| Call (optional) | A reviewer | Status becomes `call`. The reviewer emails an invite to a 20 minute call from their own inbox, then records that it went out | Nothing is decided |
| Decide | A reviewer | Status becomes `approved` ("Offer made") or `declined` ("Not this time"), with who and when. This can follow a call or skip it | No email is sent |
| Tell them | A reviewer | The reviewer sends the offer or the not-this-quarter email from their own inbox, then records that it went out | The service sends nothing |

Rules the server enforces (see `src/applications.js`, covered by `test/flow.test.js`):

- A new application is always `pending`. Anything else an applicant sends is ignored.
- No application is dropped out of sight. One that trips the spam check is saved and marked for a reviewer.
- A call invite can only be recorded while the application is at the `call` stage.
- An offer email can only be recorded for an `approved` application, and a not-this-quarter email for a `declined` one. If the decision changes later the record stays, because the email did go out.
- Every decision and note edit is stored with the reviewer's email and the time, in the application's history.

## The review view

What a reviewer needs to know about `/review` (`public/review.*`):

- **The filled button is the step to do.** After a decision the next step is an email, so "Write the invite / offer / email in Gmail" is the filled button. "Record as sent" stays plain until that draft has been opened from the page in this browser session, then it becomes the filled one. Undo sits beside a fresh record, and any record can be cleared later under "Sent earlier". The three decision buttons are never filled: none of them is the recommended one.
- **Two reviewers at once.** Each application in `GET /api/applications` carries `version` (the count of reviewer entries in its history). The page sends it back as `seen` with every status, call and email change. If the other reviewer got there first the service answers 409 `changed_elsewhere` and changes nothing. Notes send `seenNotesAt` and get 409 `notes_changed` if someone saved in between. A request without these fields is let through, as before.
- **Fresh data.** The page fetches again when the window or tab comes back, every 60 seconds while it is visible, and on "Refresh". It never redraws while a text box has focus, so unsaved notes are safe. An open application that the other reviewer moves stays in the list, with a line saying where it went, until the tab is changed.
- **One name per email.** The three emails are called Call invite, Offer email and Not this time email everywhere on the page and in the service's refusals. "Note" only ever means the private notes.
- **Who the draft is signed by.** Drafts are signed with `SIGN_OFF` in `src/emails.js`, whoever is signed in. The page tells a reviewer whose address does not start with that name to change the sign-off before sending ("Signed Adarsh. Change that if you send it."), on its own line so the phone bar keeps it. The name reaches the page as `signOff` in the signed-in list response, not in `/api/config`, which anyone can read.
- **Five seats.** The sentence under the heading ends with how many of the five seats have an offer out ("2 of 5 seats offered"). Before a decision, the panel warns when the same seat already has an offer out and names who has it, and when all five seats are already offered. The warning is boxed in the warning colour, at every width, and it never blocks: the choice stays with the reviewer. The line under a new application says a decision sends nothing by itself. Under it the panel says who else is up for the same seat ("Also up for Robotics and physical AI: 2 new, 1 at call"), and pressing the counts lists them, in every stage. On a phone that line stays in the pinned bar, on one line.
- **Three decisions, three fixed places.** Call, Offer and Not this time always sit in that order, each in a column of its own width. The stage a person is at is marked in its place (tinted, no edge, not a button), so pressing the same spot twice never makes a second decision. "Back to new" is a quiet link at the end of the line that says where the person stands, apart from the three ways forward.
- **Finding people.** Search looks in every stage, across names, answers, links and notes, and puts match counts on the tabs. The seats wait behind one line at every width: press "N of 5 seats offered" in the headline sentence (or the "Seats" toggle on a small screen) and each seat shows what it has (new, at call, offered), follows the search, and filters the list. A seat in use as a filter is never hidden, and hiding the seats clears it. A row with private notes carries a "Notes" label. Each count in the "still owed an answer" sentence is a button that shows exactly those people, with a line to go back to everyone. Every change of stage, seat or search is also read out with its count.
- **Answers keep their form numbers.** Seat and stage are questions 2 and 3, so they are repeated in a line each between answers 1 and 4, and the numbers run without a gap.
- **Keys.** The legend sits under the list. J and K move between applications (the arrow keys too, when a row has focus), D moves focus to the decision buttons of the open application (it never decides), `/` goes to search, Esc closes the open application, Cmd or Ctrl + Enter saves notes. Esc inside a text box only leaves the box. None of them fire while typing, and no single key makes a decision. "Turn keys off" above the list switches J, K, D and `/` off in that browser (`localStorage`, key `residency-review-keys`).
- **Layout.** At 52rem and wider the decision sits beside the answers from the first line. Narrower than that it is one column with a bar pinned to the bottom of the window. The bar holds the next thing to do: while an email is owed it is that email's two buttons (write it, record it), with the decision buttons in the page under the answers. Otherwise it is the decision buttons. Under 40rem the rows stack. Whatever is in the bar comes first in the page's order, straight after the row, so one press of Tab from an open row reaches it. On a wide screen that is always the decision. The applicant's name stays with the decision buttons, so it is still in view beside a long answer. After a decision, focus moves to the email step that decision opens. "Skip to the applications" is the first Tab stop on the page.
- **A phone's first screen is for the list.** At 30rem and narrower the top bar is one line (the tool's name, the signed-in address cut short if it must be, and Sign out), and the five stages are one line that slides sideways. The page brings the stage in use back into sight each time it redraws. The first application starts about 320px down a 375 by 812 screen.
- **A cut list says so.** The view is sent the newest 5,000 applications (`LIST_LIMIT` in `src/store.js`). If there are more, a line above the list says older ones are on file but not shown.
- **Its own files are sent compressed.** `review.html`, `review.css` and `review.js` are gzipped once at boot and sent that way to any browser that accepts it. So is the list of applications (`GET /api/applications`), which carries every answer.
- **The profile fact.** It reads "LinkedIn" for a linkedin.com address and "Link" when the applicant gave another page. Either way it is only ever linked as an `https` address.

The list response also carries `seats` and `numbers` for the page to draw from.

## The form and its fields

Every field, its length limit, whether it is required, the message for leaving it empty and the answers a choice accepts are in one table, `SPEC` in `src/validate.js`. Each required question has its own message, naming what is missing ("Please say why New York, and why now."), so a list of things left to do never repeats one sentence. The page repeats those rules so a mistake shows before anything is sent, and `test/page.test.js` fails if the page and the table ever disagree (names, choices, limits, required fields, messages, the decision date).

To change a question: edit `SPEC` (and `QUESTIONS` or `FACTS`, which decide how the review view shows it), make the same change in `index.html`, and run the tests. The review view shows each answer with the number it has on the form. Those numbers are `NUMBERS` in `src/validate.js`, and `test/review.test.js` checks them against `index.html`, so renumbering the form means updating both.

The profile line (`linkedinUrl`) asks for LinkedIn and accepts another page about the person when they have none: their own site, a GitHub profile, a lab page. `normalizeProfileLink` in `src/validate.js` decides. A linkedin.com address must be a profile (`/in/` or `/pub/`), anything else must be a real web address, and what is saved is always an `https` link with no login or port in it. A bare handle typed on the page ("anagarcia") is turned into `linkedin.com/in/anagarcia` in plain sight, on leaving the field or on Send, whichever comes first. The refusal message is `BAD_LINK`, and a test checks the page uses the same words. The field keeps its old name so nothing stored has to change.

The page counts what is left in three places, all from the same list: beside the form on a wide screen, in each part's heading when that list is out of view, and in a line above Send. After a Send that did not go through, a strip stays at the top of the form naming what is still to do. It keeps one height (two lines on a wide screen, one on a phone) so the form does not move under it as answers are filled in. Fixing one of them is read out with how many are left. What is left is counted the way the top of the page counts ("5 details and 9 questions"), with question 9's parts counted once, never as a number of fields.

Only Send is a filled button inside the form. A chosen answer is a tint with a heavier edge, and the smaller buttons beside the form are outlined, so the one thing that sends stands alone.

Dates that appear in more than one place: `DECISION_DATE`, `CALL_WEEK` and `START_DAY` in `src/emails.js`, and the same dates written out in `index.html` (the hero, the line above Send, the thank-you line, the closed message and "The calendar"). The calendar also gives the months of the dinners and happy hours; change those there if the plan moves.

## The emails

The service sends one email by itself, the receipt. The other three are drafts: a link in the review view opens a ready-to-send draft in the reviewer's own Gmail, and a button records that it went out. All four texts are in `src/emails.js`.

- **Receipt.** Sent when an application is saved, if switched on. Plain text, no link, nothing about the outcome.
- **Call invite.** Asks for 20 minutes in the call week. Until `CALL_BOOKING_URL` is set it asks the applicant to suggest times.
- **Offer.** The seat, the start day, the office, two days a week or more, and the first-week customer session.
- **Not this quarter.** Short, with an invitation to the next engineering happy hour. Delete that paragraph in the draft for anyone who should not get it.

About the receipt:

- **It cannot be used to send someone else's text.** The subject, sender and body are fixed. The only thing in it an applicant typed is a first name, and only if it is made of letters.
- **One address gets at most one receipt a day**, however many times it is entered into the form. Every application is still saved.
- **It never blocks an application.** The application is saved first. If the mail service is down the failure is logged and the review view shows "Not emailed".
- **Nothing is sent for an application that trips the spam check.** It is saved, and a reviewer looks first.

It goes out through Resend (see `src/mailer.js`). To switch it on, verify a sending domain in Resend, store a send-only API key as a secret, set `EMAIL_FROM` and `EMAIL_REPLY_TO`, and deploy with `RESEND_API_KEY` added to `--set-secrets`. `RESEND_API_KEY` and `EMAIL_FROM` are set together or not at all. No code change is needed either way.

## The spam check

The form has one field that people never see. A bot that fills in every field fills that one too. A filled hidden field does not prove a bot, though: a browser's autofill can fill it for a real person. So the service never throws such an application away:

- It is checked and saved like any other, with status `pending`.
- It is marked. The review view shows a "Check for spam" label.
- It gets no receipt email, because a bot may have typed someone else's address.

What was typed into the hidden field is not kept. The field is called `leave_blank` and is hidden with `display: none`, so that autofill leaves it alone. `test/spamcheck.test.js` checks that the page and the service agree on it.

## Run it locally

```bash
npm install
npm test
npm run dev
```

The service reads `public/` and `src/` when it starts, so stop and start it again after editing either.

`npm run dev` starts the service on port 4180 with an in-memory store mirrored to `.data/` and a local-only sign-in form. Serve the repository root on port 4181 (for example `python3 -m http.server 4181`) and the form on the page posts to the local service. The local sign-in accepts the placeholder reviewers in the `dev` script. It does not exist in production: the service refuses to start if `ALLOW_DEV_LOGIN` is set there.

## Settings

| Variable | Required in production | Purpose |
| --- | --- | --- |
| `ADMIN_EMAILS` | yes | Comma-separated Google accounts allowed into the review view. Checked on every request, so removing an address takes effect at once. |
| `GOOGLE_CLIENT_ID` | for review | OAuth client ID (type "Web application") used for Google sign-in. Until it is set, applications are still received but nobody can open the review view. |
| `SESSION_SECRET` | yes | At least 32 random characters. Signs the reviewer session cookie. Keep it in Secret Manager. |
| `ALLOWED_ORIGINS` | no | Sites allowed to post applications. Default `https://residency.comma.vc`. |
| `SITE_URL` | no | Where the "Back to the residency page" link points. Default `https://residency.comma.vc/`. |
| `FIRESTORE_DATABASE` | no | Default `comma-residency`. A database of its own, never one that holds other data. |
| `FIRESTORE_COLLECTION` | no | Default `applications`. |
| `RESEND_API_KEY` | for the receipt | Key for the mail service that sends the receipt. Keep it in Secret Manager. |
| `EMAIL_FROM` | for the receipt | Who the receipt is from, for example `Comma Residency <hello@residency.comma.vc>`. The domain must be verified in Resend. |
| `EMAIL_REPLY_TO` | no | Where a reply to the receipt goes. |
| `CALL_BOOKING_URL` | no | Where applicants book the call, as an https link. |

## Where the page lives

The page has two addresses, and `_tools/use-address.sh` moves it between them:

- `github`: https://adbhatt123.github.io/comma-residency/. Used from 2026-12-14 while residency.comma.vc has no DNS record at Bluehost.
- `domain`: https://residency.comma.vc/. Use once Bluehost has a CNAME record `residency` pointing to `adbhatt123.github.io`. The script refuses until that record answers.
- `https`: turns on HTTPS-only for the domain. GitHub issues the certificate some minutes after the domain answers; until then this fails and can be run again.

A switch rewrites the page's canonical, `og:url` and `og:image` tags, adds or removes the `CNAME` file, runs the tests (one checks the tags and the file agree), commits and pushes to main, sets the domain on GitHub Pages, and sets the service's `SITE_URL`. The service's `ALLOWED_ORIGINS` holds both addresses at all times, so the form keeps working through a switch. After `domain`, the page answers on plain http until the certificate exists, and the service does not take applications from http pages, so run `https` as soon as it succeeds. The old github.io address forwards to the domain on its own.

## Deploy (Cloud Run + Firestore)

Planned home: one Cloud Run service, `comma-residency`, in us-east1, with a Firestore database of its own, also named `comma-residency`. The database is separate on purpose. Firestore access cannot be limited to one collection, so a public service must not share a database with anything else.

Project owners can read the project's databases, so use a project whose owners may all read applications.

1. Create the database and a service identity that can use only that database:

   ```bash
   gcloud firestore databases create --project PROJECT_ID --database comma-residency --location us-east1 --type firestore-native
   gcloud iam service-accounts create comma-residency --project PROJECT_ID
   gcloud projects add-iam-policy-binding PROJECT_ID \
     --member serviceAccount:comma-residency@PROJECT_ID.iam.gserviceaccount.com --role roles/datastore.user \
     --condition 'title=residency-database-only,expression=resource.name=="projects/PROJECT_ID/databases/comma-residency"'
   ```

   After the first deploy, confirm the limit holds: a read of any other database in the project with this identity must be refused.

2. Create the session secret:

   ```bash
   openssl rand -hex 32 | gcloud secrets create comma-residency-session-secret --project PROJECT_ID --data-file=-
   gcloud secrets add-iam-policy-binding comma-residency-session-secret --project PROJECT_ID \
     --member serviceAccount:comma-residency@PROJECT_ID.iam.gserviceaccount.com --role roles/secretmanager.secretAccessor
   ```

3. In the Google Cloud console, open Google Auth Platform and create a client of type "Web application". Leave the origins empty for now. If the app is in "Testing", add each reviewer as a test user. A reviewer has to be allowed by Google and be in `ADMIN_EMAILS`.

4. Write `_service/env.yaml` (it is ignored by git):

   ```yaml
   ADMIN_EMAILS: "first.reviewer@example.org,second.reviewer@example.org"
   GOOGLE_CLIENT_ID: "xxxxxxxx.apps.googleusercontent.com"
   ```

5. Deploy:

   ```bash
   gcloud run deploy comma-residency --project PROJECT_ID --region us-east1 \
     --source _service \
     --service-account comma-residency@PROJECT_ID.iam.gserviceaccount.com \
     --env-vars-file _service/env.yaml \
     --set-secrets SESSION_SECRET=comma-residency-session-secret:latest \
     --allow-unauthenticated --max-instances 2
   ```

6. Add the service URL that Cloud Run prints to the OAuth client's "Authorized JavaScript origins".

7. Put `SERVICE_URL/api/apply` in the `action` of the form in `index.html`, then publish the page. Until then the page says applications are not open yet.

8. Check production with a reviewer's own email address, never a made-up one: once the receipt is on, every saved application sends a real email. Submit on the page, sign in at `SERVICE_URL/review`, confirm it shows as New, then mark it "Not this time". Check too that a second Google account that is not in `ADMIN_EMAILS` is refused.

## What the page says about the house and what follows

Two lines in "The basics" come from words Comma has already published (the December 3 office warming listing on Luma), set on 2026-12-13 at Adarsh's request:

- **Where.** "Comma x Rho House is our workspace for founders in the Comma network, in a shared office in Midtown between 7th and 8th Avenues. Rho is our banking and financial operations partner and the title partner of the house." Rho is never called a bank, and `test/page.test.js` checks the word does not appear on its own.
- **After.** "Access to Comma Blueprint", with a line on what Blueprint is (equity-free, in person in New York, evening sessions, ends with a pitch day). The calendar ends with "After April: Access to Comma Blueprint". No date is given for the next cohort, because none is set.

On screens where the note sits below the Apply button (59rem and narrower), a line under the opening sentence says who is writing ("Adarsh Bhatt, partner at Comma Capital"), so "I read every one myself" has a name before it.

## Before the service is up

The form's `action` in `index.html` is the service's address. It was filled in on 2026-12-13, when the service was deployed; emptying it again takes applications offline without touching the service. While it is empty the page does not invite an application it could not take. It says so one way, in two places: "Applications are not open yet. Check back soon, or reply to my note if I invited you." stands where the Apply button would be and where the form would be. The Apply button, the link in the header, the skip link and the "Invited directly?" line are all gone, and the section is headed "Not open yet". That holds with scripts off too (a `<noscript>` style in the head does the same hiding while `action=""`). On `localhost` the page sends to the local service instead, so none of this shows while developing.

## A contact address

`<body>` carries `data-contact`, set to Adarsh's address since 2026-12-13 (his choice). The page shows whatever one address is there in these places: the footer, the message after a send that fails ("If it keeps failing, write to ...", as a link), and the closed page (under the notice at the top, in the closed text, and beside unsent answers). Empty it and there is no address anywhere on the page, which `test/page.test.js` checks. The address is never written into the markup itself, only into that one attribute.

## Closing applications

Applications close on January 2. The page closes itself: `<body>` in `index.html` carries `data-closes`, a time, and once it has passed the form is replaced by a line saying applications are closed. It is set to the end of January 2 on the US west coast, so nobody who reads "by January 2" finds it shut early.

To close by hand at any time, set `data-applications="closed"` on `<body>` and publish. To stay open past the date, change or delete `data-closes`. Both work without JavaScript being involved in the hiding (the clock needs it, the hand switch does not).

A closed page gives every visitor a next step from the top. Under "Applications for this winter closed on January 2." one line says what this visitor can still do: someone with nothing stored is told to reply to the note they got or write to the contact address, someone with unsent answers is told they are still in the browser with a link to them, and someone who applied is told their application is in, with a link to what they sent and "Applied" in the header. The first row of the calendar reads "Applications closed". Further down, the page tells someone who applied when they will hear and shows back any answers that were written in that browser but never sent, with a button to copy them, so they are not lost with the form. Someone who applied from that browser sees "Got it." with the date they sent it and their answers, as they did while applications were open, without the button to send again.

The service has no closing date of its own, so a post sent straight to it is still saved. Anything already saved stays in the review view.

## Answers in progress

The page keeps what someone has typed in their own browser (`localStorage`, key `comma-residency-draft`) for 30 days, says so beside the form with the time of the last save ("Nothing saved yet." before the first key, so the line never changes length), and clears it when the application is sent or when they choose "Start over". Start over is on offer as soon as there is an answer to clear, with "Copy my answers" beside it, so a draft can be finished somewhere else. Where the rail sits above the form (52rem and narrower) that row holds its height before it is on offer, so the first key typed moves nothing. It asks first, and the cleared answers can be brought back for a minute, which the page says. Nothing reaches the service until they press Send. When a send fails, the message says the answers are still there and saved in the browser. A browser that refuses to store anything is told so beside the form, in place of the line about saving. Nothing is stored for someone who only tabs through the fields.

## After someone applies

The page remembers a sent application in the same browser for 45 days (`localStorage`, key `comma-residency-sent`: the answers and the time). Someone who comes back sees "Got it." with the date they sent it, can read their answers, copy them, or put them back in the form to fix something and send again (Send then reads "Send the corrected application"). A quiet link under those removes the copy from their browser. It asks first and can be undone for a minute, because with no receipt that page is the only record the person has. Nothing is kept in a cookie and nothing about this reaches the service.

Sending again saves a second application. The service does not merge them, so read the newer one and mark the older "Not this time" without sending anything.

The thank-you line can say a receipt is on its way. It only does when `<body>` carries `data-receipt="on"`. While it is `off`, the page says instead that there is no confirmation email and that the page itself is the record. Set that in `index.html` in the same change that turns the receipt on in the service (`RESEND_API_KEY` and `EMAIL_FROM`), and back to `off` if the receipt is ever turned off. The page cannot ask the service, because the answer to an application is the same whether or not a receipt went out.

## The link preview image

`og.png` beside `index.html` is the picture a link to the page shows in iMessage, LinkedIn and similar. Its source is `_design/og.html`. To remake it after a change:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --window-size=1200,630 --force-device-scale-factor=1 --virtual-time-budget=8000 --screenshot=og.png _design/og.html
```

Run it from the repository root. A test checks the file is there at 1200 by 630.

## Left switched off

These came with the copied service and are not used here. They are tested and still work, but their wording was written for a membership community, so leave them off unless they are reworked first.

- **Review in Slack** (`src/slack.js`). Off while its five settings (`SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `SLACK_REVIEW_CHANNEL`, `SLACK_REVIEWERS`, `SERVICE_URL`) are unset. The service refuses to start with only some of them.
- **Slack invitation records** (`recordInvitation` in `src/applications.js`). The review view does not offer the step.
- **Introductions** (`src/introductions.js`). The review view hides the tab.

## What this does not do

- It sends one email on its own, the receipt. The call invite, the offer and the not-this-quarter note are drafts a reviewer sends.
- It does not schedule calls or know whether one happened.
- It does not notify reviewers of new applications. Open `/review` to see what is new.
- It does not track invited people who never fill in the form, or the shortlist. That lives in the working Sheet.
- It does not delete applications. Remove a record in the Firestore console if one must go.
