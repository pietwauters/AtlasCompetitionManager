# Authenticator split — plan

*Non-normative plan, written 2026-12-20. Nothing implemented yet. Spec references
(`level2.md` §30 etc.) mean the documents in https://github.com/OpenPiste/protocols.*

## Background

OpenPiste/protocols issue #67 proposes a separate **authenticator** role: the component
that holds the deployment CA, issues ticket codes, signs certificates, manages Tier B
credentials and maintains the broker's credential store, the ACL and the CRL. Today Atlas
does all of this inside the CMS process. Issue #66 / PR #68 add the provisioning
exceptions and ticket-code rules to level2.md §30.

The proposal and its discussion on #67 settle:

- exactly one authenticator per deployment;
- the authenticator typically runs on the broker host;
- the CMS is a client like any other component and gets its own certificate from the
  authenticator;
- an OpenPiste reference implementation, so CMS vendors do not have to build a CA.

The topic layout is settled: a `_system` namespace, specified in `docs/deployment.md`
(spec PR #71, merged 2026-12-21):

- `openpiste/_system/authenticator/connection`
- `openpiste/_system/authenticator/response/{device_id}`
- `openpiste/_system/provision/request`

Provisioning uses the last two since 2026-12-21. The `connection` message is still to do
(step 6).

## Decisions (Piet, 2026-12-20)

1. **Build and test the authenticator inside Atlas first, then move it to its own repo**
   (`OpenPiste/authenticator` or similar), which Atlas then uses as a dependency or
   companion service. Design it from the start so the move is a lift-out, not a rewrite.
2. **Licence: MIT** for the authenticator, unlike the rest of Atlas (GPLv3). Every file it
   is extracted from was written by Piet alone, so relicensing those parts is his
   decision. Keep authenticator code free of imports from Atlas's GPL code, so the
   extracted repo contains only MIT code.
3. **Full §30.3 enforcement comes later, as an explicit option.** Today anonymous clients
   may still publish to `apparatus`, `remote` and `var`. Closing this is not part of the
   split. When it comes, it is a setting (e.g. "allow anonymous devices: for testing, or
   when not every device on the system supports provisioning"), not a silent behaviour
   change.

## What exists today

| Authenticator task | Where in Atlas now |
|---|---|
| CA key, CA database, signing | `data/tls/` (`ca.key`, `ca.crt`, `ca-db/`), `services/provisioning.js` (`openssl ca`). Since step 2a: `authenticator/ca.js` with `@peculiar/x509`, counters and revocations in `atlas.db` |
| Ticket codes (5 min, single-use) | `tier_a_tickets` in `atlas.db`, `services/provisioning.js` |
| Provisioning over MQTT | `lib/opp2Provisioning.js`, wired in `lib/opp2Client.js` (subscription and dispatch) |
| Tier B credential pool | `services/pairing.js`, `mqtt_credentials` in `atlas.db`, `routes/pair.js` |
| Operator UI and API | `routes/pairing.js` (tickets, certificates, revoke, purge), `routes/opp2.js` (CRL status, refresh) and the admin pages |
| ACL generation | `scripts/sync-mosquitto-scoresheet-acl.sh` (whole `acl.conf`, Tier A and Tier B) |
| CRL and listener config | `scripts/sync-mosquitto-tier-a.sh`, `scripts/push-tier-a-crl.sh` (sudo, restarts Mosquitto) |
| Broker and CA setup | `scripts/provision-broker.sh`, `generate-tls-cert.sh`, `install-broker-cert.sh` |
| The CMS's own certificate | `Provisioning.issueCmsCertificate()`, `scripts/issue-cms-certificate.js`, `provision-cms-client-cert.sh` |
| Failover | `scripts/create-failover-bundle.sh` / `restore-failover-bundle.sh` (`atlas.db` and `data/tls/` together) |
| First boot | `scripts/atlas-firstboot.sh` runs the whole chain |

**Stays in Atlas:** `lib/brokerIdentityCheck.js`. It checks, from the client side, that
the broker Atlas is connected to is the expected one, which any client may do.

## Gaps against #67 and PR #68

- **The CMS process can read `ca.key`** (same user, same directory as the web app).
- **No global cap on failed attempts.** PR #68 makes counting them a MUST, with every armed
  code disarmed after a small number (recommended: at most 10).
- **Every grant needs an ACL rebuild:** CN `{role}-{deviceId}` with a `user <CN>` block
  per device. #67 proposes pre-generated slots, so a grant never changes the broker.
- **Pushing the CRL restarts Mosquitto**, which drops every piste. On Linux, `systemctl
  reload mosquitto` (SIGHUP) re-reads the password file, the ACL and the CRL without
  dropping clients (tested by the #66 reporter on Mosquitto 2.0.21). Windows has no
  SIGHUP: batch changes, and never restart during an active bout.
- **Urgent revocation without a reload** (tested on #67, Mosquitto 2.0.21): with
  Mosquitto's dynamic-security plugin, `deleteClient` (or `removeClientRole`) takes a
  certificate client's rights away at once and `deleteClient` also drops its live
  connection; the certificate goes on the CRL, which takes effect at the next planned
  restart. **`disableClient` does not work** for certificate clients: they reconnect
  at once with full rights, because it only blocks password logins. Without the plugin,
  the same effect needs removing the device's ACL block plus a reload (Linux only).
  The plugin stays optional (§2 of the spec: no reliance on one broker's plugins);
  slots stay the baseline.
- **No `connection` message from the authority:** #67 proposes a retained one with a Last
  Will and the CA fingerprint, to detect a second authority.
- **No CA fingerprint shown to the operator:** PR #68 adds a SHOULD (SHA-256, hex), so the
  operator can compare it with the one the device shows.
- **CRL renewal is manual or cron:** #67 makes renewal at every start and on a schedule a
  MUST. Atlas already uses 180 days' validity with a warning 14 days before expiry.

## Target

- **A separate process**, e.g. `authenticator/` in this repo with its own entry point,
  running as its own systemd service and, ideally, its **own system user**. Only that
  user can read the CA key and holds the sudo grant for the Mosquitto files. The Atlas
  process loses both.
- **Its own data:** its own SQLite database (tickets, certificates, Tier B pool, failure
  counter) and its own `tls/` directory.
- **Its own MQTT identity:** its own certificate. It handles the provisioning request and
  response and publishes its `connection` message. Atlas stops subscribing to the request
  topic.
- **Its own small web page:** tickets, certificates, revocation, Tier B pool, CRL status,
  CA fingerprint. It has its own login; the simplest is an admin password set at first
  boot. Atlas's admin page links to it.
- **Atlas becomes a client:** it gets its certificate from the authenticator, at
  installation by script.

## Platforms (revised 2026-12-20)

The authenticator must run next to Mosquitto on **Linux** (the Pi appliance, primary
target), **Windows** (second: where many organisers and CMS packages live) and
**macOS** (last). The Atlas application itself is portable (Node, Express, SQLite,
mqtt.js); its installation scripts and Pi image are Linux-only, and the Pi image stays
the recommended way to run Atlas.

**Brokers (decided 2026-12-21):** the authenticator supports **Mosquitto 2.0 and later
only**, and its README says so. Only the broker platform layer depends on the broker
(listener setup, ACL and password formats, CRL loading, applying changes); CA, signing,
CRL, ticket codes, slots and the provisioning exchange do not. The layer is therefore an
interface per broker *and* operating system, with Mosquitto as the only implementation;
adapters for other brokers only when someone needs one. The spec stays broker-neutral:
`docs/deployment.md` lists the broker capabilities §30 needs, with Mosquitto as the
example.

What is Linux-only in the authenticator today, and what replaces it:

| Today | Problem elsewhere | Replacement |
|---|---|---|
| `openssl` command line (`req`, `x509`, `ca -gencrl`) and OpenSSL's text-file CA database (`data/tls/ca-db/`) | no `openssl` on Windows; LibreSSL on macOS differs | **in-process signing** with a JavaScript X.509 library, e.g. `@peculiar/x509` (MIT, ECDSA, CSR, certificates, CRLs); issued and revoked certificates live in the authenticator's own database. Proof of concept first (see step 2) |
| `/tmp/...` paths, `chmod 600` on the CA key | no `/tmp` and no `chmod` on Windows | `os.tmpdir()`, or no temporary files at all once signing is in-process; key protection per platform (file permissions on Windows) |
| bash scripts, `/etc/mosquitto/...`, `sudo`, Mosquitto restart | no bash or sudo on Windows, different paths; no SIGHUP on Windows | a **broker platform layer**: one interface (where the configuration lives, write ACL / passwords / CRL, apply changes, revoke an identity's rights at runtime where the broker allows it), implemented for Linux first (`systemctl reload` = SIGHUP), then Windows (restart: batch changes, never during a bout, see #67), then macOS (Homebrew paths, `kill -HUP`) |
| systemd / pm2, a separate Linux user | — | per platform: systemd, a Windows service with its own service account, launchd |

Not part of the authenticator, but part of a Windows or macOS installation:

- **mDNS:** advertising `openpiste.local` on Windows needs Apple's Bonjour (see
  `docs/cross-platform-deployment-discussion.md` §2). The ESP32 scoring device tries
  its configured broker address first and uses mDNS only as a background search, so a
  Windows broker host with a **fixed IP address** works without Bonjour.
- **NTP:** the ESP32 scoring device takes its time from the broker host. On Windows the
  Windows time service must be set up to serve NTP, or the device falls back to its own
  clock and its millisecond timestamps (video replay) lose their accuracy. macOS has no
  simple NTP server; this is the main reason it comes last.
- **Code signing:** unsigned installers get a SmartScreen warning on Windows and are
  blocked by Gatekeeper on macOS (notarization). This needs a code-signing certificate
  and an Apple developer account.

**Packaging and Tauri (considered 2026-12-20).** The broker and the authenticator are
operating-system services whose lifetime must not depend on any application the
operator opens or closes (#67, point 5). They are therefore not hosted in a desktop app
(Tauri, Electron). The core stays headless Node services with a web UI. Packaging is
decided in step 7: an installer that registers the services (e.g. NSIS or WiX on
Windows), with either a bundled Node or Node's single-executable packaging; the latter
is awkward with native modules such as `better-sqlite3` (Node's built-in `node:sqlite`
might avoid it; its maturity is not checked). A small tray app (possibly Tauri) that
shows the services' status and the CA fingerprint and opens the web UI is a later,
optional extra.

## Steps

Each step leaves a working system and is tested on the Pi before the next one.

1. **Boundary inside Atlas.** Move the code listed above into `authenticator/`, with no
   imports from the rest of Atlas, and add MIT headers. It still runs in the Atlas
   process, with no change in behaviour.
   **Done 2026-12-20:** `authenticator/` holds `provisioning.js`, `pairing.js` and
   `mqttProvisioning.js`, with `index.js` as the only entry point and `db.js` as the
   one remaining link to Atlas. Tested with a fresh database and a throwaway CA
   (grant, certificate chain and CN, code reuse, malformed request, invalid
   `device_id`, CRL, Tier B pool); not yet tested against a real device.
2. **Own database.** Move the tables out of `atlas.db`, with a migration for existing
   installations, so issued certificates and Tier B credentials keep working and devices
   need no re-pairing.
   Watch out: `tier_a_tickets.created_by` is a foreign key to Atlas's `users` table
   (migration 029). In the authenticator's own database that becomes the
   authenticator's own operator, or a plain text label.
   **Combined with in-process signing** (see Platforms), so the certificate data is
   migrated once: OpenSSL's CA database (`data/tls/ca-db/index.txt`, `serial`,
   `crlnumber`) moves into the authenticator's own tables. Start with a proof of
   concept of the library: a CSR from the ESP32 firmware, a certificate the device and
   Mosquitto accept, and a CRL Mosquitto accepts and that revokes it. Only then remove
   the `openssl` calls.
   **Proof of concept passed 2026-12-20** (`authenticator/poc/`, run with
   `bash authenticator/poc/run.sh`): `@peculiar/x509` signs with the existing
   openssl-made CA and also makes a CA, server certificate, device certificates and
   CRL on its own; OpenSSL and Mosquitto 2.0.18 accept the certificates, and the CRL
   makes Mosquitto refuse the revoked device. Four things to handle (CRL PEM label,
   `reflect-metadata` polyfill, Node ≥ 20.19, CRL number by hand): see the PoC's
   README. Still to test on a real box: an mbedtls CSR from the firmware, and the box
   accepting a library-made CA and server certificate.
   **Real box passed 2026-12-22/23** (`authenticator/poc/box-test.sh`, branch
   `test/box-signing`): an mbedtls CSR signed by the library, and a box accepting a
   library-made CA and server certificate.
   **Split in two** (2026-12-23), each tested on the Pi on its own:
   - **2a. In-process signing** — `authenticator/ca.js`: every `openssl` call is gone
     from the authenticator (CSR check, signing, the CMS's own key pair, the CRL).
     Serial and CRL numbers and the revocations moved from OpenSSL's `ca-db/` files to
     `authenticator_ca_counters` and `authenticator_revocations` (migration 049), still
     in `atlas.db`; the old files are imported once on first use and then left alone.
     Certificates follow the component profile (deployment.md §12: digitalSignature
     only, no longer keyEncipherment). A ticket is now redeemed in one conditional
     update before signing, so two requests with the same code cannot both succeed.
     `scripts/generate-tls-cert.sh` (the CA and the broker's certificate) still uses
     openssl: that belongs to installation (step 5).
     Tested in a worktree (fresh CA, import of an old `ca-db/`, grant, superseding,
     revocation, purge, CMS certificate, pruning, a real Mosquitto with the CRL).
     **Tested on the Pi 2026-12-23** (branch `test/pi-provisioning`): the import of the
     existing `ca-db/` (next serial 1005, 3 revocations), a grant to a real box
     (serial 1005), and revoking it.
   - **2b. Own database** — `data/authenticator/authenticator.db` (its own folder,
     so step 3 only changes the owner of one folder), with its own migrations in
     `authenticator/migrations/`. On first use the authenticator copies its rows from
     `atlas.db` once (Tier B credentials, tickets, certificates, and 2a's counters and
     revocations) and records that it did; `atlas.db` is only read and keeps its old
     tables as a backup. `tier_a_tickets.created_by` is now a text label (the CMS
     user's name), since the users table belongs to Atlas. Nothing under
     `authenticator/` requires Atlas code any more; the one link left is that
     one-time import. The ACL script reads the new database, and the failover bundle
     carries it (an older bundle restores too: the import then runs again from the
     restored `atlas.db`). Tested in a worktree (fresh installation, upgrade from 2a,
     six processes opening a new database at once, the failover bundle with and
     without the new database).
     **Tested on the Pi 2026-12-23** (branch `test/pi-provisioning`): the one-time
     import (10 credentials, 9 tickets, 6 certificates, the counters and 4
     revocations; no second import after a restart), a grant to a real box
     continuing at serial 1006, the ACL script, and revoking it.
3. **Own process and user.** A separate service, its own MQTT identity, and the
   `data/tls/` ownership and sudo grant moved to the authenticator's user. Atlas stops
   handling provisioning. The broker configuration goes through the broker platform
   layer (see Platforms), implemented for Linux in this step.
   **Built 2026-12-25**, see `docs/authenticator-step3-design.md`; tested on
   the Pi with a real box 2026-12-27 (section 8 of that document).
4. **Own UI.** The pairing pages move to the authenticator, with a link from Atlas's admin
   page.
5. **Installation.** First boot installs the broker, then the authenticator (which creates
   the CA), then Atlas, which gets its certificate from the authenticator. Failover splits
   into two bundles: the authenticator (including the CA key) and Atlas's database.
6. **Spec conformance** (can partly overlap with 3–5):
   **Order since 2026-12-27: 6a, 6b, then steps 4 and 5.** 6a is built, and
   tested on the Pi with a real box on 2026-12-27: the failure cap (10 wrong codes cancel all open
   ones), a reload instead of a restart, CRL renewal at every start and weekly, and
   revocations that are never pruned. A reload leaves a revoked device that is still
   connected alone, so the `crl` command pushes the ACL too. That device keeps only
   the right to publish its connection message, or its piste would stay online for good. 6b: slots, the `connection`
   message, the fingerprint, and alerting the operator when a used code comes in again.
   - the global failure cap;
   - a reload instead of a restart on Linux;
   - CRL renewal at every start and on a schedule;
   - the `connection` message with the CA fingerprint;
   - showing the fingerprint in the UI;
   - pre-generated slots.
7. **Windows** (then macOS): the broker platform layer for Windows, installation as a
   Windows service with its own service account, NTP setup on the broker host, the
   installer and code signing (see Platforms). Urgent revocation on Windows: through
   the dynamic-security plugin when it is loaded (`deleteClient`, never
   `disableClient`), otherwise warn the operator that the revocation waits for the
   next restart (see Gaps).
8. **Move to its own repo** under MIT (design: `docs/authenticator-step8-design.md`). Atlas installs it next to itself. Steps 7 and 8
   may swap: moving first lets other CMS vendors use the Linux version sooner.

Later, as a separate decision: full §30.3 ACL generation, with the "allow anonymous
devices" option.

## Open questions

- Topic layout: wait for #67 (see Background).
- Name and home of the extracted repo, e.g. `OpenPiste/authenticator`.
- ~~Which X.509 library~~: `@peculiar/x509` (MIT), unless the test on a real box
  fails; see step 2.
- ~~Node version~~: Node 24 since 2026-12-28 (`scripts/install-node.sh`), supported until
  April 2028. Node 20.19 still works, so a machine can be updated in any order.
- Whether the authenticator's operator login should, later, accept an Atlas session
  (single sign-on), or stay fully separate. Separate is simpler and matches #67.
