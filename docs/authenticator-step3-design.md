# Authenticator step 3 — own process and user (design draft)

*Draft for approval, 2026-12-23. Part of `docs/authenticator-split-plan.md`, step 3.
Spec references mean https://github.com/OpenPiste/protocols.*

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
  process as another user; systemd is also the model for Windows and macOS later (a
  service, not an app).
- Atlas no longer subscribes to `openpiste/_system/provision/request` and no longer
  publishes responses (`lib/opp2Client.js` loses those lines).

## 2. User and files

- System user **`openpiste-auth`** (no login shell, no home folder needed).
- The authenticator's files move to one folder it owns, mode 700:

  | Today | After step 3 | Owner |
  |---|---|---|
  | `data/authenticator/authenticator.db` | unchanged | `openpiste-auth` |
  | `data/tls/ca.key` | `data/authenticator/tls/ca.key` | `openpiste-auth` |
  | `data/tls/ca.crt` | `data/authenticator/tls/ca.crt`, plus a public copy kept in `data/tls/ca.crt` | both |
  | `data/tls/ca.crl` | `data/authenticator/tls/ca.crl` | `openpiste-auth` |
  | `data/tls/ca-db/` (imported in 2a, no longer used) | `data/authenticator/tls/ca-db.imported/` | `openpiste-auth` |
  | `data/tls/server.{key,crt}`, `software-client.*` | unchanged | `atlas` |

  Atlas keeps a copy of `ca.crt` because it serves it at `/ca.crt` and trusts the broker
  with it; the CA certificate is public.
- The sudo grant for `scripts/push-tier-a-crl.sh` moves from `atlas` to
  `openpiste-auth`. A new, equally narrow grant covers the ACL push (section 5).

**Known limit until step 5/8:** the authenticator's code still lives in Atlas's folder,
owned by `atlas`. A compromised Atlas could change that code and wait for the next
restart. Step 3 protects against the CMS process reading or misusing the key directly,
not against a full takeover of the `atlas` account. The full fix is installing the
authenticator root-owned in its own location (step 5, or step 8 with its own repo).

## 3. Interface between Atlas and the authenticator

Until step 4 moves the pages, Atlas's admin pages still show tickets, certificates,
the Tier B pool and the CRL status. Atlas gets them from a **local HTTP API on a Unix
socket**:

- Socket `/run/openpiste-authenticator/admin.sock`, mode 0660, group
  `openpiste-auth-admin`; the `atlas` user is the only member. Access to the socket is
  the authorisation: Atlas has already checked its own session and admin role.
- Each call carries the operator's name in a header, stored as `created_by` and in the
  log (as in step 2b).
- Endpoints mirror what `routes/pairing.js` and `routes/opp2.js` use today: create and
  list tickets, list and revoke certificates, purge revoked, Tier B assign / list /
  reveal / revoke / pool stats, CRL status and "refresh and push CRL", CA fingerprint.
  `routes/pairing.js` becomes a thin forwarder; its URLs and the browser side do not
  change.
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

No change in behaviour in step 3: an operator still runs the ACL script after a grant,
and the CRL push still restarts Mosquitto. Only who runs them changes:

- `scripts/sync-mosquitto-scoresheet-acl.sh` reads the authenticator's database, so it
  runs as `openpiste-auth`; the part that writes `/etc/mosquitto/acl.conf` and reloads
  goes into a small root script with its own sudo grant, like `push-tier-a-crl.sh`.
- Convenience wrappers so the operator's commands stay short, e.g.
  `sudo scripts/authenticator-ctl.sh acl`, `… crl`, `… status`.
- Reload instead of restart, automatic ACL push after a grant, and slots stay in step 6.

## 6. Development mode

On a development machine without the service, Atlas keeps running the authenticator in
its own process, as today, when `AUTHENTICATOR=embedded` is set in `.env`. Atlas logs
which mode it uses at start. The default is `service` once `install.sh` sets the service
up; `embedded` is for development and for Windows until step 7.

## 7. Migrating an existing installation (the Pi)

One root script, `scripts/migrate-authenticator-service.sh`, safe to run twice:

1. stop Atlas (pm2);
2. create the user and the group, add `atlas` to the group;
3. move the CA files as in section 2, set owners and modes;
4. swap the sudo grants;
5. install and start the systemd unit; the authenticator issues its MQTT certificate;
6. rewrite the ACL with the new `authenticator` identity, reload Mosquitto;
7. set `AUTHENTICATOR=service` in Atlas's `.env`, start Atlas.

Undo: a backup of `data/` taken by the script, plus a `--revert` option that moves the
files back and removes the unit.

`install.sh` and `atlas-firstboot.sh` do the same for a new installation. The failover
bundle now needs root to read both folders; `create-failover-bundle.sh` and
`restore-failover-bundle.sh` run with `sudo` and restore the owners. (Splitting it into
two bundles stays in step 5.)

## 8. Tests

- In a worktree: the service and Atlas as two processes under two users (real
  `useradd` in a throwaway container or with a test user), a grant through MQTT, a
  revocation through the API, the socket refusing another user, Atlas unable to read
  `ca.key`, the ACL with the new identity in a real Mosquitto.
- Embedded mode: the existing step 2a/2b tests unchanged.
- On the Pi: the migration script, a grant to a box, the ACL, a revocation, a restart of
  each service separately, `--revert`.

## Review against the install scripts (2026-12-24)

Checked after the draft was written. Points 1 and 2 change section 2; not yet applied
there, because they depend on the answer to question 4.

1. **The service user cannot reach the code or its data as drafted.** `install.sh` and
   `atlas-firstboot.sh` put Atlas in the `atlas` user's home folder, and Debian creates
   home folders closed to other users (0700 or 0750). `openpiste-auth` could therefore
   read neither `authenticator/` nor `data/authenticator/`. Opening up the home folder
   would work but weakens it.
   **Proposed instead:** code in `/opt/openpiste-authenticator/` (owned by root, with its
   own `node_modules`), data and CA key in `/var/lib/openpiste-authenticator/` (owned by
   `openpiste-auth`, mode 700).
2. **This also removes the known limit in section 2:** `atlas` can no longer change the
   authenticator's code. It also matters for `data/`: `atlas` owns that folder, so it
   could rename or replace `data/authenticator/` even without being able to read it.
   Cost: after a `git pull` the new authenticator code must be copied to `/opt` by an
   update command (`sudo scripts/authenticator-ctl.sh update`), and the authenticator
   needs its own `package.json`, which step 8 needs anyway.
3. **Scripts with a sudo grant must be root-owned too.** `push-tier-a-crl.sh` is owned by
   `atlas`; with the NOPASSWD grant installed, whoever controls the `atlas` account can
   edit it and become root. The copies in `/opt` fix that for the authenticator.
   `scripts/configure-wifi.sh` has the same problem and is outside this step.
4. **Group membership needs a restart of the pm2 daemon.** Adding `atlas` to the socket's
   group does not affect a pm2 daemon that is already running, and `pm2 restart atlas`
   is not enough. The migration script must restart the `pm2-atlas` service.

## Questions for Piet

1. User name `openpiste-auth` and certificate subject `authenticator`: fine?
2. systemd for the authenticator while Atlas stays on pm2: fine?
3. Keep the `embedded` mode for development, or require the service everywhere?
4. Code in `/opt` and data in `/var/lib` (review points 1 and 2), which removes the
   known limit in section 2 at the cost of an update command: fine?
