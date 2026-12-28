# Authenticator step 4: its own page and login

*Draft of 2026-12-28, approved by Piet the same day. 4a is built and passed the Pi test on 2026-12-28; 4b is built, not yet tested on the Pi. Part of `docs/authenticator-split-plan.md`.*

## Goal

Pairing and revoking on a page of the authenticator itself, so that it works next to any CMS,
and so that a CMS that has been broken into can't issue codes: today every request from the
Atlas process is accepted.

## 1. One page, two places

The page moves to `authenticator/web/`, with its own small stylesheet (MIT, like the rest).

| Mode | Address | Login |
|---|---|---|
| Service (the Pi) | `https://openpiste.local:3444` | the authenticator's own password |
| Embedded (development, Windows for now) | in Atlas, `/authenticator/` | Atlas's, role director |

"Pair a device" in Atlas leads to the right one. Atlas's `pairing.html` disappears, so there is
one page to maintain, not two.

## 2. Login (service mode)

- **One password**, for everybody who pairs devices. No accounts.
- Set on the broker machine: `sudo openpiste-authenticator password`. The page can change it, if
  you know the old one. Until it is set, the page only says how to set it; the first visitor
  can't choose it. On a fresh image the first boot makes one (step 5).
- At least 10 characters. Stored as a scrypt hash (part of Node, no new package).
- Logged in for 12 hours per browser; changing the password logs everybody out.
- After 10 wrong passwords in 10 minutes, over all visitors together, logging in is blocked for a
  minute at a time. Who is logged in notices nothing.
- The page asks for a name, only to record who issued a code (as Atlas's user name today).

## 3. HTTPS

- HTTPS only: a password doesn't go over the venue's network in clear text.
- The authenticator issues its own server certificate, for `openpiste.local`, the machine's own
  name and `localhost`, valid for a year, and renews it by itself. Atlas's private key isn't
  needed for this.
- A browser that doesn't have the CA yet shows a warning, as with the e-scoresheet. Atlas's
  "install certificate" page solves that for both.

## 4. What Atlas can still do

The local socket keeps only what Atlas needs to warn: the CRL's state, and whether another
authenticator is active. Tickets, revoking, credentials, "Refresh CRL now" and "Use this
authenticator" move to the page.

| Page in Atlas | Becomes |
|---|---|
| `pairing.html` | link to the authenticator |
| `admin.html`, CRL card | keeps the warning, links for the action |
| `install-escoresheet.html` | keeps the QR code for installing; the one with the credential is on the authenticator's page |

The e-scoresheet's address in that QR code becomes a setting of the authenticator
(`AUTHENTICATOR_SCORESHEET_URL`), by default Atlas on the same machine. When it is empty, only
the user name and password are shown.

## 5. Not included

- Entering from Atlas without a second login. It could be added, but then a broken-into Atlas can
  issue codes again, which this step is meant to stop.
- Access from outside the local network, separate accounts, a log of who logged in.

## 6. Order and tests

1. **4a: the page.** Server, login, certificate, `password` command; Atlas unchanged. Pi: set the
   password, log in from a laptop and a phone, pair, revoke, pair an e-scoresheet, restart,
   wrong passwords.
2. **4b: Atlas lets go.** Links instead of pages, the smaller socket, one page in embedded mode.
   Pi: everything again from Atlas's links; embedded on a PC.

After 4a both ways work, so there is always a way back.
