# Proof of concept: in-process signing

Step 2 of `docs/authenticator-split-plan.md`. It checks that a JavaScript X.509
library can replace the `openssl` command line for everything the authenticator
signs, and that OpenSSL and Mosquitto accept the result.

Run `bash authenticator/poc/run.sh`. It installs `@peculiar/x509` in a throwaway
folder (not in Atlas's `package.json`), touches nothing in `data/`, and starts a
temporary Mosquitto on localhost ports 18883 and 18884.
Needs Node ≥ 20.19, npm, `openssl`, `mosquitto` and `mosquitto_pub`.

| File | What |
|---|---|
| `run.sh` | installs the library, runs both scenarios, prints `ALL PASSED` or exits non-zero |
| `poc.js` | makes the certificates and the CRL |
| `check.sh` | checks one scenario with `openssl` and Mosquitto |

**Scenario A**, an existing installation: the CA is made by `openssl` exactly as
`scripts/generate-tls-cert.sh` does (EC P-256); the library loads its key and signs.
**Scenario B**, a new installation without `openssl`: the library makes the CA, the
broker's server certificate, the device certificates and the CRL.

In both, two devices get a certificate as `_signCsr` issues it today (subject
`O=OpenPiste, CN=apparatus-{device}`, CSR subject ignored, CA:FALSE,
digitalSignature + keyEncipherment, clientAuth, 400 days, serial 1000 upwards), and
the second is revoked in a CRL (v2, CRL number, 180 days).

## Results (2026-12-20, `@peculiar/x509` 3.1.0, OpenSSL 3.0.13, Mosquitto 2.0.18)

All checks pass in both scenarios:

- a valid CSR is accepted, a tampered one refused;
- the device and server certificates chain to the CA (`openssl verify`);
- the CRL's signature is valid; with the CRL, the valid device passes and the
  revoked one is reported revoked;
- Mosquitto (`require_certificate`, `use_identity_as_username`, `crlfile`) starts
  with this CA, server certificate and CRL, accepts the valid device with username
  `apparatus-box-1`, and refuses the revoked one.

A control run with the same broker without `crlfile` accepted the revoked device,
so the refusal comes from the CRL (done by hand, not part of `run.sh`).

Things to handle when this goes into the authenticator:

1. The library labels a CRL's PEM `BEGIN CRL`; OpenSSL needs `BEGIN X509 CRL`, and
   Mosquitto does not start at all with the wrong label. `poc.js` writes the PEM
   itself from the raw DER.
2. It needs the `reflect-metadata` polyfill (Apache-2.0) loaded first.
3. It is ESM-only and requires Node ^20.19 or ≥ 22.12. Atlas installs Node 20 via
   NodeSource; Node 20 reached end of life in April 2026, so move to 22 or 24.
4. There is no class for the CRL number extension; `poc.js` builds it by hand.

**Tested on a real box since:** a CSR made by the ESP32 firmware (mbedtls), and the box
accepting a library-made server certificate; see "Real-box test" below. Still to test:
the box accepting a library-made CA.

## Real-box test

`box-test.sh` and `box-test.js` test the two open points on the Pi, with a real box
and Atlas's real CA, database and broker. The library signs; everything else
(tickets, the database, `index.txt`, superseding the previous certificate) is done as
`authenticator/provisioning.js` does it, so the pairing page, the ACL script and
revocation keep working afterwards. The library is installed in
`~/.cache/atlas-box-test`, not in Atlas.

**Not covered yet:** a CA made by the library. A box that receives a certificate from
another CA can no longer reach this broker, and without the explicit reset
(deployment.md §10) it cannot be provisioned again either. That test waits for the
reset in the firmware.

Session, on the Pi, from the Atlas folder, with one box that may be re-provisioned:

1. `pm2 stop atlas`: otherwise Atlas answers the box too.
2. `bash authenticator/poc/box-test.sh serve`: prints a ticket code and waits (15
   minutes). Enter the code on the box's `/provision` page. Expected: `PASS library
   parsed and verified the box's CSR`, `PASS issued serial …`, `granted`; if the box
   had a certificate, also `superseded and revoked the box's previous certificate`.
   Stop with Ctrl-C.
3. `./scripts/sync-mosquitto-scoresheet-acl.sh`; and `./scripts/sync-mosquitto-tier-a.sh`
   if a previous certificate was revoked in step 2. Check the box publishes
   (`mosquitto_sub -h localhost -v -t 'openpiste/+/apparatus/#'`).
4. `bash authenticator/poc/box-test.sh server-cert`: installs a broker certificate
   made by the library (signed by Atlas's CA, SAN `openpiste.local`, the Pi's names
   and addresses), keeps the current one as `server.{crt,key}.before-box-test`, and
   restarts Mosquitto. Check the box reconnects and publishes. Browsers have to
   accept the new certificate on port 9002 again, unless Atlas's CA is installed.
5. `pm2 start atlas`, then revoke the box on the pairing page and run
   `./scripts/sync-mosquitto-tier-a.sh`: the box must be refused. This checks that
   Atlas revokes a certificate the library issued. Provision the box again with a
   normal ticket afterwards.
6. `bash authenticator/poc/box-test.sh restore-server-cert` puts the previous broker
   certificate back, or keep the new one.

Tested here first (2026-12-22) with a temporary Mosquitto, a throwaway CA, an
`openssl` CSR in place of the box, and Atlas's real code: all of steps 2–6 pass.

### Results on the Pi (2026-12-22)

ESP32 scoring device with firmware `main` 9eeee83, Atlas `test/pi-provisioning`,
Mosquitto on Raspberry Pi OS, `@peculiar/x509` 3.1.0.

| Step | Result |
|---|---|
| 2. Sign the box's CSR | **Pass.** The library parsed and verified the mbedtls CSR (ECDSA P-256) and issued serial 1003, `CN=apparatus-esp32-1C692094F6B4`, clientAuth; `openssl verify` against Atlas's CA OK. |
| 3. Box connects with it | **Pass.** Mosquitto log, 2 s after the grant: `New client connected … u'apparatus-esp32-1C692094F6B4'`; the box publishes. |
| 4. Library-made server certificate | **Pass.** After Mosquitto restarted with it, the same box reconnected under the same name and published (piste 6 clock every second). The firmware does not check the name yet (`skip_cert_common_name_check`), so this proves the chain, not the name check of deployment.md §12. |
| 5. Revoke a library-made certificate on the box | Not done on hardware: the box would stay unusable until the firmware has the explicit reset. Passed in the test here. |
| Superseding a previous certificate | Not exercised: the box was new. Uses Atlas's own `revokeCertificate`. |
| Library-made CA | **Pass** (2026-12-23), see below. |

Pitfall seen: a box whose certificate is revoked cannot reach the broker, so it also
cannot send a provisioning request; the request is dropped without a message. This is
what the explicit reset (deployment.md §10) is for.

### Library-made CA on a real box (`box-test.sh ca-test`)

Scenario B on hardware: the CA, the broker's server certificate and the box's
certificate are all made by the library, with no openssl and nothing of Atlas's CA.
Needs the box firmware with the explicit reset (firmware `main` 951bbce or later).

1. `pm2 stop atlas`, then `bash authenticator/poc/box-test.sh ca-test` (20 minutes by
   default). It makes the CA, **stops the real Mosquitto** and starts a test broker on
   1883 and 8883 with that CA, and prints a one-time ticket code. Every other client
   is disconnected while it runs.
2. On the box's `/provision` page: **Forget credentials** and type the code shown on
   the box (or its serial port). The box reboots and connects without a certificate
   to 1883 of the test broker.
3. Enter the ticket code printed by the script. The script logs `PASS issued a
   certificate from the library-made CA`.
4. The box reconnects on 8883 and checks the broker against the CA it was just sent.
5. Ctrl-C. The script prints the test broker's connections with a certificate
   (`u'apparatus-esp32-…'` = pass), stops it and starts the real Mosquitto again.
6. The box now holds the test CA, so it cannot reach the real broker: Forget
   credentials again and provision it with a normal Atlas ticket (`pm2 start atlas`).

Tested here with a simulated box: grant, CA match, the broker's name checked against
the received CA, a publish over 8883, the code used only once, Ctrl-C restores.

#### Result on the Pi (2026-12-23)

Box `esp32-EC626074E28C`, firmware `main` 951bbce (explicit reset), reset with
Forget credentials and the code from its serial port.

| Step | Result |
|---|---|
| Grant from the library-made CA | **Pass.** `PASS issued a certificate from the library-made CA for CN apparatus-esp32-EC626074E28C; granted.` |
| Box trusts the library-made CA and connects on 8883 | **Pass.** Test broker log: `New client connected from 10.154.1.142 … as Piste_003 (p2, c1, k5, u'apparatus-esp32-EC626074E28C')`. The name check is still skipped by the firmware. |
| Back to the real broker | Forget credentials again and a normal Atlas ticket (serial 1004): works. |

So the whole chain — CA, broker server certificate, device certificate — can be made
by `@peculiar/x509` without openssl, and a real ESP32 accepts it.

Seen during this test, both fixed since:
- After Ctrl-C the real Mosquitto stayed stopped: the test ran longer than sudo keeps
  its password, and the restart waited for it. `ca-test` now keeps sudo's password
  cached during the test, finishes the restart even after a second Ctrl-C, and says so
  plainly if the broker could not be started.
- A box with a certificate that lost the broker could end up sending TLS to port 1883
  for ever ("protocol error" every 3 s in the Mosquitto log): the firmware's mDNS
  broker search switched address with the plain port. Fixed in firmware `main` 22252f6.
