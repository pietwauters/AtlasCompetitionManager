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

Still open on #67: the topic layout. The current proposal is a `_system` namespace and a
separate `docs/deployment.md`:

- `openpiste/_system/authenticator/connection`
- `openpiste/_system/authenticator/response/{device_id}`
- `openpiste/_system/provision/request`

Keep topic names in one configuration constant until that is decided.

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
| CA key, CA database, signing | `data/tls/` (`ca.key`, `ca.crt`, `ca-db/`), `services/provisioning.js` (`openssl ca`) |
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
3. **Own process and user.** A separate service, its own MQTT identity, and the
   `data/tls/` ownership and sudo grant moved to the authenticator's user. Atlas stops
   handling provisioning.
4. **Own UI.** The pairing pages move to the authenticator, with a link from Atlas's admin
   page.
5. **Installation.** First boot installs the broker, then the authenticator (which creates
   the CA), then Atlas, which gets its certificate from the authenticator. Failover splits
   into two bundles: the authenticator (including the CA key) and Atlas's database.
6. **Spec conformance** (can partly overlap with 3–5):
   - the global failure cap;
   - a reload instead of a restart on Linux;
   - CRL renewal at every start and on a schedule;
   - the `connection` message with the CA fingerprint;
   - showing the fingerprint in the UI;
   - pre-generated slots.
7. **Move to its own repo** under MIT. Atlas installs it next to itself.

Later, as a separate decision: full §30.3 ACL generation, with the "allow anonymous
devices" option.

## Open questions

- Topic layout: wait for #67 (see Background).
- Name and home of the extracted repo, e.g. `OpenPiste/authenticator`.
- Windows and macOS: the authenticator must cope with a broker it cannot reload; see #67
  for the batching rule. The scripts are Linux-only today.
- Whether the authenticator's operator login should, later, accept an Atlas session
  (single sign-on), or stay fully separate. Separate is simpler and matches #67.
