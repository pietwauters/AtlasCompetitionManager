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

**Not tested:** a CSR made by the ESP32 firmware (mbedtls) — `openssl` CSRs stand in
for it — and the box accepting a library-made CA and server certificate. Both need a
real device.
