# Pi image quickstart

How to get a Raspberry Pi 4/5 running the full Atlas stack — app, MQTT broker, local NTP
server, and the complete Tier A mTLS authentication chain — from a USB drive or SD card,
with two manual steps (flashing, and a quick file drop for the user account — see step 2's
note on why) and one script (everything else).

On first boot it runs, in this order: `install.sh` (Atlas), `provision-broker.sh` (Mosquitto
and the time server) and `install-authenticator-service.sh` (the CA, all certificates and the
pairing page).
See `docs/cross-platform-deployment-discussion.md` for the wider design context this grew
out of — this doc is the concrete, scoped-down "just get it running" version of that
broader (partly aspirational) discussion.

**Not automated here, deliberately**: WiFi zero-config (ethernet-first for this pass — see
step 2's note on WiFi), and the first-boot forced-OS-password/locked-SSH hardening ideas
from that discussion doc. This is the "get it running to find the limits" version, not the
polished organiser-onboarding one.

## 1. Flash the OS with rpi-imager

Open `rpi-imager` (already installed on this machine). Pick:
- **OS**: Raspberry Pi OS Lite (64-bit) — no desktop needed, this is a headless server.
- **Storage**: your actual target USB drive or SD card — double-check you've selected the
  right device in the picker before writing.
- **OS Customisation** (gear icon / Ctrl+Shift+X): **skip it, or fill it in if you like —
  either way, don't rely on it.** On the current default OS release (Trixie),
  rpi-imager 1.8.5's customization step (hostname/SSH/user/WiFi) silently fails to apply —
  a known, tracked, closed-as-not-planned upstream bug
  ([raspberrypi/rpi-imager#1444](https://github.com/raspberrypi/rpi-imager/issues/1444)).
  The dialog looks like it saves, and nothing downstream happens. Step 2 below sets the
  user/SSH the reliable way instead, so there's no need to fight the dialog.

Write it. Don't eject yet.

## 2. Set the user account and enable SSH by hand

Once the write finishes, your desktop should auto-mount (or re-mount) the device's two
partitions — a small FAT32 "bootfs" and a larger ext4 root filesystem. This bypasses
rpi-imager's broken customization pipeline entirely, using Raspberry Pi OS's own older,
independent mechanism (its boot scripts read these two files directly, unrelated to the
`firstrun.sh` path the customization dialog would have used):

```bash
# with the boot (FAT32) partition mounted, e.g. /media/you/bootfs
touch /media/you/bootfs/ssh
echo "yourpassword" | openssl passwd -6 -stdin   # copy the $6$... hash it prints
echo '<username>:<hash-from-above>' > /media/you/bootfs/userconf.txt
```

Pick whatever `<username>` you want — you'll pass it again in step 3. This flow assumes
ethernet (deliberately, see "Not automated here" above); if you need WiFi, rpi-imager's own
WiFi field in the customization dialog may or may not be affected by the same bug — worth
testing separately rather than assuming it works.

## 3. Run `prepare-pi-firstboot.sh`

Find the **root** partition's mount point (not the small boot one you just used), then
from this repo:

```bash
./scripts/prepare-pi-firstboot.sh <root-mountpoint> <username>
```

(With a branch name as third argument it installs that branch, to test it before a merge.)

e.g. `./scripts/prepare-pi-firstboot.sh /media/you/rootfs pi` — `<username>` must exactly
match what you used in `userconf.txt` above. The script refuses to run unless the path
really looks like a Raspberry Pi OS root (checks for `etc/rpi-issue`/`boot/firmware`), and
only ever writes two small files into it — it never touches the block device, partition
table, or does anything rpi-imager's own write didn't already do.

You may be prompted for your own (this desktop's) sudo password — expected, since the
mounted filesystem's system directories are root-owned like any real Linux root.

## 4. Eject, boot, wait

Unmount/eject the drive, put it in the Pi, power it on. First boot takes real time — this
is doing a full `apt`/`npm` install on Pi hardware, not a desktop, so budget 10-20+ minutes
depending on network speed and which Pi model.

Watch progress:
```bash
ssh <username>@raspberrypi.local
sudo tail -f /var/log/atlas-firstboot.log
```

Use `raspberrypi.local` for this first connection — step 2's file drop only sets the user
account and SSH, not the hostname. `atlas-firstboot.sh` sets it to `openpiste` itself,
partway through the run (`scripts/set-hostname.sh --yes`, since nothing else in this flow
does — rpi-imager's own dialog would have, if it weren't broken), so the hostname changes
underneath you mid-watch: your `ssh`/`tail -f` session stays connected through the rename,
but a *new* connection after that point needs `openpiste.local` instead. If
`raspberrypi.local` doesn't resolve yet, the Pi may still be early in boot (avahi hasn't
started advertising yet) — try again in a minute, or use its IP address directly if your
router shows it.

## 5. Done

The end of the log shows the addresses and the password of the pairing page; Atlas's admin PIN
is further up. Only root can read this log. To see both again:

```bash
sudo grep -A5 'ADMIN CREDENTIALS\|Pairing page' /var/log/atlas-firstboot.log
```

- **Atlas:** `https://openpiste.local:3443`. First install the certificate on the device where you
  log in: `http://openpiste.local:3001/install-cert.html` explains how. You have to change the PIN
  at the first login. Without a login, `http://openpiste.local:3001` only leads to the
  results and the hall screens.
- **Pairing page:** `https://openpiste.local:3444`. Change its password there.
- **Only paired devices can send scores.** To test without pairing:
  `sudo openpiste-authenticator access open`.

Then restart the Pi once (`sudo reboot`) and check that both pages come back. To take over from
another machine, see `docs/admin-manual.md` §6.1.

## If something goes wrong

Until it has succeeded once, the first-boot script runs again at every boot, and every step can
be repeated. So look at where the log stopped, solve that (often: no internet), and restart the
Pi. Running a single step by hand works too, e.g.
`cd ~/AtlasCompetitionManager && sudo bash scripts/install-authenticator-service.sh`.

### The Pi never shows up / user doesn't exist after boot

If you followed step 1's advice and used rpi-imager's OS Customisation dialog anyway
instead of step 2's file drop, you may hit this: the dialog looks like it saves, but on
the current default OS release (Trixie) it silently writes nothing to the image — no
`firstrun.sh`, no user, no SSH — a known, tracked, closed-as-not-planned upstream bug
([raspberrypi/rpi-imager#1444](https://github.com/raspberrypi/rpi-imager/issues/1444)).
`atlas-firstboot.sh` detects this itself (waits up to 60s for the target user to exist,
then aborts rather than hanging) — check `/var/log/atlas-firstboot.log` for `User <name>
still doesn't exist after 60s` to confirm this is what happened.

**Fix — no need to reflash.** Do step 2's `userconf.txt`/`touch ssh` file drop now (the
already-written drive is otherwise fine; only the customization step failed), eject, and
boot again. `atlas-firstboot.service` is still enabled from the earlier failed attempt and
will correctly re-trigger on this next boot.

### First boot is extremely slow (hours, not minutes)

If you watched `install.sh` grind through installing dozens of unrelated packages
(`node-babel7`, `node-istanbul`, `node-tape`, and similar) while "setting up" `nodejs`/`npm`
— that was a real bug, fixed 2026-09-02. Debian/Raspberry Pi OS's `apt install nodejs npm`
packages pull in a large chunk of Debian's own packaged Node ecosystem (test frameworks,
transpilers, coverage tools) that Atlas never uses, since it installs its own dependencies
via `npm ci` against `package.json`. `install.sh` now installs Node.js directly from
NodeSource instead, which is self-contained and skips all of it. If you're re-testing after
pulling a fresh copy of this repo, you shouldn't see this anymore; if you do, `install.sh`
itself is the thing to check first, not your hardware.

`install.sh`'s package list was also trimmed (2026-09-03): `build-essential`/`python3`
(node-gyp's compile toolchain) are no longer installed upfront — `npm ci` tries a
prebuilt `better-sqlite3` binary first (confirmed one exists for linux-arm64 + Node 24)
and only falls back to installing the compiler toolchain and rebuilding from source if
that fails. `p7zip-full`, `sqlite3` (the CLI), and `lsof` are dropped entirely from the
default install: they are only useful for debugging by hand.

### The Pi's clock is wrong, apt fails signature checks, everything crawls

Symptom: `atlas-firstboot.log`'s very first line shows an obviously wrong date (e.g.
months in the past), and the `apt-get install` right after it fails with `Verifying
signature: Not live until <some future date>` for every Debian repo, falling back to
stale cached package indexes. Confirmed real (2026-09-03): a Pi has no battery-backed
RTC, so a cold first boot can start with the clock stuck wherever the OS image left it
— from the clock's own wrong point of view, today's real repo signatures look like
they're from the future. `apt` still limps forward on the stale fallback rather than
hard-failing, so this shows up as things being unusually slow rather than an outright
error — easy to mistake for "the whole install just takes this long."

Fixed for future flashes (`prepare-pi-firstboot.sh` now orders `atlas-firstboot.service`
after `time-sync.target`, not just `network-online.target`, so NTP gets a chance to
correct the clock before `apt`/`git clone`/any certificate operation runs). If you're
re-testing after pulling a fresh copy of this repo, you shouldn't see the "Not live
until" errors anymore.

### `pm2 restart atlas` fails at the very end with "Process or Namespace atlas not found"

Confirmed real (2026-09-03), not just a stale-session artifact: `sudo -u <user> pm2
start ...` inside `install.sh` runs in a transient login session (sudo/PAM). PM2
daemonizes into the background but stays in that session's cgroup — without
"lingering" enabled for that user, `systemd-logind` kills every process belonging to
them, including the just-detached PM2 daemon, once the session that spawned it ends.
Everything else in the run (broker, TLS, Tier A certs, ACLs, CRL) still completes
successfully; only this final restart fails, and `pm2 list` right after shows an
empty, freshly-spawned daemon with nothing in it.

Fixed: `install.sh` now runs `sudo loginctl enable-linger <user>` before starting PM2
at all, and `atlas-firstboot.sh`'s final restart falls back to a fresh `pm2 start` if
`restart` still can't find the process for any other reason. If you hit this on an
older image, recover by hand over SSH:
```bash
sudo loginctl enable-linger <username>
cd ~/AtlasCompetitionManager && pm2 start server.js --name atlas && pm2 save
```
