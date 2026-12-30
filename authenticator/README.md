# OpenPiste authenticator

Lets scoring devices, remotes and e-scoresheets onto the MQTT broker of a fencing competition, and
keeps everything else off it. It holds the certificate authority (CA) of the deployment, pairs
devices with a six-digit code, and manages the broker's access rules and revocations, as described
in [OpenPiste/protocols](https://github.com/OpenPiste/protocols), `docs/deployment.md`.

It works with any competition software (CMS) that speaks OPP2. The operator uses its own web page,
`https://openpiste.local:3444`.

New to certificates and keys? Start with [Security explained](docs/security-explained.md); what runs
where, with which users and files, is in [The parts](docs/security-components.md).

**Requirements:** Linux with systemd, on the same machine as Mosquitto 2.0 or later; Node.js 20.19
or later (22 or 24 recommended); `openssl`, `python3`, `curl`. The machine must be called
`openpiste`: devices look for `openpiste.local`.

## Installation

1. `sudo bash scripts/provision-broker.sh` installs Mosquitto and chrony, the time server for the
   scoring devices. Skip it if you have both.
2. Install the authenticator, and tell it about your competition software:

   ```bash
   sudo bash scripts/install.sh --cms-user <user> --cms-dir <folder> --cms-restart "<command>"
   ```

   All three are optional; `scripts/install.sh` explains them. It asks who may send scores: only
   paired devices, or, for testing, everybody. `sudo openpiste-authenticator access` changes that
   later.
3. `sudo openpiste-authenticator password` sets the password of the web page.

To update, unpack the new version and run its `scripts/install.sh`: it remembers the options, and
devices stay connected. `sudo openpiste-authenticator` lists the other commands. Make a backup
after pairing devices: `sudo openpiste-authenticator backup`.

## For makers of competition software

- The folder of `--cms-dir` gets `ca.crt`, `software-client.crt` and `software-client.key`.
  Connect to `mqtts://openpiste.local:8883` with them. Only this certificate may publish
  `openpiste/+/software/#`.
- `openpiste/_system/authenticator/connection` (retained) has `provisioning_tiers` when only paired
  devices may write. Without that field the system is open: warn your users.
- It also gets `server.crt` and `server.key` for `openpiste.local`, for your own HTTPS if you want.
- You do nothing for pairing. A link to the page is enough.
- Optional: two questions over the socket `/run/openpiste-authenticator/admin.sock`, for the user
  of `--cms-user`. `POST /presence` and `POST /crlStatus`, with `[]` as body, answer
  `{ "result": … }`. Show a warning when there is no answer, when `presence` has an `other`
  (a second authenticator on this broker) or when `crlStatus` says the revocation list expires
  soon. Node software can use `client.js`.

## Development

`npm ci`, then `npm test`. The tests run a real Mosquitto in a temporary folder, without root.

Rules: every file starts with the MIT header; nothing depends on a particular CMS; every path comes
from `config.js`; SQL statements are prepared once, when a file is loaded.

## Licence

MIT, see `LICENSE`. `web/alpinejs.min.js` is Alpine.js, also MIT.
