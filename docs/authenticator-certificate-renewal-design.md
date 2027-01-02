# Certificates that don't expire unnoticed

*Proposal. First version 2026-12-28, adapted 2027-01-02 now that the authenticator has its own
repository and also works without Atlas. Decided by Piet on 2027-01-02 (section 8). It closes point 13.2 of the
authenticator's `docs/security-explained.md`.*

## 1. The problem

Every certificate has an expiry date. On that day, without any warning, something stops working:

| When this expires | What happens | Now valid for | Renewing now |
|---|---|---|---|
| the certificate of **one device** | the broker refuses that device | 400 days | pair it again |
| that of the **competition software** | it can't control any piste any more | 400 days | by hand, on the server |
| that of the **broker** | tablets, and every device that checks dates, refuse the broker | 825 days | by hand, on the server |
| that of the **CA** (it signed all the others) | the same, and the broker refuses every device | 825 days | new CA, pair **everything** again |

The date is counted from the installation, so it can just as well fall on a competition day. An
installation made in January 2027 has its first problem in February 2028.

Two things are renewed automatically already, and stay as they are: the list of withdrawn
certificates, and the authenticator's own certificates.

## 2. The proposal in short

| Certificate | Valid for | Renewing |
|---|---|---|
| device | 3 years | pair it again; the pairing page warns 60 days ahead |
| competition software | 400 days | automatic, 60 days ahead |
| broker, and the `https` of Atlas | 825 days | automatic, 60 days ahead |
| CA | 20 years | not needed in practice; for an existing installation, see section 5 |

## 3. Devices

**Why not simply 20 years too?** The date is a safety net for a lost device that nobody withdrew. The
specification asks for a limited period: "deployment-scale, not decades" (`deployment.md`, section 8).
A lost device is normally stopped by withdrawing its certificate, and that works within seconds. Three
years is therefore long enough not to be a burden, and still an end.

**What the operator sees.** The pairing page shows for every device until when its certificate is valid.
Those that expire within 60 days are at the top, with what to do: make a code and pair again. Atlas
shows one line: "3 devices have to be paired again before 12 March". A device that is already paired
keeps its present date; only new certificates get three years.

**Could a device renew its own certificate?** Yes, in principle: it still has a valid certificate, and
with that it can prove who it is. But the specification has no message for it, the broker needs an extra
access rule, and every manufacturer has to build it. For one code per device every three years, that
isn't worth it now. It can always be added later.

## 4. The competition software and the broker

**Who does it.** The new files have to be placed in folders of the broker and of the competition software.
The authenticator itself isn't allowed to do that, and should stay that way. So the system does it: a
daily task (a systemd timer on Linux) runs `openpiste-authenticator renew`, also shortly after every
start. Usually it finds nothing to do. If a certificate still isn't renewed 30 days before its date, the
pairing page and Atlas show a warning. On Windows, the same command can be run by the Task Scheduler
(step 7).

**Nobody is disconnected.** The broker reads its new certificate without restarting, and existing
connections stay. There is one exception, found while building: Mosquitto's port for phones and tablets
(9002) keeps its old certificate until the broker starts again. Normally that happens by itself, because
there are 60 days for it. If the old certificate has expired, phones and tablets can't connect any more,
and then the task does restart the broker. Every piste is then disconnected for a few seconds.

**The competition software** gets its new files in its own folder. Two rules make that safe:
- The old certificate is **not** withdrawn but simply expires. So it doesn't matter when the software
  reads the new one: it has 60 days.
- Atlas reads its files again at every new connection, and for `https` every hour. Other software that only
  reads them when it starts is fine too, as long as it is restarted once in those 60 days.

**Competition software on another machine.** The authenticator can't place files there. The pairing page
then says that the new files are ready, where they are, and before which date they have to be copied. For
this, the authenticator has to know that the software runs elsewhere: a new option of `install.sh`.

**Switched off for a long time.** If the server was off while the certificates expired, the task renews
them shortly after the start. The broker also starts with an expired certificate.

**A wrong clock.** A Raspberry Pi has no clock that keeps running when it is off. If the date was too far
ahead at a renewal, the new certificate isn't valid yet once the clock is right again. The task
therefore also replaces a certificate that isn't valid *yet*.

## 5. The CA

**New installations: 20 years.** An expiry date gives little protection here. If the CA's key leaks, you
need a new CA at once, and not when the date is reached.

**Existing installations** have a CA of 825 days, and there are only a few of them. The CA can get a new
certificate **with the same key**: everything it signed stays valid, so nothing has to be paired again.
That becomes one command, run by hand: `sudo openpiste-authenticator renew-ca`. It has two consequences,
which is why it isn't automatic:
- The CA's fingerprint changes. A device paired earlier keeps showing the old one, so the pairing page
  shows both.
- Tablets and browsers have to install the new CA certificate once, before the old one expires. The ESP32
  scoring device doesn't look at dates, so nothing changes for it.

The new certificate keeps the exact name of the old one: on older installations the CA is called "Atlas Local
CA", and with another name every device would be refused. Before anything changes, the command checks that every
certificate in use would still be accepted. With more than five years left it does nothing.

## 6. What was tried

On a temporary Mosquitto, 2027-01-02:

| Situation | Result |
|---|---|
| the broker starts with an expired certificate | it runs, but a device that checks dates refuses it |
| the broker gets a new certificate, and reloads | devices can connect again; phones and tablets get the old one until a restart |
| a device whose own certificate has expired | the broker refuses it |
| renewed CA at the broker, old CA at the device | accepted |
| renewed CA at both, device certificate from before | accepted |

The 825 days for the broker stay, because Apple devices refuse a server certificate that is valid for
longer ([Apple](https://support.apple.com/103769)).

## 7. Order of work

1. **Warnings and lifetimes:** dates and warnings on the pairing page, one line in Atlas, 3 years for new
   device certificates, 20 years for a new CA. No change for the devices.
2. **Automatic renewal** of the certificates of the competition software and the broker.
3. **`renew-ca`** for existing installations.

Each step is a release of the authenticator, with a small change in Atlas for steps 1 and 2. The
specification doesn't have to change.

## 8. Decided

1. A device certificate is valid for three years.
2. A new CA is valid for twenty years.
3. Devices don't renew their own certificate: the operator pairs them again.
