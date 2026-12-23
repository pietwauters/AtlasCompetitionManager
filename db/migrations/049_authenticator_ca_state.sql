-- The authenticator's CA bookkeeping, moved out of OpenSSL's text-file CA database
-- (data/tls/ca-db/index.txt, serial, crlnumber) now that certificates and the CRL are
-- made in-process with @peculiar/x509 (docs/authenticator-split-plan.md, step 2).
-- authenticator/ca.js imports the old files once, on first use; they are then left
-- alone as a backup and no longer read.

-- next_serial: the serial number the next certificate gets (hex, like OpenSSL's
-- `serial` file, so numbering continues where it stopped). crl_number: the last CRL
-- number used (hex).
CREATE TABLE authenticator_ca_counters (
  name  TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Every revoked certificate still to be listed on the CRL: until its own expiry,
-- after which the TLS handshake refuses it anyway. Separate from
-- tier_a_certificates, whose revoked rows the operator may purge from the list:
-- purging must never un-revoke.
CREATE TABLE authenticator_revocations (
  serial     TEXT PRIMARY KEY,
  revoked_at TEXT NOT NULL, -- ISO 8601
  expires_at TEXT NOT NULL  -- ISO 8601, the certificate's notAfter
);
