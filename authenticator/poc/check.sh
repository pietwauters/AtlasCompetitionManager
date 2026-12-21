#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Piet Wauters
# Checks one PoC work dir with openssl and a real, temporary Mosquitto instance.
W="$1"; PORT="$2"; R=0
pass(){ echo "ok    $1"; }; fail(){ echo "FAIL  $1"; R=1; }
openssl x509 -in "$W/box-1.crt" -noout -subject -issuer -ext basicConstraints,keyUsage,extendedKeyUsage 2>/dev/null | sed 's/^/      /'
openssl verify -CAfile "$W/ca.crt" "$W/box-1.crt" >/dev/null 2>&1 && pass "openssl: box-1 chains to the CA" || fail "openssl: box-1 chain"
openssl verify -CAfile "$W/ca.crt" "$W/server.crt" >/dev/null 2>&1 && pass "openssl: server cert chains to the CA" || fail "openssl: server chain"
openssl crl -in "$W/ca.crl" -CAfile "$W/ca.crt" -noout 2>&1 | grep -q "verify OK" && pass "openssl: CRL signature valid" || fail "openssl: CRL signature"
openssl crl -in "$W/ca.crl" -noout -text | grep -E "Next Update|CRL Number|Serial Number" -A1 | sed 's/^/      /' | head -8
openssl verify -crl_check -CAfile "$W/ca.crt" -CRLfile "$W/ca.crl" "$W/box-1.crt" >/dev/null 2>&1 && pass "openssl: box-1 passes the CRL check" || fail "openssl: box-1 CRL check"
openssl verify -crl_check -CAfile "$W/ca.crt" -CRLfile "$W/ca.crl" "$W/box-2.crt" 2>&1 | grep -q "certificate revoked" && pass "openssl: box-2 reported revoked" || fail "openssl: box-2 not revoked"
cat > "$W/mosquitto.conf" <<CONF
per_listener_settings false
persistence false
log_dest file $W/mosquitto.log
log_type all
connection_messages true
listener $PORT 127.0.0.1
cafile $W/ca.crt
certfile $W/server.crt
keyfile $W/server.key
require_certificate true
use_identity_as_username true
crlfile $W/ca.crl
allow_anonymous false
CONF
mosquitto -c "$W/mosquitto.conf" & MPID=$!; sleep 1
if kill -0 $MPID 2>/dev/null; then pass "mosquitto: started with this CA, server cert and CRL"; else fail "mosquitto: did not start"; tail -3 "$W/mosquitto.log"; exit 1; fi
pub(){ timeout 10 mosquitto_pub -h localhost -p "$PORT" --cafile "$W/ca.crt" --cert "$W/$1.crt" --key "$W/$1.key" -i "poc-$1" -t poc/test -m hi -q 1 2>&1; }
out=$(pub box-1); [ $? -eq 0 ] && pass "mosquitto: box-1 accepted" || fail "mosquitto: box-1 refused ($out)"
out=$(pub box-2); [ $? -ne 0 ] && pass "mosquitto: revoked box-2 refused" || fail "mosquitto: revoked box-2 accepted"
grep -a "poc-box-1" "$W/mosquitto.log" | grep -ao "u'[^']*'" | head -1 | sed 's/^/      username from certificate: /'
grep -a -i "revoked\|OpenSSL Error" "$W/mosquitto.log" | head -2 | sed 's/^/      log: /'
kill $MPID 2>/dev/null; wait $MPID 2>/dev/null
exit $R
