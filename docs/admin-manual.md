# Atlas Administrator's Manual

Practical reference for running an Atlas installation: what to run when, and what
parameters matter. This is task-oriented — find the thing you need to do, run the
command shown. For *why* things are built the way they are, see the design docs each
section links to; this doc only covers the *how*.

All commands below assume you're in the repo root (`cd /path/to/AtlasCompetitionManager`)
unless stated otherwise.

Why there are certificates, a CA and so many users is explained, without assuming any knowledge of
security, in [Security explained](https://github.com/OpenPiste/authenticator/blob/main/docs/security-explained.md) and
[The parts and how they fit together](https://github.com/OpenPiste/authenticator/blob/main/docs/security-components.md).

## Quick reference

| Task | Command | Sudo? |
|---|---|---|
| First-time install | `sudo bash install.sh` | yes |
| Start/stop/status | `pm2 {start\|stop\|restart\|status\|logs} atlas` | no |
| Enable/disable auto-start on boot | `sudo bash StartAtBoot.sh` / `sudo bash DontStartAtBoot.sh` | yes |
| Set hostname to `openpiste` (asks first, backs up the original) | `./scripts/set-hostname.sh` | no* |
| Undo the above (or set a fresh hostname if no backup exists) | `./scripts/restore-hostname.sh` | no* |
| Install/configure Mosquitto's base listeners + chrony NTP | `./scripts/provision-broker.sh` | no* |
| Reset a lost admin PIN | `node scripts/reset_admin_pin.js` | no |
| Generate/renew HTTPS certs | `./scripts/generate-tls-cert.sh [--rotate-ca]` | no |
| Push certs to the MQTT broker | `./scripts/install-broker-cert.sh` | yes |
| Give the CMS itself a broker certificate | `./scripts/provision-cms-client-cert.sh` | no |
| Push Tier A certs/CRL to the broker (incl. after a revoke) | `./scripts/sync-mosquitto-tier-a.sh` | yes |
| Add more scoresheet pairing credentials (with the service: `sudo openpiste-authenticator add-credentials 10`, which also tells the broker) | `node scripts/authenticator-cli.js add-credentials 10` | no |
| Push credential pool to the broker (incl. after a revoke) | `./scripts/sync-mosquitto-scoresheet-acl.sh` | yes |
| Scan for / connect to WiFi networks (also triggered from admin.html's WiFi card) | `./scripts/configure-wifi.sh scan <CC>` / `connect <CC> <ssid>` | yes |
| Wipe the database (irreversible) | `node scripts/reset_database.js` | no |
| Make the authenticator its own service (`--revert` to go back) | `sudo bash scripts/install-authenticator-service.sh` | yes |
| With that service: push ACL, renew CRL, update its code | `sudo openpiste-authenticator acl`, `crl`, `update` | yes |
| With that service: who may send scores. `paired-only` for a competition, `open` for testing | `sudo openpiste-authenticator access [paired-only\|open]` | yes |
| Back up the competition (or the button on the admin page) | `node scripts/backup-atlas.js [file]` | no |
| Restore it | `sudo bash scripts/restore-atlas.sh <file>` | yes |
| Back up the CA and the paired devices | `sudo openpiste-authenticator backup [file]` | yes |
| Restore them, here or on another machine | `sudo openpiste-authenticator restore <file>` | yes |

\* `set-hostname.sh`/`restore-hostname.sh`/`provision-broker.sh` are the same shape — the
script itself runs unprivileged, but `sudo` is invoked internally for the specific
commands that actually need it.

---

## 1. First-time install

```bash
git clone <repo> && cd AtlasCompetitionManager
sudo bash install.sh
```

Installs system packages (git, avahi, openssl, curl), Node.js 24 via NodeSource,
runs `npm ci` (build tools only if a prebuilt `better-sqlite3` binary isn't
available for this platform), creates
`data/`, runs DB migrations, creates `.env` with a random `SESSION_SECRET` (and replaces the
old public one on an existing installation, after which everybody logs in again), installs PM2 and configures it to start
Atlas on boot, and creates the initial `admin` account — **the one-time PIN is printed
once, at the end of this run, and never shown again.** Write it down immediately.

Safe to re-run: every step is idempotent (skips the admin account if one already
exists, skips `.env` if present, skips the credential pool if one already exists — see
§5). Re-running is the normal way to pick up a fresh `git pull`'s new dependencies.

**Also asks, interactively, whether to set this machine's hostname to `openpiste`**
(CLAUDE.md's TLS/OPP2 design assumes `openpiste.local` via mDNS) — backs up whatever
the hostname was before changing it, so it can be undone later. Skipped automatically
if `install.sh` isn't running in an interactive terminal (e.g. piped from `curl`); run
`./scripts/set-hostname.sh` by hand afterward in that case, or any time you declined it
during install. `./scripts/restore-hostname.sh` undoes it (or, if the backup's gone,
asks what hostname to set instead).

**Also asks, interactively, whether to install/configure Mosquitto's base listeners
(1883, 9001) and chrony as a local NTP server** on this machine — see §4.1. Same
skip-if-not-interactive handling as the hostname step; run `./scripts/provision-broker.sh`
by hand afterward if you skipped it or install.sh wasn't interactive.

**Also provisions the e-scoresheet credential pool** (10 credentials) and the CMS's own
Tier A broker certificate (see §5.3), and, if Mosquitto is installed on the same host,
pushes both to the broker automatically. If your broker runs on separate hardware, it
prints the manual commands instead — see §5.

**With the broker on the same machine, a new installation also gets the authenticator:** the CA,
the certificates and the pairing page (https://openpiste.local:3444). It asks who may send scores
(choose "only paired devices", unless you are only testing) and for a password for that page.

An installation from before that keeps working as it was. `install.sh` and `update.sh` then say what
to run, once, and not during a competition:

```bash
sudo bash scripts/install-authenticator-service.sh
sudo openpiste-authenticator password
sudo openpiste-authenticator access paired-only   # after pairing the devices
```

With the broker on another machine, the authenticator belongs there:
https://github.com/OpenPiste/authenticator.

A fresh Pi image does everything by itself: `docs/pi-image-quickstart.md`.

## 2. Starting, stopping, and auto-start on boot

Day-to-day process control is plain PM2, run as the app user (not root):

```bash
pm2 status              # is it running?
pm2 logs atlas          # tail logs
pm2 restart atlas       # after pulling new code / editing server.js, routes/*, services/*
pm2 stop atlas
pm2 start atlas
```

`public/`, `escoresheet/`, and other static files are served fresh on every request —
no restart needed for those. **Anything under `server.js`, `routes/`, `services/`,
`lib/` needs a `pm2 restart atlas`** to take effect; Node doesn't hot-reload those.

To control whether Atlas starts automatically on boot:

```bash
sudo bash StartAtBoot.sh      # registers a systemd unit via `pm2 startup`
sudo bash DontStartAtBoot.sh  # removes it, stops the pm2-managed process
```

## 3. Lost admin PIN

```bash
node scripts/reset_admin_pin.js
```

No arguments. If an `admin`-role user exists, resets its PIN and prints the new one
once (forced change on next login). If no admin exists at all, creates one. Safe to
run any time — it only ever touches the `admin` role, never other users.

For non-admin users (director/assistant/referee accounts), PIN resets and account
management go through the Admin → Users UI (`/admin.html`, requires an admin login),
not a script — see `docs/security-and-roles.md` for the role model.

## 4. Broker: Mosquitto, NTP, and TLS certificates

### 4.1 Mosquitto's base listeners + chrony NTP

A genuinely clean machine has neither — nothing in this repo installed Mosquitto
itself before this section existed, and every broker-touching script only ever
`command -v mosquitto`-checked and skipped if absent. Handled by one script:

```bash
./scripts/provision-broker.sh
```

No sudo itself, but shells out to it internally. Asks before doing anything, and each
piece is independently idempotent — safe to re-run, and safe to run even if the other
piece was already handled some other way:

- **Mosquitto**: installs it if missing, then creates the two listeners that never
  depend on TLS material — `1883` (plain MQTT, `docs/level2.md`'s default
  `mqtt://openpiste.local:1883`) and `9001` (plain WebSockets) — if they don't already
  exist (checks the whole of `mosquitto.conf` and `/etc/mosquitto/conf.d/*.conf`, so it
  won't duplicate or fight a hand-customized broker). Backs up `mosquitto.conf` first.
  Deliberately does **not** touch `8883`/`9002` (the TLS listeners) — those need real
  certificates first, so §4.2's `install-broker-cert.sh` creates them.
- **chrony**: installs it if missing, and adds a local-NTP-server fallback
  (`docs/level2.md` §4.3 — the broker host should also serve NTP, so devices reach it
  at the same address). Leaves the distro's default upstream `pool`/`server` lines
  untouched (real internet time is still used when available) and only adds `allow`
  for private-network ranges plus `local stratum 10`, so chrony still serves time to
  local clients with zero working upstream source — exactly the "self-contained
  competition network" case. Backs up `chrony.conf` first.

### 4.2 HTTPS / TLS certificates

Needed for logging in (over the network that is only possible over HTTPS, see
`docs/login-https-design.md`), for the e-scoresheet PWA (service workers only register in a
secure context) and for the MQTT broker's TLS listeners (8883, 9002). Two separate scripts because the
broker may or may not be the same machine as Atlas.

`install.sh` does step 1 when there is no certificate yet, and step 2 when Mosquitto on the same
machine has no encrypted ports yet. An older installation without a certificate keeps working, but
its login page warns that others can read the PIN: run step 1 and restart Atlas. On the machine
itself, `http://localhost:3001` always accepts a login.

**Step 1 — generate the CA + Atlas's own HTTPS certificate** (run on the machine
running Atlas):

```bash
./scripts/generate-tls-cert.sh              # reuse existing CA if present (default)
./scripts/generate-tls-cert.sh --rotate-ca  # start a brand-new CA
```

No sudo — writes only to `data/tls/` (gitignored). **Default is to reuse the existing
CA and just reissue the leaf certificate** — every device that already trusts the CA
root would need to redo that one-time install/trust step again after a rotation, which
is real friction on a competition day. Only pass `--rotate-ca` deliberately (suspected
key compromise, new season, handing the installation to someone else). After running,
`pm2 restart atlas` to pick up the new cert.

**Step 2 — push the same certs to the MQTT broker** (run on whichever machine actually
runs Mosquitto — copy `data/tls/{ca.crt,server.crt,server.key}` there first if it's not
this machine):

```bash
./scripts/install-broker-cert.sh
```

Needs sudo — first ensures the `8883`/`9002` listener stanzas exist in
`mosquitto.conf` (creating them, backing up first, if this is the first time —
`require_certificate` starts `false`; §5.1/§5.3's `sync-mosquitto-tier-a.sh` is what
later flips it to `true`), then installs the certs into `/etc/mosquitto/certs/` and
restarts Mosquitto. **Always re-run this after `--rotate-ca`** — otherwise the broker
keeps presenting a leaf signed by the now-replaced root and every device's TLS
connection to it breaks.

New device onboarding (installing the CA root so a browser stops warning) is a
self-service page, not a script: `http://openpiste.local:<PORT>/install-cert.html`.

## 5. Device pairing: Tier A (certificates) and Tier B (username/password)

All pairing is on **one page, the pairing page**: "Pair a device" on Atlas's admin page opens
it. With the authenticator as its own service (the Pi) it is https://openpiste.local:3444, with
its own password (5.1a). Otherwise Atlas shows the same page itself, to a director.

Two ways a device authenticates to the broker, per `docs/level2.md` §30 — see
`docs/security-provisioning-discussion.md` for the design and
`docs/e-scoresheet-standalone-design.md` for the e-scoresheet specifically; this section
is just the operational loop. **Tier A ("device-locked credentials")** is preferred and
shown first on the pairing page: the device generates its own keypair
locally and the private key never leaves it. **Tier B ("username & password")** is the
fallback for devices that structurally can't do that — browsers/PWAs, i.e. the
e-scoresheet, since a browser can't touch a platform keystore or select a client cert
from JS.

### 5.1 Tier A — pairing a scoring device

**Day-to-day pairing:** no script: the pairing page's "Devices with a certificate"
section. Pick a role (`apparatus`/`scoresheet`/`remote`/`var`), enter a label, and
you'll get a short ticket code. Type that into the device's own `/provision` page (it
has no camera to scan a QR with, unlike the e-scoresheet). The same section lists every
certificate issued so far, with a revoke button.

**Revoking** in the pairing page also tells the broker, which then refuses the device's next
connection. A device that is still connected stays connected until it is switched off. If
the broker could not be told, the page says why, and it is tried again every hour. By hand:

```bash
./scripts/sync-mosquitto-tier-a.sh
```

(With the authenticator as its own service: `sudo openpiste-authenticator crl`.) Needs
sudo. Pushes the ACL and the current CRL to the broker, and — the first time it's run —
flips listener 8883 to require a client certificate. Only that first time restarts the
broker; afterwards it's a reload and every piste stays connected. Safe to re-run any time,
also during a competition.

**Renewing the CRL** happens by itself: at every start and then weekly. The admin page
warns when that hasn't worked and the CRL is about to expire; the pairing page can renew it. Revocations are never
removed from it.

**Too many wrong codes:** after 10 wrong ticket codes while a code is open, all open codes
are cancelled, and the pairing page says so. Issue a new code.

**A code used twice:** if a code comes in again within an hour after it was used, someone
else may have known it. The pairing page then shows both devices. If your own device was the
one refused, revoke the other one and pair yours with a new code. If the right device was
paired, close the message with the button next to it.

**Checking the CA (optional).** The pairing page and the scoring device's `/provision` page
both show "CA:" with 16 digits. The same digits mean that the device was paired by this
system, and not by another one in the same venue.

**A second authenticator** on the same broker: the one that starts last only waits, and
the pairing page says so. It takes over a minute after the other one is switched off. If that
computer is gone but its message stays, use the button "Use this authenticator". A restored
standby server has its own broker, so it is not noticed: never leave both switched on.

**Clearing old revoked entries from the list** (cosmetic only): tick "Show revoked" on the
pairing page, then "Remove revoked from the list". Does not touch broker state or the CRL, since a
revoked certificate must stay untrusted regardless of whether it's still shown.

### 5.1a The authenticator's own page

With the authenticator as its own service, the pairing page is its own:
**https://openpiste.local:3444**. It works without Atlas, and has its own password, the same for
everybody who pairs devices. Atlas can then no longer issue codes, revoke devices or read
passwords, so nobody who breaks into Atlas can either. Set or replace the password on the
broker machine:

```bash
sudo openpiste-authenticator password
```

A browser stays logged in for 12 hours. A new password logs everybody out. After 10 wrong
passwords in 10 minutes, only one try a minute is accepted; who is logged in notices nothing.
A browser warns about the certificate until the CA is installed on that device: see
`/install-cert.html` in Atlas.

### 5.2 Tier B — e-scoresheet pairing

**Day-to-day pairing a device:** no script: the pairing page's "Devices with a user name and
password" section. Enter a name and show the QR code to the new device.

**Topping up the pool** (when the pairing page shows it running low, or none exists yet):

```bash
sudo openpiste-authenticator add-credentials 10   # with the service: also tells the broker
node scripts/authenticator-cli.js add-credentials 10      # without it
```

Without the service, **this alone does not make new credentials usable at the broker**: you
still need the push step below.

**Pushing the pool to the broker** — required after topping up, and required after
revoking a device in the pairing page (revoking there only marks it revoked in the authenticator's
DB; the credential stays valid at the broker until this runs):

```bash
./scripts/sync-mosquitto-scoresheet-acl.sh
```

Needs sudo — rewrites `/etc/mosquitto/passwd` and `/etc/mosquitto/acl.conf` from
Atlas's current DB state (every non-revoked Tier B credential, *and* the
Tier A slots and certificates), then reloads Mosquitto. Safe to re-run any time — it fully
regenerates rather than patches, so it's the same command whether you just topped up,
just revoked, or just want to confirm the broker matches the DB.

**Two things this does *not* do**, worth knowing before you assume a revoke "worked":
- An already-connected device is not force-disconnected by this — the reload only
  affects new connections. If a device must be cut off immediately, bounce Mosquitto
  itself (`sudo systemctl restart mosquitto`) or that device's specific session.
- If a paired device stops seeing live piste updates after you've confirmed it's
  connecting fine, check `docs/implementation-notes/mosquitto-security.md`'s
  documented gotcha: an authenticated device only inherits ACL rules from inside its
  own `user` block, not from unscoped global rules — this script already accounts for
  it, but if you ever hand-edit `/etc/mosquitto/acl.conf`, use `pattern` for anything
  meant to be universal, not a bare `topic` line.

**Slots (devices with a certificate).** Pairing a scoring device needs no command: the
broker already has access rules for a fixed number of names, such as `apparatus-01` to
`apparatus-60`, and pairing takes the next free one. These are not piste numbers. The
script above has to run once after installing or upgrading, to write those rules.

- Room for each kind: 60 scoring devices, 60 remotes, 60 scoresheets, 20 for video review.
  The pairing page warns when five or fewer are left. To add 20:
  `sudo openpiste-authenticator add-slots apparatus 20`, or without the separate service
  `node scripts/authenticator-cli.js add-slots apparatus 20` followed by the script above.
- Revoking a certificate on the pairing page reaches the broker by itself. If it can't, the page
  says why and it is tried again every hour.
- A revoked device that is still connected stays connected until it is switched off. To take
  its rights away at once: `sudo openpiste-authenticator crl`, or without the separate
  service the script above.
- The name of a revoked device is free again after a day, at the next run of the script.

### 5.3 The CMS's own broker certificate

Atlas's own OPP2 client (this server) can authenticate to the broker with a Tier A
certificate too, instead of connecting anonymously — closes a real gap where any
anonymous client on the network could otherwise spoof `software/*` messages the
apparatus is spec-required to trust unconditionally. Unlike every other Tier A device,
it doesn't need a ticket — Atlas already holds the CA's own private key locally, so it
signs its own certificate directly, in one step:

```bash
./scripts/provision-cms-client-cert.sh
```

No sudo — writes `data/tls/software-client.{key,crt}` and records the certificate in
Atlas's own DB, same bookkeeping as any other Tier A certificate. `install.sh` already
runs this automatically on a fresh install (skipped if one's already provisioned) — see
§1. If you're adding it to an *already-running* deployment instead, follow this order
to avoid a window where Atlas authenticates but temporarily loses `software/*` write
access (same "an authenticated connection inherits nothing from the old anonymous
grant" gotcha as §5.2):

1. Run the command above.
2. `./scripts/sync-mosquitto-scoresheet-acl.sh` — pushes the certificate's write grant
   *before* Atlas ever tries to use it.
3. `pm2 restart atlas` — picks up the certificate automatically; the server log shows
   `(mTLS, cert CN software-cms)` on connect (vs. `(anonymous)`) to confirm it worked.
4. `./scripts/sync-mosquitto-tier-a.sh` — only needed if listener 8883 doesn't already
   require a client certificate (i.e. no Tier A device has ever been paired here yet).

## 6. Backup, taking over on another machine, and reset

There are two backups. Both are made while everything keeps running, and need no internet and
no extra programs.

| | Atlas | Authenticator |
|---|---|---|
| Holds | competitions, people, users with their PINs | the CA key, paired devices, their passwords, the pairing page's password |
| When | regularly during a competition | after pairing or revoking devices |
| Make | "Download a backup" on the admin page, or `node scripts/backup-atlas.js` | `sudo openpiste-authenticator backup` |
| Protection | none: it holds personal data, so delete it afterwards | a password you choose; without it the file is useless |

The Atlas backup is only downloaded over HTTPS, by an admin. The pairing page reminds you when
devices were paired or revoked since the last authenticator backup. That matters: **after
restoring an older backup, a device that was revoked later is accepted again,** and a device
that was paired later works but isn't in the list.

A restore keeps what was there before, and says where. It refuses a damaged file, and a backup
from a newer version than the one installed. Delete the kept data when all is well: the
authenticator's also holds a CA key.

### 6.1 Taking over on another machine

Prepare the second machine beforehand (`docs/pi-image-quickstart.md`), with the same version,
and leave it switched off. When the first one fails:

1. **Switch the first one off.** Devices find the server by its name, `openpiste.local`, and two
   machines can't both have it.
2. Start the second one, and in Atlas's folder there:
   ```bash
   sudo openpiste-authenticator restore <authenticator file>
   sudo bash scripts/restore-atlas.sh <atlas file>
   ```
3. Scoring devices and e-scoresheets reconnect by themselves, without pairing again.
4. Log in with a user of the first machine. What was entered after the last Atlas backup has to
   be entered again.

**Never switch the first one on again in this network.** To go back to it later: make both
backups on the second one, switch that off, and restore them on the first.

Without the authenticator as a service, the commands are
`node scripts/authenticator-cli.js backup <file>` and, with Atlas stopped, `node scripts/authenticator-cli.js
restore <file>`, which says what to run next. Files made by the old `create-failover-bundle.sh`
can only be restored with a version from before 2026-12-28.

### 6.2 Full wipe

Only ever needed for a genuinely fresh start — e.g. resetting a demo install before a
real competition:

```bash
node scripts/reset_database.js
```

No arguments — it prompts interactively and requires typing the exact phrase
`DELETE ALL ATLAS DATA` before doing anything. **Irreversible.** Deletes the DB file and
recreates an empty schema via migrations. Does not touch `data/tls/` or any Mosquitto
config.

## 7. OPP2 specification

The OPP2 specification lives only at
[github.com/OpenPiste/protocols](https://github.com/OpenPiste/protocols) (`docs/` there).
Atlas keeps no copy of it. References such as `docs/level2.md §4.3` in this manual mean
that document. A change to the wire protocol is a pull request against
`OpenPiste/protocols`, not an edit in this repo (see CLAUDE.md).

## 8. Environment variables (`.env`, created by `install.sh`)

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `3001` | Plain HTTP port: looking only, no login |
| `HTTPS_PORT` | `3443` | HTTPS port — only listens if `data/tls/server.{key,crt}` exist (§4.2) |
| `SESSION_SECRET` | random | Signs the login cookies. Made by `install.sh`; after changing it, everybody has to log in again |

OPP2 broker settings (URL, enable/disable) are **not** environment variables — they're
stored in the DB and configured via the `/opp2.html` admin UI, since they're meant to
be changed at runtime without a restart.

## 9. User account management

Not script-based — day-to-day account creation, role assignment, and PIN resets for
non-admin users go through `/admin.html` (Admin → Users), which requires an
admin-role login. See `docs/security-and-roles.md` for the role model
(`admin`/`director`/`assistant`/`referee`) and what each can do. §3 above covers the
one case that *is* a script: recovering when the admin account itself is locked out.

## 10. WiFi

`/admin.html`'s WiFi card sets the regulatory country, scans for nearby networks, and
connects — no SSH needed for day-to-day WiFi setup. Ethernet-first by design: keep
ethernet connected while testing a new WiFi profile, since a wrong password just means
retry, never a lockout (see `docs/cross-platform-deployment-discussion.md` §5).

Needs the one-time sudoers grant below before the button does anything beyond
surfacing "a password is required" — see the CLAUDE.md entry for this feature for the
exact line. Same script also works run by hand:

```bash
./scripts/configure-wifi.sh scan BE
./scripts/configure-wifi.sh connect BE "MyHomeWiFi"   # prompts for the password on stdin
```

## What's deliberately *not* here

`scripts/seed_test_population.js`, `seed_sabre_fencers.js`, `seed_unicode_fencers.js`,
`enter_pool_scores.js`, and `screenshots.js` are development/testing utilities (fake
competition data, doc screenshots) — not part of running a real installation. Don't run
them against a database with real competition data in it.
