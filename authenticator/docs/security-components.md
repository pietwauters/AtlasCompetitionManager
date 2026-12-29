# The parts and how they fit together

Part 2 of [Security explained](security-explained.md), which explains the words used here. This
part is for whoever installs or maintains the server, or wants to know why there are so many users
and files. It describes the authenticator as a service on Linux.

1. [The parts](#1-the-parts)
2. [The users](#2-the-users)
3. [How Mosquitto decides](#3-how-mosquitto-decides)
4. [The access rules](#4-the-access-rules)
5. [The files](#5-the-files)
6. [What happens when…](#6-what-happens-when)
7. [Looking after it](#7-looking-after-it)
8. [When something is refused](#8-when-something-is-refused)

## 1. The parts

Three programs run on the server, each separate from the others:

```mermaid
flowchart TB
  org["Organiser's browser"]
  dev["Paired devices"]
  tab["Tablets with<br>the scoresheet"]
  newdev["New devices,<br>screens"]
  subgraph server["The server, openpiste.local"]
    auth["Authenticator<br>holds the CA"]
    mos["Mosquitto<br>the broker"]
    cms["Competition software"]
    auth -- "rules, passwords,<br>CRL" --> mos
    cms -- "certificate" --> mos
  end
  org -- "pairing page" --> auth
  dev -- "certificate" --> mos
  tab -- "password" --> mos
  newdev -- "nothing" --> mos
```

The authenticator is also a client of Mosquitto, with its own certificate: that is how it receives
the pairing requests.

| Part | Its task | If it stops |
|---|---|---|
| **Mosquitto** | Passes on messages and applies the rules | No data between pistes, software and screens. The scoring devices themselves keep working |
| **Authenticator** | The CA, pairing, withdrawing; writes Mosquitto's rules | The competition continues, but nothing can be paired or withdrawn |
| **Competition software** | Runs the competition. For Mosquitto it is a client like any other | Pistes stay connected |

They are separate so that a fault in one can't become a fault in all. The competition software is
large, changes often, and is used by many people. The CA's key is one small file that must never
leak. They don't belong in the same program. The competition software can ask the authenticator
only two things: "is there a second authenticator?" and "when does the CRL expire?" It can't pair,
withdraw or see a password.

### The doors

A **port** is a numbered door of the server. Mosquitto calls an open one a *listener*.

| Port | Door of | Who uses it | What you must show | Protected by TLS |
|---|---|---|---|---|
| 8883 | Mosquitto | paired devices, the CMS, the authenticator | a certificate from our CA | yes |
| 9002 | Mosquitto | tablets with the scoresheet | user name and password, or nothing | yes |
| 1883 | Mosquitto | new devices that want to pair, screens | nothing | no |
| 9001 | Mosquitto | the same, for web pages | nothing | no |
| 3444 | authenticator | the organiser's browser | the password of that page | yes |

9001 and 9002 speak the same language as the others, but packed so that a web page can use it.

## 2. The users

"User" has three meanings here, and that causes much of the confusion:

**A. Users of the server (Linux).** Each program runs as its own user, so that Linux keeps them
apart. Nobody logs in as one of these.

| Linux user | Is | May |
|---|---|---|
| `root` | the administrator, you with `sudo` | everything |
| `openpiste-auth` | the authenticator | read the CA's key. Write in its own folder only, and run exactly one script as `root` |
| `mosquitto` | the broker | read its own certificate, rules and list. Not the CA's key |
| the CMS's user | the competition software | read its own certificate, and ask the authenticator the two questions |

There is also a *group*, `openpiste-auth-admin`. It gives the CMS's user access to those two
questions; other users don't get in.

The **one script** needs an explanation. Only `root` may give Mosquitto a new CRL, but the
authenticator has to be able to do so at any time, without somebody typing a password. So it
may run one fixed script as `root`, `push-tier-a-crl.sh`, that does only this. The script belongs
to `root`, so the authenticator can't change what it does.

**B. Users of the broker (names).** These have nothing to do with Linux. For Mosquitto, a user is
just a name that appears in its rules:

| Name at the broker | Is | Proves it with |
|---|---|---|
| `apparatus-01`, `-02`, … | a scoring device | certificate |
| `remote-01`, … | a remote control | certificate |
| `var-01`, … | a video referee system | certificate |
| `scoresheet-01`, … | a scoresheet app that can use a certificate | certificate |
| a random name per tablet | the scoresheet as a web page | password |
| `software-cms` | the competition software | certificate |
| `authenticator` | the authenticator | certificate |
| no name | anonymous: everybody else | nothing |

**C. People.**

| Who | Logs in to | For |
|---|---|---|
| Organiser | the pairing page, `https://openpiste.local:3444`, with its one password | pairing and withdrawing |
| Administrator | the server, with `sudo` | installing, backups, rules |
| Users of the CMS | the competition software, with their own accounts | the competition; nothing to do with this document |

## 3. How Mosquitto decides

Mosquitto knows nothing about fencing, pistes or roles. It asks two simple questions: **what is
your name?**, once for each connection, and **may this name write here?**, for every message.

```mermaid
flowchart TD
  start(["A client connects"]) --> port{"Through<br>which door?"}
  port -- "8883" --> c1{"A certificate<br>signed by our CA?"}
  c1 -- no --> refuse["Refused"]
  c1 -- yes --> c2{"Expired, or<br>on the CRL?"}
  c2 -- yes --> refuse
  c2 -- no --> name1["Name = the name<br>in the certificate"]
  port -- "1883, 9001, 9002" --> p1{"A user name<br>given?"}
  p1 -- no --> anon["No name:<br>anonymous"]
  p1 -- yes --> p2{"Password<br>correct?"}
  p2 -- no --> refuse
  p2 -- yes --> name2["Name = the<br>user name"]
  name1 --> acl{"For every message:<br>may this name<br>write this topic?"}
  name2 --> acl
  anon --> acl
  acl -- yes --> pass["Passed on<br>to all readers"]
  acl -- no --> drop["Silently<br>dropped"]
```

Note the last box. **The sender isn't told** that its message was dropped: to the sender it looks as
if all is well. If a device is connected but its data doesn't arrive, think of this first.

These settings make it happen. You find them in `/etc/mosquitto/mosquitto.conf`, and the last two
in `conf.d/scoresheet-acl.conf`:

| Setting | In plain words |
|---|---|
| `listener 8883` | Open this door |
| `certfile`, `keyfile` | The broker's own certificate and private key |
| `cafile` | The CA whose signature counts |
| `require_certificate true` | No certificate, no entry |
| `use_identity_as_username true` | The name in the certificate is the user's name |
| `crlfile` | The list of withdrawn certificates |
| `allow_anonymous true` | On the other doors: you may come in without a name |
| `password_file` | User names with (scrambled) passwords |
| `acl_file` | Who may write what |

`use_identity_as_username` is the bridge between the two worlds: it turns a certificate into a
name, and names are what the rules are about.

## 4. The access rules

The rules are in `/etc/mosquitto/acl.conf`. The authenticator writes this file, so don't edit it:
your changes would be lost. In short, it says:

```
# 1. for everybody, with or without a name
pattern read #
pattern write openpiste/_system/provision/request

# 2. for clients without a name
topic write openpiste/+/apparatus/#
topic write openpiste/+/remote/#
topic write openpiste/+/var/#

# 3. for one name each
user apparatus-07
topic write openpiste/+/apparatus/#

user software-cms
topic write openpiste/+/software/#

user authenticator
topic write openpiste/_system/authenticator/#
```

A topic is an address with parts: `openpiste/7/apparatus/clock` is the clock of the scoring device
on piste 7. `+` stands for any one part and `#` for all the rest. So
`openpiste/+/apparatus/#` means: on any piste, everything of a scoring device.

This gives:

| May write → | `apparatus` | `remote` | `var` | `scoresheet` | `software` | pairing request | pairing answer |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| Scoring device | ✓ | | | | | ✓ | |
| Remote control | | ✓ | | | | ✓ | |
| Video referee | | | ✓ | | | ✓ | |
| Scoresheet | | | | ✓ | | ✓ | |
| Competition software | | | | | ✓ | ✓ | |
| Authenticator | | | | | | ✓ | ✓ |
| **Anonymous** | **✓ (!)** | **✓ (!)** | **✓ (!)** | | | ✓ | |

**The three (!) are block 2 above.** They let devices without a certificate write: the "open"
system of [chapter 7.5](security-explained.md#75-how-strict-somebody-has-to-choose). Whether to have them is a
choice for whoever sets up the broker, but that setting still has to be built: at the moment block 2 is always there. (There are
also two such lines for experimental extensions of the ESP32 scoring device.)

Only a role is checked, not a piste: a paired scoring device could write for another piste. This
is on purpose, because devices are moved between pistes.

### Places prepared in advance

If every new device needed a new rule, the authenticator would have to change the rules during
the competition, as `root`. Instead, the rules for `apparatus-01` to `apparatus-60` are there from
the start: 60 places for each role, and 20 for `var`. Pairing only hands out the next free place.
If they run out, `sudo openpiste-authenticator add-slots apparatus 20` makes more.

After a certificate is withdrawn, its place stays empty for a day. That way no new device gets a
name that the old one may still be using.

## 5. The files

| File | What | Secret? | Who can read it |
|---|---|---|---|
| **`/var/lib/openpiste-authenticator/tls/ca.key`** | **the CA's private key** | **The most secret file of all** | `openpiste-auth` |
| `…/tls/ca.crt` | the CA's certificate | No: every device gets it | everybody who needs it |
| `…/tls/ca.crl` | the withdrawn certificates | No | |
| `…/authenticator.db` | paired devices, codes, tablets' passwords | Yes | `openpiste-auth` |
| `/etc/mosquitto/certs/server.key` | the broker's private key | Yes | `mosquitto` |
| `/etc/mosquitto/acl.conf`, `passwd` | rules and scrambled passwords | Yes | `mosquitto` |
| the CMS's folder: `software-client.key` | the CMS's private key | Yes | the CMS's user |
| the CMS's folder: `server.key` | for the CMS's own `https` page | Yes | the CMS's user |
| in each device | its own private key and certificate | Yes | that device |

`root` can read all of them. The program itself is in `/opt/openpiste-authenticator` and belongs to
`root`: the authenticator can run it, but not change it.

A `.key` is always secret and a `.crt` never is. If you remember one thing: **never e-mail or copy
a `.key` file.** Use the encrypted backup.

## 6. What happens when…

### …a certificate is withdrawn

```mermaid
sequenceDiagram
  actor O as Organiser
  participant A as Authenticator
  participant S as The one script (root)
  participant M as Mosquitto
  O->>A: Revoke apparatus-07
  Note over A: Adds its serial number<br>and signs a new CRL
  A->>S: Install the new CRL
  S->>M: Copies the file, says "read it again"
  Note over M: All other devices<br>stay connected
  M-->>A: done
  A-->>O: Withdrawn
```

From then on, that certificate is refused for every new connection. If the device is connected at
that moment, it stays so. To take its rights at once as well, run
`sudo openpiste-authenticator crl` on the server. That also installs new rules, and other devices
don't notice.

A tablet's password isn't on the CRL. To withdraw one, revoke it on the page and then run
`sudo openpiste-authenticator acl` on the server.

### …the server starts

The authenticator checks its own certificates and connects to Mosquitto. Unless another
authenticator is active there, it immediately installs a new CRL and announces that it is ready. A second one,
for example a restored copy on another machine, waits: two CAs in one competition would be chaos.

### …the server is replaced

The backup holds the CA, the paired devices and the page's password, encrypted with a password you
choose. After restoring it on another machine, that machine *is* the old one for every device: no
new pairing. That is also why a backup and its password together are as sensitive as the server
itself. Keep them apart.

## 7. Looking after it

| When | What |
|---|---|
| After pairing or withdrawing devices | `sudo openpiste-authenticator backup`, and keep the file somewhere else |
| A device is lost, or lent out | Withdraw its certificate on the pairing page |
| Before each season | Check the dates below |
| Suspicion that the CA's key has leaked | A new CA. Every device then has to be paired again |

| Valid for | What | Renewal |
|---|---|---|
| 5 minutes | a pairing code | make a new one |
| 180 days | the CRL | automatic, weekly and at every start |
| 398–400 days | the authenticator's own certificates | automatic |
| 400 days | a device's certificate | pair it again |
| 400 days | the competition software's certificate | `sudo openpiste-authenticator issue-cms`, then restart that software |
| 825 days | the broker's certificate | `sudo openpiste-authenticator server-cert`; restarts the broker |
| 825 days | the CA itself | a new CA, and pair every device again |

To see when the CA expires:

```bash
sudo openssl x509 -enddate -noout -in /var/lib/openpiste-authenticator/tls/ca.crt
```

## 8. When something is refused

| What you see | Most likely |
|---|---|
| One paired device can't connect | Its certificate was withdrawn or has expired. Pair it again |
| **All** paired devices can't connect | The CRL has expired, the server's clock is wrong, or a certificate of the server or the CA has expired (section 7). Try `sudo openpiste-authenticator crl` first |
| A device is connected, but its data doesn't arrive | An access rule: wrong role, or its rights were taken away |
| Pairing: "invalid or expired code" | Older than 5 minutes, already used, or issued for another role |
| A browser warns about the certificate | The CA hasn't been installed on that tablet or computer |

The logs name the device by its place, such as `apparatus-07`; the pairing page shows which device
that is:

```bash
sudo journalctl -u openpiste-authenticator -n 50
sudo tail -n 50 /var/log/mosquitto/mosquitto.log
```
