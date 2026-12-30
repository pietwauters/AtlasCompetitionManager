# Certificates that don't expire unnoticed

*Proposal, 2026-12-28; nothing is built. Split off on 2026-12-30 from
`docs/authenticator-paired-only-design.md`. It closes point 13.2 of
`authenticator/docs/security-explained.md`.*

| Certificate | Now | Proposal |
|---|---|---|
| CA | 825 days, then pair everything again | 20 years, and renewable without pairing |
| Broker, and Atlas's own `https` | 825 days, by hand | renewed automatically, 60 days ahead |
| Competition software | 400 days, by hand | renewed automatically, 60 days ahead |
| Authenticator's own | automatic | unchanged |
| Devices | 400 days, pair again | 3 years; warning 60 days ahead |

**The CA.** An expiry date gives little protection here: if its key leaks, you need a new CA at once
and not after two years. A CA can get a new certificate with **the same key**. Everything it signed
stays valid. Tried: the broker with the new CA certificate accepts a device that still has the old
one, and that device accepts the broker.

- The ESP32 scoring device doesn't look at dates at all (a build setting), so for it the CA doesn't
  expire.
- Tablets and browsers do. They have to install the new CA certificate once, before the old one
  expires. The page shows this well in advance.
- The CA's fingerprint changes, and a device paired earlier keeps showing the old one. The pairing
  page therefore shows both.

**Automatic renewal** needs `root`, to put the files in place. A weekly task of the system
(a systemd timer) runs `openpiste-authenticator renew`, also soon after every start. Tried: Mosquitto
uses a new certificate of its own after a reload, without disconnecting anybody. For Atlas:

- it reads its certificate again at every connection attempt, instead of only when it starts;
- the old certificate isn't withdrawn at renewal but simply expires. Otherwise Atlas would be refused
  if it reconnected with the old one just then.

**Devices.** Three years instead of 400 days: a lost device is stopped by withdrawing its
certificate, not by waiting for the date. The specification asks for a limited period, "not
decades". Renewing means pairing again with a code. The pairing page shows for each device until
when it is valid, and lists those that expire within 60 days. Atlas gets one extra warning: "3
devices have to be paired again before 12 March".

## Order of work

1. The expiry dates on the pairing page, and the warning in Atlas.
2. Automatic renewal, and renewing the CA. A renewed CA has to accept every certificate from before.

## To decide

Devices valid for 3 years, and the CA for 20?
