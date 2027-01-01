# Atlas pages only after logging in

Design, 2026-12-30, agreed and built the same day. It continues `login-https-design.md`, and replaces its rule "looking is allowed over
`http`".

## 1. The problem

Take `http://openpiste.local:3001/pool.html?id=13`. Anybody on the network of the venue can open it, without logging in.
They can't change anything: that needs a login, and logging in needs `https`. But they do see everything, and that goes for
every page of Atlas. Two examples:

- the list of people, **including dates of birth**, also as a file to download;
- the schedule, the entries, and who has checked in, while the organiser is still working on them.

There is a second problem on one page. `scoresheet.html` lets a referee record the reason for a card, and shows it as
recorded. But the page sends it to the broker without a name or password, and the broker refuses it without saying so. So
the reason is lost, and nobody notices.

## 2. The rule

1. **To write anything, you need a secure connection, and Atlas or the broker has to know who you are.**
2. **To see a management page of Atlas, you need the same.**
3. **What is meant for the public stays open**, only for looking, and without dates of birth.

There are three kinds of programs that write something:

| Program | Secure connection | How it is known |
|---|---|---|
| The pages of Atlas | `https` | the user logs in with a PIN |
| The e-scoresheet, installed from the browser | `https` for the app, `wss` to the broker | its own password, from pairing |
| A native app | `mqtts` or `wss` to the broker | its own certificate or password, from pairing |

The last two are already arranged at the broker and in the authenticator. This design is about the first.

## 3. Who sees what

"Operator" is called `director` in Atlas.

**Open to everybody, also over `http`:**

| Page | Why |
|---|---|
| `login.html`, `secure-login.html` | otherwise nobody can log in |
| `install-cert.html` and the certificate itself | a new tablet needs it before it can trust `https` |
| `install-escoresheet.html` | explanation, for a tablet nobody is logged in on |
| `kiosk-fencers.html`, `kiosk-officials.html` | the screens in the hall |
| `results.html`, `team-results.html` | the results |
| `watch-scoresheet.html` | the scoresheet of one piste, only to look at (chapter 6) |
| the manual | contains nothing about the competition |

The e-scoresheet itself (`/escoresheet/`) needs no login to Atlas either, because it is paired with the broker. It will
open only over `https`; at the `http` address you are sent on.

**After logging in:**

| Role | Sees |
|---|---|
| `admin`, `director` | all management pages. Only an `admin` sees `admin.html` |
| `assistant` | people, clubs, and the check-in of fencers and referees |
| `referee` | nothing more than the public, for now |

**The `assistant` may now do the check-in.** Until now that needed a `director`. It is typically work for a volunteer at the
entrance, who shouldn't be able to change results. An assistant can only set "present" or "withdrawn", not the ranking or
the entry itself.

What a role may *change* otherwise stays as it is.

## 4. How it is closed off

**First idea: a list of pages that need a login.** That fails in two ways:

- Whoever adds a page and forgets the list has made a page that is open to everybody, and nobody notices.
- The list can be avoided. I tried it: `/js/../pool.html` and `/%70ool.html` give the same page as `/pool.html`, but
  neither looks like an address on the list.

**So the other way round: everything is closed, except what is explicitly open.** An address that isn't recognised, by
mistake or by a trick, then leads to the login page. In detail:

1. **The open pages** are named one by one. The folders with styles, scripts, pictures and the manual are each opened
   separately, so that a detour such as `/js/../pool.html` can't leave its folder.
2. **After that comes the check on the login.** All other pages are behind it.
3. **The data behind the pages is closed too.** Otherwise somebody could skip `people.html` and ask for `/api/people`
   directly. The same goes for the live updates, and for the FIE file with the results, because that contains dates of
   birth.

**The open pages get their own data**, under `/api/public/`: only what is shown on the screen. The alternative, opening the
existing addresses, is less work, but they give more than the page shows, and anything added to them later would be public
without anybody deciding so.

`/api/public/` can only be read. Nothing under it accepts a change.

## 5. What the user notices

- **Whoever opens a page without being logged in** gets the login page, on `https`, and after that the page they wanted. This also
  works with an old `http` bookmark.
- **The first page** (`openpiste.local:3001`) is the login page, with links to the results and the screens for whoever
  doesn't have a PIN. For this, `results.html` needs a list of competitions if none has been chosen.
- **A login lasts twelve hours.** When it ends while a page is open, the page now has to go to the login. Without
  that change, it would only show empty lists.
- **On the results pages**, the management menu and the button for the FIE file only appear after logging in.
- **On the computer that runs Atlas**, `http://localhost:3001` keeps working without `https`, but there too you have to log in.
- **An installation without a certificate** has no `https`. There, logging in over `http` stays possible with the existing
  warning, but the pages are closed there as well.

## 6. `scoresheet.html` becomes `watch-scoresheet.html`

The page does two things:

| | Login or pairing needed? |
|---|---|
| **Showing** the scoresheet of a piste: names, live score, bouts, pool table | no, that is only reading |
| **Recording** the reason for a card | yes, and that is the part that gets lost |

Scores can't be entered or corrected there, and never could: that is done on `pool.html`, `de.html` and `team-match.html`.

So only the second part has to go:

1. **The page only shows.** The dialog for the reason and all code that sends something are removed. Reasons recorded on the
   e-scoresheet stay visible.
2. **Its name says what it is:** `watch-scoresheet.html`. The old name suggests that something can be filled in, and is easily
   confused with the e-scoresheet. "Follow a piste" would be too vague: a view with the lights, the clock and the cards also
   follows a piste, but serves another purpose.
3. **The old address leads to the new one**, so printed QR codes keep working.
4. **The QR code per piste** leads to this page. A coach or a spectator scans it and can look, without installing
   anything.
5. **The referee guide** describes the e-scoresheet for recording card reasons.

## 7. How it is tested

On a copy with its own database, never on the real one:

- **Every page and every address with data** is requested without a login, over `http` and `https`. The list is made from the
  program itself, so a new address can't be forgotten. Only what chapter 3 calls open may answer.
- The same with the detours from chapter 4.
- The same for each role.
- No answer under `/api/public/` contains a date of birth.
- In a real browser: logging in and arriving at the right page, a login that ends while a page is open, the hall
  screens and results with live updates, and the scoresheet of a piste, old address included.
- An installation without a certificate, and `localhost`.

The checks with a list of addresses are in `scripts/check-access.js`. It takes a few seconds, and is part of
`check-architecture.sh`, which runs before each commit.

On the Pi, Piet checks: a pool without logging in, the login from a tablet, a hall screen, and the QR code of a piste.

## 8. Not included

- **Entering or correcting a card by hand.** This isn't possible anywhere today, not even with this design. It comes right
  after it, on the pages where scores are entered.
- **Entering a score at the piste without a scoring device.** That belongs in the e-scoresheet, see
  `e-scoresheet-legacy-mode-discussion.md`.
- **Reading from the broker.** Live scores there can still be read by everybody on the network, as the OpenPiste
  specification prescribes.
