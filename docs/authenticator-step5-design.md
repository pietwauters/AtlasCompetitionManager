# Authenticator step 5: backup, first boot, second machine (design draft)

*Draft of 2026-12-28, approved by Piet the same day, with the proposals of section 6. 5a is built and
passed the Pi test the same day; 5b is built, not yet tested on a Pi; 5c needs nothing new. Part of
`docs/authenticator-split-plan.md`.*

## 1. Two backups instead of one

Today one file holds everything, including the CA key, and needs `sudo` and two extra programs
(`7z`, `sqlite3`) that a fresh Pi doesn't have and can't download in a venue without internet.

| | Authenticator | Atlas |
|---|---|---|
| Contains | CA key and certificate, its database (devices, passwords, revocations, page password) | the competition database |
| Changes | when a device is paired or revoked | with every bout |
| When to make one | after pairing, before the competition | during the competition, often |
| Protection | always encrypted with a password | see question 1 |
| Make | `sudo openpiste-authenticator backup` | button on the admin page, or a command |
| Restore | `sudo openpiste-authenticator restore <file>` | `sudo bash scripts/restore-atlas.sh <file>` |

- Both are made while everything keeps running, with Node only: no extra programs, and the same
  on Windows later.
- Atlas's backup holds no keys and no login sessions. After a restore Atlas gets a new broker
  certificate and a new HTTPS certificate from the authenticator.
- A restore first saves the machine's own data, and refuses a damaged file, a wrong password, or
  a backup made by a newer version than the one installed.
- `create-failover-bundle.sh` and `restore-failover-bundle.sh` disappear. An old bundle can only
  be restored with the old version.

## 2. An authenticator backup that is not up to date

Whatever happened after the backup is unknown after the restore:

| After the backup | After the restore | Solution |
|---|---|---|
| a device was paired | keeps working, but isn't in the list, and its name can be given to another device | the restore skips ahead in the certificate numbers, so none is used twice; the reminder below |
| a device was revoked | **is accepted again** | the reminder below; revoke it again |

**Reminder:** the page says "2 devices paired or revoked since the last backup", with the command
to run. That is the only real protection, so it stays until there is a new backup.

## 3. Taking over on the second machine

The second machine is prepared beforehand: a fresh image, same version, switched off or in
another network. Taking over:

1. Switch off the first machine.
2. Start the second one, restore both backups.
3. The scoring devices and e-scoresheets find it by its name, `openpiste.local`, and reconnect.

**The name:** if both are on at the same time, the second one calls itself `openpiste-2.local`,
and keeps that name after the first one is gone. The restore therefore checks that nobody else
uses `openpiste.local`, stops if someone does, and then claims the name again.

**Never switch the first one on again** in the same network: two servers with the same CA and
name. To go back, make new backups on the second one and restore those on the first.

## 4. First boot of a fresh image

- New order: broker, authenticator, Atlas's certificates. The authenticator creates the CA in its
  own folder, so the key is never in Atlas's folder. `install-authenticator-service.sh` learns to
  do this when there is no CA yet; on an existing installation nothing changes.
- It makes a password for the pairing page and writes it in the first-boot log, next to Atlas's
  admin PIN. Only root can read that log (today everybody on the machine can).
- `prepare-pi-firstboot.sh` gets an optional branch name, so an image can be tested before a merge.
- Each installation gets its own `SESSION_SECRET`. Now they all have the same one, which is public
  on GitHub.

## 5. Order and tests

1. **5a: the two backups.** On the Pi: make both, pair and revoke something, restore on the same
   Pi, check the box and the e-scoresheet.
2. **5b: first boot.** An empty drive or card in the Pi, with the branch: broker, page, pairing.
3. **5c: the second machine.** Prepare it as in 5b, restore the backups of the first, with the
   box in a running bout. The box and the e-scoresheet have to come back without pairing again,
   and Atlas has to know the scores up to the backup.

Not included: a second machine that follows the first one live. Everything after the last Atlas
backup is lost, apart from what the scoring devices still show themselves.

## 6. Decided (as proposed)

1. **Atlas's backup without a password?** It contains names, dates of birth and hashed PINs, but
   no keys. Proposal: no password, so that making one takes a single click. The file must then be
   treated as personal data, and be deleted afterwards.
2. **Who may download it?** Proposal: only an admin, and only over HTTPS.
3. **Is it enough that someone clicks regularly,** or should Atlas also make a backup by itself
   every 5 minutes on a USB stick, if one is plugged in? Proposal: first the button; the USB
   stick later, if you miss it at a real competition.
