# Security explained, from the beginning

How OpenPiste makes sure that a score really comes from the scoring device on that piste, and
nobody else can change it. You need no knowledge of security or cryptography to read this.

This is part 1: the problem, the ideas and our choices. Part 2, [The parts and how they fit
together](security-components.md), describes the services, users, files and Mosquitto settings.

1. [The problem](#1-the-problem)
2. [What we protect, and what we don't](#2-what-we-protect-and-what-we-dont)
3. [Four ideas you need](#3-four-ideas-you-need)
4. [From ideas to our solution](#4-from-ideas-to-our-solution)
5. [Pairing: how a device gets its certificate](#5-pairing-how-a-device-gets-its-certificate)
6. [Devices that can't use a certificate](#6-devices-that-cant-use-a-certificate)
7. [Taking access away again](#7-taking-access-away-again)
8. [What if…?](#8-what-if)
9. [What is still open](#9-what-is-still-open)
10. [Words used](#10-words-used)

## 1. The problem

At a competition, everything talks to everything through one central program, the **broker**. It
works like a notice board. The scoring device of piste 7 puts up "piste 7: 5–3"; the competition
software and the screens in the hall read it there. Nobody talks to anybody directly.

That is simple and robust, but a notice board has a weakness: **who checks who is writing on it?**

```mermaid
flowchart LR
  box["Scoring device<br>piste 7"] -- "piste 7: 5–3" --> broker(["Broker<br>the notice board"])
  bad["Somebody's laptop<br>on the same WiFi"] -- "piste 7: 5–15" --> broker
  broker --> cms["Competition software"]
  broker --> screen["Screens in the hall"]
  style bad stroke:#c0392b,stroke-width:3px
```

Without security, both messages look the same. The software can't know that the second one is
false. The WiFi password doesn't solve this: many people know it, and everybody who is on the
network can write.

It needn't be a cheat. A device with a wrong setting, or a test program that somebody forgot to
stop, does the same damage.

## 2. What we protect, and what we don't

Three questions are often mixed up:

| Question | Name | Do we need it? |
|---|---|---|
| Who are you, really? | **Authentication** | Yes |
| Are you allowed to do this? | **Authorisation** | Yes |
| Did anybody change the message on its way? | **Integrity**, or tamper resistance | Yes |
| Can anybody else read it? | **Confidentiality** | No: scores are public |

So our rule is:

> **Everybody may read. Only a known device may write, and only what belongs to its role.**

A screen needs no permission at all. A scoring device may write scores, but can't act as the
competition software. A tablet with the scoresheet can't act as a scoring device.

We also decided how far to go. We assume a network in a sports hall, with an organiser who
physically hands out the devices. We want to stop mistakes, jokers and a motivated cheat with a
laptop. We don't try to stop somebody who can open the server or steal a scoring device
unnoticed: no software can make up for that.

## 3. Four ideas you need

### 3.1 A key pair: signing without giving away your secret

The obvious way to prove who you are is a password. Its weakness: to prove that you know it, you
have to give it to the other side. Whoever listens in or stores it badly can then pretend to be
you.

There is a cleverer way. A device makes two keys that belong together:

- the **private key** never leaves the device;
- the **public key** may be known to everybody.

What is **signed** with the private key can be checked with the public key, but not made with it.
Compare it with a signature on paper: everybody can compare it with the example on your card, but
only you can write it. Unlike one on paper, a digital signature can't be copied to another text:
change one letter, and it no longer matches.

```mermaid
flowchart LR
  priv["Private key<br>only in the device"] --> sign["The device<br>signs"]
  msg["A message"] --> sign
  sign -- "message +<br>signature" --> check{"Do they<br>match?"}
  pub["Public key<br>known to all"] --> check
  check -- yes --> good["Made by this device,<br>and not changed"]
  check -- no --> bad["Refuse"]
```

Such a check proves two things at once: **who** made it, and that **nobody changed** it.

To prove its identity, a device signs something the other side has just made up. An old recording
of an earlier signature is therefore useless.

### 3.2 A certificate: a passport for a public key

One question remains: how do I know that this public key belongs to a scoring device, and not to
the laptop in the stands? It also has a key pair; anybody can make one.

People solve this with passports. The officer at the border doesn't know you, but trusts the
authority that issued your passport, and can see that it is genuine.

A **certificate** is a passport for a public key. It is a small file that says:

| A passport has | A certificate has | For example |
|---|---|---|
| your name | the name of the owner | `apparatus-07` |
| your photo | the owner's public key | |
| a number | a serial number | `1042` |
| an expiry date | an expiry date | 400 days after issue |
| what it may be used for | the same | "to connect as a device" |
| the authority's seal | the **signature** of the issuer | |

A certificate isn't secret. Copying one gains you nothing, because the private key that belongs
to it stays in the device. It is like a stolen passport with somebody else's photo.

### 3.3 The CA: the passport office

The issuer is called a **certificate authority**, or **CA**. It is nothing mysterious: a key pair
of its own, and a certificate that says "this is the CA". With its private key it signs all other
certificates.

It follows that whoever trusts the CA can check every certificate it signed, without a list of
all devices:

```mermaid
flowchart TD
  ca["The CA of this competition"]
  ca -- signs --> server["openpiste.local<br>the broker"]
  ca -- signs --> cms["software-cms<br>the competition software"]
  ca -- signs --> a1["apparatus-01<br>a scoring device"]
  ca -- signs --> a2["apparatus-02<br>a scoring device"]
  ca -- signs --> r1["remote-01<br>a remote control"]
```

It also follows that **the CA's private key is the most important secret of the whole system.**
Whoever has it can make a valid certificate for anything. Most of part 2 is about protecting
that one file.

Websites work the same way: your browser trusts a list of about a hundred commercial CAs. We
don't use those but **our own CA**, one per installation, because

- it works without internet;
- it costs nothing;
- it only opens this one door. A certificate from another club's installation is worth nothing here.

### 3.4 TLS: a sealed tube between two computers

**TLS** is what the padlock in your browser stands for. It sets up a protected connection:
nobody on the way can read what goes through, or change it unnoticed.

When you visit a website, only the website shows a certificate. We use the variant in which
**both sides** do so, called mutual TLS or **mTLS**:

```mermaid
sequenceDiagram
  participant D as Scoring device
  participant B as Broker
  D->>B: Hello, I want to connect
  B->>D: My certificate: "openpiste.local", and a signature made just now
  Note over D: Signed by my CA?<br>Then this is the real broker.
  D->>B: My certificate: "apparatus-07", and a signature made just now
  Note over B: Signed by my CA? Not expired?<br>Not withdrawn? Then welcome.
  Note over D,B: From here on everything is protected
  D->>B: Piste 7: 5–3
```

That the *device* checks the *broker* is just as important. Otherwise anybody could set up a
false broker and collect or invent scores.

We don't sign each score separately. The device proves who it is once, when it connects. After
that the sealed tube guarantees that everything in it comes from that device, unchanged.

## 4. From ideas to our solution

| The problem | Our choice | Why |
|---|---|---|
| Who may write? | A certificate for each device | Nothing to type or remember, and no password that can leak |
| Who issues certificates? | Our own CA, in a separate program: the **authenticator** | Works without internet, and with any competition software |
| Changed on the way? | TLS | The standard for this; every platform has it |
| Who may write what? | Rules in the broker, for each name | Every message passes there, so nobody can get around it |
| How does a new device get in? | **Pairing** with a six-digit code | The organiser decides, and needs no technical knowledge |
| A device lost or stolen? | A list of withdrawn certificates | One device out, the others notice nothing |
| Web pages can't use our certificates | A user name and password in a QR code | See [section 6](#6-devices-that-cant-use-a-certificate) |

Note the division of work. The **authenticator** issues passports and writes the rules. The
**broker** stands at the door and applies them, for every connection and every message. The
authenticator doesn't see the scores pass, and when it is switched off, the competition simply
continues; only pairing has to wait.

We invented no cryptography of our own. Everything uses established standards and libraries: TLS,
X.509 certificates, and ECDSA P-256 signatures.

## 5. Pairing: how a device gets its certificate

A new device has nothing: no certificate, and it doesn't know the CA. The organiser vouches for it,
by standing next to it and typing a code.

```mermaid
sequenceDiagram
  actor O as Organiser
  participant D as New device
  participant B as Broker
  participant A as Authenticator
  O->>A: I want to pair a scoring device
  A->>O: Code 482913, valid for 5 minutes
  O->>D: Types 482913
  Note over D: Makes a new key pair.<br>The private key stays here.
  D->>B: Request: code + public key
  B->>A: passes it on
  Note over A: Code correct and unused?<br>Then sign a certificate.
  A->>B: Certificate "apparatus-07" + the CA's certificate
  B->>D: passes it on
  D->>B: Connects again, now with its certificate
```

The device asks through the same broker that it will use later. It has no certificate yet, so
that request is a message that the broker accepts from everybody.

Some details that look odd at first:

- **Everybody on the network can read the request and the answer.** That is fine: they hold a
  public key and a certificate, and neither is secret. The code can be read too, but it works only
  once, and by then it has been used.
- **The organiser gets the code first and then types it into the device,** never the other way
  round. If the device showed a code, somebody else could use it before the organiser accepts it.
- **Guessing doesn't work.** After ten wrong codes, all open codes are cancelled.
- **If a used code comes in again** from another device, the organiser gets a warning: somebody
  else knew the code. Perhaps the wrong device was let in, and the certificate can be withdrawn.
- **The very first contact is the weak moment.** The device doesn't know the CA yet, so it can't
  check that it is talking to the real broker. For this, the CA has a **fingerprint**: a short
  number calculated from its certificate. The pairing page shows it, and so does the device. If the
  two are the same, the device has the right CA.

## 6. Devices that can't use a certificate

The electronic scoresheet is a web page on a tablet or phone. Web pages have no practical way to
use our certificates, so these devices get a **user name and a long random password**.

- Each tablet has its own, so one can be withdrawn without affecting the others.
- The organiser shows a QR code and the tablet scans it. Nobody has to type anything, and the
  password isn't sent over the network to get there.
- The connection is TLS here as well, so the password can't be read on its way to the broker.
  For this, the tablet has to trust our CA: that is why it is installed there once.

It is less strong than a certificate. A photo of the QR code is a working key, until that user name
is withdrawn. So close the QR code as soon as it has been scanned, and lock the tablet when it
isn't in use.

In the specification, certificates are called **Tier A** and passwords **Tier B**.

## 7. Taking access away again

A certificate stays valid until its expiry date, like a passport. If a device is lost, we can't
get it back. So the CA keeps a list of the serial numbers that no longer count: the
**certificate revocation list**, or **CRL**. The broker looks at it for every new connection.

The list is signed by the CA too, and has its own expiry date. That is deliberate: otherwise
somebody could keep giving the broker an old list. The consequence is unexpected:

> **When the list itself has expired, the broker refuses every device,** including the good ones.

That is why the authenticator makes a new list at every start and every week. A list is valid for
180 days, so the server can stay in a cupboard for months. When it starts again, the authenticator
makes a new one right away.

Withdrawing a certificate stops **new** connections. A device that is connected at that moment
stays connected; part 2 explains how to take away its rights immediately.

For all these dates, the server's clock has to be right. A clock that is a year wrong makes valid
certificates look expired.

## 8. What if…?

| Somebody… | What happens |
|---|---|
| reads along on the WiFi | They see scores, which are public. No keys, as those are never sent |
| copies a certificate from the network | Useless without the private key |
| changes a message on its way, over TLS | It is noticed, and the connection is closed |
| makes their own CA and certificates | The broker refuses them: not signed by our CA |
| sets up a false broker | A paired device refuses it: no certificate from our CA |
| tries out pairing codes | After ten wrong ones, all open codes are cancelled |
| lets a paired remote control send scores as a scoring device | The broker ignores them: wrong role |
| pretends to be the competition software | The broker ignores it: only that one certificate may do so |
| steals a paired scoring device | They can use it until you withdraw its certificate, so do that at once. The key in its memory can be read with the right tools |
| breaks into the server, or steals it | They have the CA's key and can do everything. Start again with a new CA and pair every device again |
| steals the backup file | It is encrypted. Without its password it is of no use |
| disturbs the WiFi signal | Nothing in this document helps against that. Use a cable where you can |
| sends as a scoring device **without any certificate** | **Today this still works.** See the next section |

## 9. What is still open

A security document that only lists strong points can't be trusted. This is what we know:

1. **Writing without a certificate is still allowed for three roles.** Clients without credentials
   can still write as scoring device, remote control and video referee, so that devices that were
   never paired keep working. As long as this is so, the laptop of section 1 can still send a false
   score, and so can a device whose certificate was withdrawn. Pairing protects the *connection* of
   a device, but doesn't yet keep others out. **Only the competition software and the scoresheet
   are really protected at the moment.** The solution is to remove three lines from the broker's
   rules, once all devices are paired. The specification already requires it.
2. **The current ESP32 scoring device doesn't check the broker's name,** only that its certificate
   comes from our CA.
3. **Some certificates aren't renewed automatically:** those of the devices and the competition
   software (400 days), of the broker (825 days) and of the CA itself (825 days). When the CA
   expires, every device has to be paired again. At the moment there is no warning in advance.
4. **The first contact** relies on the organiser comparing the fingerprint, and most people won't.
5. **A stolen scoring device gives up its key** to somebody with the right tools, because its memory
   isn't encrypted. The damage stays limited to that one device.

## 10. Words used

| Word | Meaning |
|---|---|
| ACL | Access control list: the broker's rules about who may write what |
| Authentication | Proving who you are |
| Authorisation | Being allowed to do something |
| Broker | The central program that passes on all messages; ours is Mosquitto |
| CA | Certificate authority: signs the certificates |
| Certificate | A public key with a name, signed by a CA |
| CMS | The competition management software |
| CN | Common name: the name in a certificate, such as `apparatus-07` |
| CRL | Certificate revocation list: the certificates that no longer count |
| CSR | Certificate signing request: a device's application for a certificate |
| Fingerprint | A short number that identifies one certificate |
| MQTT | The language in which devices and broker talk |
| mTLS | TLS in which both sides show a certificate |
| Pairing, provisioning | Giving a new device its certificate or password |
| Private / public key | Two keys that belong together: one signs, the other checks |
| Revoke | Withdraw a certificate or password |
| Role | The kind of device: `apparatus`, `remote`, `var`, `scoresheet`, `software` |
| TLS | The protected connection, as in `https` |
| Topic | The address of a message, such as `openpiste/7/apparatus/clock` |

The formal rules are in [OpenPiste/protocols](https://github.com/OpenPiste/protocols),
`docs/deployment.md`.
