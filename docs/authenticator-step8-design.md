# Authenticator step 8: its own repository

*Written and approved by Piet 2026-12-28. 8a is built and tested on the Pi. 8b: the repository exists since 2026-12-30, version 1.0.0 since 2027-01-01, after the tests on the Pi, including a new installation on an empty drive. Part of `docs/authenticator-split-plan.md`. Step 8 comes before step 7 (Windows).*

## 1. Goal

The authenticator gets its own public repository under MIT, so that:

- makers of other competition software can use it without Atlas;
- Atlas uses a fixed, released version of it;
- **nothing changes for a machine that is already in use**: same CA, same paired devices, same
  page and password, same commands.

## 2. What ties the two together today

The code itself is already separate: nothing in `authenticator/` loads Atlas code. The rest is not:

| Tie | Where |
|---|---|
| The scripts it needs are in Atlas's `scripts/` | installation, control command, broker files, CRL, certificates |
| The control command knows Atlas's folder, user and PM2 | `authenticator-ctl.sh`: writes certificates to `data/tls`, restarts Atlas after a restore |
| Without settings, it uses Atlas's `data/` folder | `config.js`; that would be wrong from any other place |
| The one-time import from `atlas.db` | `db.js` |
| Its code is copied out of Atlas's folder | `install_code` in `authenticator-ctl.sh` |
| Its tests are not in any repository | they are in a temporary folder on Piet's PC |

## 3. What goes where

**To the new repository**

- everything in `authenticator/`, except the proof of concept (`poc/`);
- `authenticator-ctl.sh`, `push-broker-files.sh`, `push-tier-a-crl.sh`, `generate-tls-cert.sh`,
  `install-broker-cert.sh` and `provision-broker.sh` (the broker and the time server run on the
  same machine as the authenticator, also without Atlas);
- the general part of `install-authenticator-service.sh`: user, folders, CA, service, checks;
- new: a README, a page for makers of other software, and automatic tests.

Git shows Piet as the only author of all these files, so he can put them under MIT.

**Stays in Atlas**

- `lib/authenticatorLink.js`, `routes/authenticator.js`, the warnings on the admin page;
- a short `install-authenticator-service.sh`: moves Atlas's old data, calls the authenticator's own
  installer, sets `.env`, restarts PM2, and `--revert`;
- the scripts that are only for the embedded authenticator, `set-hostname.sh`, `install-node.sh`,
  the first boot;
- the design documents of steps 1 to 8, as history.

## 4. How Atlas gets it

As a package in Atlas's `package.json`: the file of one release on GitHub, for example
`openpiste-authenticator-1.0.0.tgz`. `package-lock.json` holds its checksum, so `npm ci` refuses a
file that was changed afterwards. That gives:

- **One version for everything.** The embedded authenticator, the service and a fresh image all use
  the version that Atlas was tested with. `update.sh` stays the only command for an update.
- **No extra downloads or tools.** It arrives with Atlas's other packages. No account at npm is
  needed.
- The service still runs its own copy in `/opt/openpiste-authenticator`, owned by root.

Tried on 2026-12-28 with Node 20 and 24, with a local file: `npm ci` installs it with the checksum,
its own packages stay at exactly the versions it was tested with (`npm-shrinkwrap.json`), and a copy
outside Atlas installs and runs too.

Not chosen: a git submodule (easily forgotten: a plain `git pull` doesn't update it), and a separate
download by the service (two versions to keep in step).

As today, the service's code comes from a folder that Atlas's user can write to. So this protects
the CA key against a fault in Atlas, not against someone who has taken over Atlas's account and
waits for the next `sudo` update.

## 5. What changes in the authenticator

- **Settings instead of Atlas's folder.** `/etc/default/openpiste-authenticator` says who the
  competition software is: its user, the folder for its certificates, and the command that restarts
  it. Atlas's installer fills this in. Without it, the authenticator runs on its own.
- **No default data folder.** Whoever starts it says where the data is. When embedded, Atlas does.
- **The import from `atlas.db` stays** for now, with the path given by Atlas. It can go once no
  installation from before 2026-12-23 is left.
- **An older version refuses a newer database,** with a clear message. Now it would just start.
- **Same places:** service name, user, `/var/lib` folder, socket, port, sudo rule and command stay.
- **CA name:** new installations get "OpenPiste Local CA" instead of "Atlas Local CA". Existing ones
  keep theirs, because a new name would mean a new CA. `install-cert.html` names both.

**The step for existing machines** is `sudo bash update.sh`, as always. The program's place inside
`/opt/openpiste-authenticator` changes, so that update also rewrites the service file. Running only
the old `sudo openpiste-authenticator update` stops with an error and leaves the running service
as it is.

## 6. For other competition software

What the README has to explain, and what we then have to keep stable:

1. Install Mosquitto and Node, unpack a release, run its installer.
2. The software gets its certificate (`software-client.crt` and `.key`) and `ca.crt` in the folder
   it chose.
3. It connects to the broker with that certificate. It does nothing for pairing.
4. Optional: `crlStatus` and `presence` over the local socket, to show a warning, and a link to the
   pairing page.

First only Linux with systemd and Mosquitto 2.0 or later, and the README says so.

## 7. Tests

The new repository gets the tests from this year's work, cleaned up, with a real Mosquitto: pairing,
wrong and used codes, revoking, two authenticators, the page and its login, backup and restore, and
the installer on a pretend machine. GitHub runs them for every change, on Node 22 and 24. A release
is only made when they pass.

Real devices and a real Pi remain a test by hand before each release that Atlas takes over.

## 8. History and first version

- **Start without the old commits.** The first commit names the Atlas commit it came from. The old
  commits stay visible in Atlas. They mix MIT and GPL files, and cutting them apart has little use.
- **First release: 1.0.0.** From then on, a change that other software has to adapt to gets a new
  first number.
- **Security reports:** GitHub's private reporting is switched on, because this program holds keys.

## 9. Order and tests

1. **8a: prepare it inside Atlas.** The scripts move into `authenticator/`, the settings replace
   Atlas's folder, the tests come into the repository. Nothing is public yet that isn't already.
   *Pi: update, pair, restart, back up.*
2. **8b: the new repository.** Create it, release 1.0.0, Atlas uses the package and its own
   `authenticator/` folder goes. *Pi: update the existing installation; a fresh card.*
3. **8c: without Atlas.** Install it on a clean machine by following only the README, and connect a
   box and a small test program instead of Atlas. Correct the README where it falls short.

The tests with a fresh card and a restored backup (step 5) should pass before 8a goes on the Pi:
otherwise a fault there could come from either change.

## 10. Decided (2026-12-28)

1. **Name and place:** `OpenPiste/authenticator`, public.
2. **The embedded version stays** for now: it is the only way on Windows, on macOS and for
   development. Decide again at step 7.
3. **The setup of the broker and time server moves too**, as a separate, optional script for people
   who already have a broker.
4. **It starts without the old commits.**
