# Authenticator step 6b: slots, `connection` message, fingerprint (design draft)

*Draft of 2026-12-27. Part 1 (slots) is built and passed the Pi test with a real box on 2026-12-28. The alert on a used code (4) passed it too, the same day. The `connection` message (2) passed it as well. The fingerprint (3) passed on the Pi and a real box. Step 6b is complete. Part of `docs/authenticator-split-plan.md`, step 6.
Spec references mean https://github.com/OpenPiste/protocols, `docs/deployment.md`.*

## Goal

- Pairing a device needs no change to the broker, so no elevated permission and no restart.
- A second authenticator is noticed.
- The operator can check that a device got the right CA.
- The operator is told when somebody else knew a ticket code.

## 1. Slots (§11)

Today every new device needs its own access rule, so the operator runs
`sudo openpiste-authenticator acl` after pairing. Forgetting it gives a device that is
connected but silent.

**Decision (Piet, 2026-12-27): prepared slots.** An earlier version of this draft proposed that
the authenticator changes the access rules itself at every pairing. Rejected:

- It would need a permanent elevated permission to write the broker's access rules and
  passwords. A fault there, at the moment somebody pairs a box, hits every piste.
- It relies on a reload without disconnecting. Mosquitto on Windows has to restart.

With slots, pairing touches only the authenticator's own database, on every platform.

### How it works

- At installation the access rules are written once, for `apparatus-01` … `apparatus-60`,
  `remote-01` … `remote-60`, `scoresheet-01` … `scoresheet-60` and `var-01` … `var-20`. The
  numbers can be raised with `sudo openpiste-authenticator add-slots apparatus 20`. A slot number is **not** a piste number.
- A grant takes a free slot of that role and signs the certificate with that name.
- A device that renews keeps its slot. The slot is reserved in the same transaction that uses
  up the ticket, so two devices can't get the same one.
- The authenticator only hands out slots that it has itself written into the access rules. No
  slot left: the ticket is not used up, and the pairing page says so. It warns when fewer
  than five are left.
- The page shows device, label, slot and time of the grant; broker logs show the slot.
- Usernames and passwords (Tier B) already work this way: a pool made in advance.

### Revoking

| | Linux, macOS | Windows |
|---|---|---|
| The certificate goes on the CRL | at once, by itself | at once, by itself |
| The broker reads it | reload, with the permission that exists since 6a | at the next restart; the page says it waits (§11) |

- A revoked device that is **still connected** stays connected with its rights until it
  disconnects. Switching it off is enough. For an emergency there is
  `sudo openpiste-authenticator crl`, which also takes away its rights.
- A revoked slot rests for a day, because the revoked device may still be connected under that
  name. The first `acl`, `crl` or `update` after that restores its rule and makes it free
  again. With 60 slots that is rarely needed.
- Revoking a Tier B password, or adding to that pool, still needs `acl`: Mosquitto keeps
  those in its password file. The page says so.

### Permissions

**Nothing is added.** The authenticator can install the CRL and reload, as since 6a. Access rules
and passwords are only written by an administrator, with `sudo`, at installation, when
adding slots, or for an emergency.

### Devices that are already paired

They keep their name and their rule, and get a slot when they are next paired. After the
update, `acl` has to run once to write the slots. `sudo openpiste-authenticator update` does
that itself, but not the first time: that run is still the old command. Until the slots are
there, a new device is refused with its ticket kept, and the pairing page says what to run.

## 2. The `connection` message (§11)

- Published by the service on every connection, QoS 1, retained, with `ca_fingerprint`,
  `software`, `sw_version` and `provisioning_tiers: ["A","B"]`. Last Will `{"online": false}`;
  the same message at a normal stop.
- The ACL already allows it, and no subscriber of Atlas, the e-scoresheet or mqtt-web receives
  it by accident: they subscribe per role.
- **Embedded mode doesn't publish it.** Atlas's MQTT connection can have only one Last Will,
  and that belongs to the CMS. A message that stays "online" after a crash is worse than none.

**A second authenticator.** At start, before announcing itself, the service reads the
retained message:

| Found | Meaning | Action |
|---|---|---|
| nothing, or `online: false` | normal | start |
| `online: true`, identical to the last one this installation sent | leftover of a power cut, or a fresh copy of one that is running | publish `online: false` and wait 3 s; a running one corrects it at once: then wait, otherwise start |
| `online: true`, anything else | another one is running, for example a restored failover copy | don't answer requests or push the CRL; warn on the pairing page |

- An active authenticator that sees `online: false` publishes its `online: true` again. That
  answers the question above, and repairs the Last Will of a second one that stops.
- It reads the message on a connection **without** a Last Will, and connects again with one when
  it becomes active. Otherwise a waiting one that is switched off reports the active one offline.
- It takes over by itself once the other one has been `online: false` for a minute, so not during
  an update. A button "Use this
  authenticator" is there for a leftover message of a computer that is gone.
- When another one announces itself while this one is running, this one goes on and warns.
- Limit: this only sees authenticators on the same broker. A restored failover copy normally
  uses the broker on its own machine, so it is **not** seen. Two brokers on one network is what
  the check on the broker's address in Atlas is for.

## 3. The CA fingerprint (§8)

- SHA-256 of the CA certificate, lowercase hexadecimal. The first 16 digits, in groups of
  four, on Atlas's pairing page and on the box's `/provision` page; the full one on request.
- The box needs a small firmware change: it computes the fingerprint of the CA it stored.
- Comparing is optional. It is useful at a venue where several CMSs run.

## 4. A used code comes in again (§8)

- The spec: this means someone else knew the code, so alert the operator.
- The ticket stores the certificate that was issued for it. If the code comes in again within
  an hour **with another key**, the pairing page shows: "The code for 'Strip 7' was used a
  second time, by device esp32-…. If you don't recognise the first one, revoke it", with the
  revoke button next to it.
- The same key means the same request delivered twice, which MQTT may do. No alert, it no
  longer counts as a wrong code, and it gets no second answer: a refusal could overtake the
  certificate, which takes a moment to sign.
- The alert stays until the operator revokes the certificate or says the right device was paired.

## 5. The pairing page

- "Run `acl` on the broker machine" disappears for new devices. New: the slot, and how many are free.
- "First reset the device" becomes: "Some devices first need a reset when their certificate
  was revoked; the ESP32 scoring device doesn't, from firmware of 27 December 2026."
- New: the fingerprint, the warning about a second authenticator, the alert about a used code.

## 6. Data

Migration 003 in the authenticator's database: on tickets, the certificate issued and the
time and device of a second use (this became migration 004); a table of slots (role, number, device, state: free, used
or resting); in `authenticator_meta`, the last `connection` message. **Nothing changes for devices that are already paired.**

## 7. Order and tests

1. Slots and automatic CRL push on revoking (1 and the texts of 5). Pi: run the update, check
   that the paired box still works, pair another one without `acl`, revoke it, pair it again;
   the first box stays connected throughout. PC: two requests at once, no slot left.
2. Alert on a used code (4).
3. `connection` message (2). Pi: stop, crash, power cut, a second authenticator.
4. Fingerprint (3), with the firmware change.

Each part works on its own and can be merged on its own.

**Not in 6b:** the Windows installation itself (step 7), its own web page (step 4), closing anonymous publishing (§6).
