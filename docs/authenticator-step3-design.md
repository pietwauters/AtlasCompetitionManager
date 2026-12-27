# Authenticator step 3 — own process and user (design draft)

*Approved by Piet and built 2026-12-25; **not yet tested on the Pi**. Part of
`docs/authenticator-split-plan.md`, step 3. Spec references mean
https://github.com/OpenPiste/protocols.*

## Goal

After step 3 the Atlas process can no longer read the CA key, sign certificates or
change the broker's configuration. The authenticator runs as its own service under its
own system user, with its own MQTT identity, and Atlas reaches it only through a narrow
local interface. Devices see no difference: same topics, same messages, same CA.

## 1. Process and service

- New entry point `authenticator/server.js`. It opens the database, loads the CA,
  connects to the broker, answers provisioning requests and serves the local admin
  interface (section 3).
- Run by **systemd**, not pm2: unit `openpiste-authenticator.service`, `User=` the new
  user, `Restart=on-failure`. pm2 runs under the `atlas` user and cannot easily start a
  process as another user.
- systemd is Linux only, so nothing in `authenticator/` depends on it: `server.js` is a
  plain foreground process, and every path comes from environment variables
  (`authenticator/config.js`). Windows (a service, through a wrapper such as WinSW or
  NSSM) and macOS (launchd) then only need their own installer and broker layer.
- Atlas no longer subscribes to `openpiste/_system/provision/request` and no longer
  publishes responses (`lib/opp2Client.js` loses those lines).

## 2. User and files

- System user **`openpiste-auth`** (no login shell, no home folder needed).
- **Code** in `/opt/openpiste-authenticator/`, owned by root, with its own
  `package.json`, lock file and `node_modules`. Atlas's folder is in the `atlas` user's
  home, which Debian closes to other users, and code owned by `atlas` could be changed by
  a compromised Atlas. Price: after a `git pull`, `sudo openpiste-authenticator update`.
- **Data** in `/var/lib/openpiste-authenticator/`, owned by `openpiste-auth`, mode 700:

  | Before | After step 3 |
  |---|---|
  | `data/authenticator/authenticator.db` | `authenticator.db` |
  | `data/tls/ca.key`, `ca.crl`, `ca.srl`, `ca-db/` | `tls/` |
  | `data/tls/ca.crt` | `tls/ca.crt`, and a copy stays in `data/tls/` (it is public; Atlas serves it at `/ca.crt`) |
  | `data/tls/server.*`, `software-client.*` | stay in `data/tls/`, owned by `atlas` |
  | (new) | `tls/authenticator-client.*`: its own MQTT certificate |

- The sudo grant for the CRL push moves from `atlas` to `openpiste-auth`, for the
  root-owned copy in `/opt`: a script that `atlas` can edit and run as root would make
  `atlas` root. `scripts/configure-wifi.sh` still has that problem, outside this step.

## 3. Interface between Atlas and the authenticator

Until step 4 moves the pages, Atlas's admin pages still show tickets, certificates,
the Tier B pool and the CRL status. Atlas gets them from a **local HTTP API on a Unix
socket**:

- Socket `/run/openpiste-authenticator/admin.sock`, mode 0660, in a folder with mode
  0750, group `openpiste-auth-admin`; the `atlas` user is its only member. Access to the
  socket is the authorisation: Atlas has already checked its own session and role.
- `POST /<method>` with a JSON array of arguments. The methods are the functions of
  `authenticator/api.js`, a fixed list without access to the CA key or free signing. The
  operator's name is an argument of `createTicket`, stored as `created_by`.
- Atlas only uses `lib/authenticatorLink.js`: the same functions, through the socket or
  directly when embedded. When the service is down, the pairing pages get a clear 503 and
  everything else keeps working.
- Step 4 puts the authenticator's own web pages, with their own login, on top of the
  same API. The socket stays for Atlas.
- Portable: Node serves HTTP on a Unix socket and on a Windows named pipe with the same
  `listen(path)` call (step 7).

Rejected: Atlas reading the authenticator's database directly (it would need read
access to the folder that holds the key); a TCP port on localhost (any local user could
reach it unless a token is added; the socket gives that for free on Linux).

## 4. MQTT identity

- The authenticator issues its own client certificate at first start (it has the CA),
  stored in its folder. Proposed subject: **`authenticator`**. Per deployment.md §11 the
  subject is internal to the authenticator; only the ACL uses it.
- ACL (`scripts/sync-mosquitto-scoresheet-acl.sh`, today `AUTHENTICATOR_CN="software-cms"`):
  - `user authenticator`: read `openpiste/_system/provision/request`, write
    `openpiste/_system/authenticator/#`;
  - `user software-cms` (Atlas): loses write access to `openpiste/_system/authenticator/#`.

  This narrows the deployment's access rules to what §6 already says (only the
  authenticator's identity publishes under `_system/authenticator/`); no message,
  topic, QoS or retained flag changes.
- The `connection` message with the CA fingerprint stays in step 6.

## 5. Changing the broker

An operator still pushes the ACL after a grant, and the CRL push still restarts
Mosquitto. One root command does it: `sudo openpiste-authenticator
acl|crl|update|issue-cms|server-cert|status` (`scripts/authenticator-ctl.sh`). The old
scripts (`sync-mosquitto-scoresheet-acl.sh`, `sync-mosquitto-tier-a.sh`,
`provision-cms-client-cert.sh`) call it when the service is installed.

- `authenticator/broker/mosquitto.js` is the broker platform layer: it makes the ACL and
  password files as `openpiste-auth`; `scripts/push-broker-files.sh` installs them as root.
- No second sudo grant: the service itself only pushes the CRL (admin page button).
- `generate-tls-cert.sh` refuses to run in service mode, because it would not find the CA
  key and would make a new CA, which every paired device would distrust.
- Reload instead of restart, automatic ACL push after a grant, and slots stay in step 6.

## 6. Embedded mode

`AUTHENTICATOR=service` in Atlas's `.env`, written by the installation script, selects the
service. Anything else means embedded: the authenticator runs inside Atlas as before, for
development and for Windows and macOS until step 7. Atlas logs the mode at start.

## 7. Migrating an existing installation (the Pi)

`sudo bash scripts/install-authenticator-service.sh`, safe to run twice, not during a
competition. It installs the code first while Atlas keeps running, then stops Atlas,
makes a backup in `/var/backups`, copies the CA and database, proves that the new user can
use them before removing the originals, installs the unit and the grant, pushes ACL and
CRL, and starts both. It restarts the whole pm2 daemon, because a running daemon does not
notice the new group; other apps in the same pm2 restart with it. It ends with four
checks, including that `atlas` cannot read the CA key.

`--revert` copies the current data back, so devices paired in the meantime keep working.

`atlas-firstboot.sh` runs the same script at the end of a new installation. The failover
scripts need `sudo` in service mode; the bundle's layout is the same in both modes, and a
restore runs the installation script again to move the data.

## 8. Tests

- **Done 2026-12-25, on a development machine** (two processes, one user, a real
  Mosquitto 2.0 with mTLS and the generated ACL): grant over MQTT, answered once; code
  refusal; the box connecting with its certificate; revocation and CRL; neither an
  anonymous client nor Atlas's certificate can publish a response; the socket's method and
  argument checks; service down and restarted; Atlas creating no authenticator database.
  Embedded mode: the same exchange, and the same ACL rules as the old script.
- **Done 2026-12-27, on the Pi 4 with a real box:** the installation script and its four
  checks, twice; the box reconnecting with the certificate it had before the move; `acl`,
  `crl`, `update` and the "Refresh CRL now" button; revocation shutting the box out;
  pairing after a reset of the box, and renewal over its existing mTLS connection; a
  reboot; `--revert`, with the box and the serial counter intact, and pairing in embedded
  mode; installing again; a failover bundle, restored on the same Pi, and pairing after it.
- **Not tested:** a restore on a second machine, first boot of a new Pi image with the
  service, and a start without internet (below).

**Found during the test**
- A box whose certificate was revoked cannot ask for a new one: the broker refuses it. It
  must first discard its certificate (reset on its `/provision` page, code on the box).
  `pairing.html` does not say so, nor does it refresh when a device has been paired.
- The Pi has no clock of its own and started with a date from September until NTP
  corrected it. Until then the broker refuses certificates issued after that date. Without
  internet the clock probably stays wrong, and all Tier A devices are refused: to be tested.
- `restore-failover-bundle.sh` made its safety copy of `atlas.db` while Atlas was running
  and without the write-ahead log, so recent changes could be missing from it. Fixed.
