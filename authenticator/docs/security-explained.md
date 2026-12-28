# Security explained, from the beginning

How OpenPiste makes sure that a score really comes from the scoring device on that piste, and that
nobody has changed it. You need no knowledge of security or cryptography to read this.

Every chapter starts with a situation in the hall and the problem it causes. Then comes what we need
to solve it, and only at the end the technique and its name.

This is part 1. Part 2, [The parts and how they fit together](security-components.md), describes the
services, users, files and settings on the server.

1. [Who talks to whom at a competition](#1-who-talks-to-whom-at-a-competition)
2. [What can go wrong](#2-what-can-go-wrong)
3. [Four questions](#3-four-questions)
4. [Who are you? Proving it without giving away a secret](#4-who-are-you-proving-it-without-giving-away-a-secret)
5. [Why should I believe that name? Certificates](#5-why-should-i-believe-that-name-certificates)
6. [Did anybody change it on the way? A protected connection](#6-did-anybody-change-it-on-the-way-a-protected-connection)
7. [Are you allowed to do this? Roles](#7-are-you-allowed-to-do-this-roles)
8. [How does a new device get in? Pairing](#8-how-does-a-new-device-get-in-pairing)
9. [And the referee's phone?](#9-and-the-referees-phone)
10. [A device is lost. Now what?](#10-a-device-is-lost-now-what)
11. [Everything together: one touch on piste 7](#11-everything-together-one-touch-on-piste-7)
12. [What if…?](#12-what-if)
13. [What is still open](#13-what-is-still-open)
14. [Words used](#14-words-used)

## 1. Who talks to whom at a competition

A semi-final on piste 7. A fencer scores a touch, and the scoring device now shows 5–3. Several
others need to know that:

- the **competition software**, which keeps the results;
- the **referee's phone**, with the electronic scoresheet;
- the **screen** in the hall, for the public.

Information also goes the other way: the competition software tells the scoring device which two
fencers are next.

The scoring device could send its score to each of them separately. But then it would have to know
which phones and screens there are today, and what to do if one is switched off. With twenty pistes
that becomes a tangle.

So there is one central meeting point, a program called the **broker**. It works like a notice board:

- the scoring device puts up a note: "piste 7, score: 5–3";
- whoever is interested in piste 7 gets a copy at once.

```mermaid
flowchart LR
  box["Scoring device<br>on piste 7"] -- "piste 7,<br>score: 5–3" --> broker(["Broker<br>the notice board"])
  broker --> cms["Competition<br>software"]
  broker --> phone["Referee's phone"]
  broker --> screen["Screen in the hall"]
```

The scoring device doesn't need to know who is reading. A screen can be added or fail without
anybody else noticing. That makes the system simple and robust.

All these devices reach the broker over the **network** of the hall: by cable, and mostly by WiFi.

## 2. What can go wrong

The notice board has the same weakness as a real one in a corridor.

**Anybody who is in the corridor can put up a note.** In our case the corridor is the network. Who is
on it? The scoring devices, but also the referees' phones and the organisers' laptops. The WiFi
password has been given to dozens of people, and one of them passes it on to a friend. So you have to
assume that there are devices on the network that nobody has checked.

**The note doesn't say who wrote it.** It says "piste 7, score: 5–3". That it is *about* piste 7
doesn't prove that it *comes from* the scoring device on piste 7. Whoever writes the note fills in that
"piste 7".

**The readers believe what it says.** The competition software sees a score for piste 7 and records it.
It has no way of seeing the difference.

Now somebody sits in the stands with a laptop, connected to the same WiFi. Programs that can put up a
note are free, and how our notes look is no secret: OpenPiste is an open standard. That laptop puts up
"piste 7, score: 5–15":

```mermaid
flowchart LR
  box["Scoring device<br>on piste 7"] -- "piste 7,<br>score: 5–3" --> broker(["Broker"])
  bad["A laptop in the stands,<br>on the same WiFi"] -- "piste 7,<br>score: 5–15" --> broker
  broker -- "both notes, and no way<br>to tell them apart" --> cms["Competition<br>software"]
  style bad stroke:#c0392b,stroke-width:3px
```

Why would anybody do that? There are three kinds of cases, and the first is the most common:

| Who | For example |
|---|---|
| **By mistake** | A scoring device from yesterday's event is still set to piste 7. A developer's test program is still running |
| **For fun** | A bored teenager who has discovered that the screen in the hall can be changed |
| **To cheat** | Somebody who wants a different result |

The *root* of all three is the same: **the broker accepts a note from anybody, and nobody can see who
really wrote it.** That is what we have to solve.

## 3. Four questions

"Security" is a vague word. It helps to split it into four questions. For each one we look at what it
means in the hall, and whether we need it.

### Who are you, really?

| Somebody says | We want to know |
|---|---|
| "I am the scoring device on piste 7" | Is it one of our scoring devices, or that laptop? |
| "I am the competition software" | Is it really? Scoring devices do what this one tells them |
| "I am the phone of the referee on piste 7" | Did the organiser hand out this scoresheet? |

**Needed: yes.** Without an answer to this question, all the others are pointless. The official word is
**authentication**.

Note that this is about *devices*, not people. We know that it is the phone that was given to the
referee, not who is holding it.

### Are you allowed to do this?

Knowing who somebody is isn't enough. The referee's phone is a genuine, known device, but that doesn't
mean it may do everything:

| Who | Wants to | Allowed? |
|---|---|---|
| Scoring device | send the score of a bout | Yes, that is its job |
| Scoring device | tell which fencers are next | No, the competition software decides that |
| Referee's phone | record the reason for a card | Yes |
| Referee's phone | act as the scoring device and send a touch | No |
| Competition software | tell which fencers are next | Yes |
| Screen in the hall | read all scores | Yes |
| Screen in the hall | send a score | No, it only has to show them |

**Needed: yes.** It also limits the damage: a phone with a fault, or one that has been stolen, can't
invent touches. The official word is **authorisation**.

### Did anybody change it on the way?

Between the scoring device and the broker, a message passes through equipment that isn't ours, such as
the WiFi of the hall. Somebody with the right knowledge can place their own computer in between.

| The device sends | Arrives as | Noticed? |
|---|---|---|
| "piste 7, score: 5–3" | "piste 7, score: 5–3" | nothing wrong |
| "piste 7, score: 5–3" | "piste 7, score: 5–4" | this must be noticed |

**Needed: yes.** Otherwise it is useless to know that the scoring device is genuine: its score could
still be false. The official word is **integrity**; you also read *tamper resistance*.

### Can anybody else read it?

| Information | Is it bad if others see it? |
|---|---|
| The score on piste 7 | No, it is on the screen in the hall |
| Who fences whom, and when | No, it is on the wall |
| A yellow card | No, everybody saw it |
| The password of a referee's phone | **Yes:** whoever knows it can act as that phone |

**For the scores: no.** This makes things much simpler: a screen or a spectator's app may read along
without asking permission. **For passwords and keys: yes,** and we never put those on the notice board.
The official word is **confidentiality**.

### What we want, in one sentence

> **Everybody may read. Only a known device may write, and only what belongs to its role.**

### How far do we go?

A bank vault doesn't make sense for a sports hall. We assume that an organiser is present, who
physically hands out the devices, and that the server isn't left where anybody can take it. We want to
stop the mistake, the joker, and also somebody who comes with a laptop to cheat. We don't try to stop
somebody who takes a scoring device apart unnoticed. No software can prevent that.

## 4. Who are you? Proving it without giving away a secret

**The situation.** A device connects to the broker and says "I am a scoring device of this
competition". The broker can't see it. It needs proof.

**The obvious solution: a password.** The device sends a secret word, and the broker checks it. Its
weakness is that *you have to give your secret away to prove that you know it*:

- somebody who listens in on the way can use it from then on;
- the broker has to keep something to compare it with, and that can be stolen;
- somebody who sets up a false broker simply receives all passwords.

**What we would like** is a proof that is only good for one time. Compare it with a signature on paper.
If I doubt whether you are you, I write down something I have just made up, "Tuesday, green, 4711",
and ask you to sign it. I compare that with your signature on your card. You have proved who you are,
and all I have is a signed piece of paper that is of no use for the next time.

**That exists for computers,** and it is called a **digital signature**. It works in the same way:

```mermaid
sequenceDiagram
  participant D as Scoring device
  participant B as Broker
  D->>B: I am apparatus-07
  B->>D: Then sign this, which I have just made up: "green 4711"
  Note over D: signs it with something<br>that only this device has
  D->>B: Here is my signature under "green 4711"
  Note over B: Compares it with the example<br>of apparatus-07: correct!
```

Somebody who has recorded this conversation gains nothing. The next time, the broker makes up something
else.

**How can a computer sign?** For this, a device makes two very large numbers that belong together, a
**key pair**:

| | Comparable with | Who has it | What it can do |
|---|---|---|---|
| **Private key** | your hand, which makes the signature | only the device. It never leaves it | sign |
| **Public key** | the example signature on your card | anybody may have it | check a signature, but not make one |

The mathematics behind it makes sure that you can't calculate the private key from the public key. You
don't need to know more about it than that.

A digital signature is better than one on paper in one respect: it belongs to exactly that text. If one
letter of the text changes, the signature no longer matches.

**For us this means:** each scoring device has its own private key, and its secret never travels over
the network. Not even the organiser or the server knows it.

## 5. Why should I believe that name? Certificates

**The situation.** The broker can now check that a device has the private key that goes with a certain
public key. But whose public key is it? The laptop in the stands can make a key pair too, and say:
"I am apparatus-07, and here is my public key."

**A possible solution: a list.** The broker could keep a list of all devices and their public keys.
Then somebody has to update it on the server for every new device. And the list only helps the broker:
how does a scoring device know that it is talking to the real broker?

**What we would like** is what a border officer has. That officer has never seen you and has no list of
all citizens. But you show a passport, and the officer trusts the office that issued it. It connects
your name with your photo, and a genuine one is hard to forge.

**That exists for public keys,** and it is called a **certificate**. It is a small file:

| A passport has | A certificate has | For example |
|---|---|---|
| your name | the name of the device | `apparatus-07` |
| your photo, to check that it is you | its public key, to check that it is the one | a very large number |
| a number | a serial number | `1042` |
| an expiry date | an expiry date | 400 days after issue |
| what it is for | what it is for | "to connect as a device" |
| the seal of the passport office | the signature of the issuer | |

The laptop can *copy* the certificate of apparatus-07; it isn't secret. But that is like holding
somebody else's passport: the photo doesn't match. The broker asks for a signature, and without the
private key of apparatus-07 the laptop can't make it.

**Who is our passport office?** It is called a **certificate authority**, or **CA**. It is less grand
than it sounds: a key pair of its own, with which it signs the certificates of all others. For us, a
program on the server does this: the **authenticator**.

```mermaid
flowchart TD
  ca["The CA of this competition"]
  ca -- signs --> server["openpiste.local<br>the broker"]
  ca -- signs --> cms["software-cms<br>the competition software"]
  ca -- signs --> a1["apparatus-07<br>a scoring device"]
  ca -- signs --> r1["remote-01<br>a remote control"]
```

Everybody only has to know one thing: the public key of the CA. With that they can check every
certificate, also of a device they have never seen. That works in both directions:

- the **broker** sees that apparatus-07 is one of ours;
- the **scoring device** sees that this is our broker, and not a false one that somebody has set up.

The laptop can play passport office too and sign its own certificate. But nobody here trusts that
office, so its certificates are refused.

**Our own CA.** Websites use the same technique, with commercial CAs that your browser knows. We make
our own, one for each installation, because it works without internet, costs nothing, and only opens
this one door: a device from another club's installation can't get in here.

**The weak spot** is clear from the comparison: whoever steals the passport office's seal can make any
passport they like. **The private key of the CA is the most important secret in the whole system.** Much
of part 2 is about protecting that one file.

## 6. Did anybody change it on the way? A protected connection

**The situation.** Scoring device apparatus-07 has proved who it is and is connected. Now it sends
"piste 7, score: 5–3". On the way to the broker, somebody changes the 3 into a 4. Or waits until the
device has proved its identity, and then takes over the connection.

**What we would like** is a closed tube between the device and the broker, which you can only enter with
your passport. What goes in at one end comes out at the other, and if somebody drills a hole in it,
both ends notice.

**That exists, and you use it every day:** it is the padlock in your browser. The technique is called
**TLS**. When the connection is made, both sides agree on a secret that only they know and that is
only valid for this connection. With it, every message is encrypted and gets a check value. If somebody
changes something on the way, the check value is no longer correct and the connection is closed.

On a website, only the website shows its certificate; it doesn't know who you are. We use the variant
in which **both** do so:

```mermaid
sequenceDiagram
  participant D as Scoring device
  participant B as Broker
  D->>B: I want to connect
  B->>D: My certificate: openpiste.local, with proof that it is mine
  Note over D: Signed by our CA?<br>Then this is the real broker
  D->>B: My certificate: apparatus-07, with proof that it is mine
  Note over B: Signed by our CA? Not expired?<br>Not withdrawn? Then come in
  Note over D,B: The tube is closed
  D->>B: piste 7, score: 5–3
  D->>B: piste 7, score: 6–3
```

**For us this means:** the device proves its identity once, when it connects. After that it doesn't
have to sign every score: whatever comes out of this tube was put in by apparatus-07, and hasn't been
changed.

It also means that nobody on the way can read what goes through. We don't need that for the scores, but
we do for passwords (chapter 9).

## 7. Are you allowed to do this? Roles

**The situation.** The referee's phone is connected, and the broker knows for sure which one it is. Now it
sends a touch for piste 7, as if it were the scoring device. Perhaps through a fault in the app, perhaps
because somebody has tampered with it.

**What we would like** is a doorman who not only checks your passport, but also knows what you came to do:
a caterer may enter the kitchen, but not the treasurer's office.

**The solution** is a list of rules in the broker. Every note on the notice board has an address that says
from what kind of device it comes:

```
openpiste / 7 / apparatus / score
            |   |           |
            |   |           what it is about
            |   the role: what kind of device writes it
            the piste
```

For each name, the broker knows which role belongs to it:

| Name | Role | May only write under |
|---|---|---|
| `apparatus-07` | scoring device | `openpiste / any piste / apparatus / …` |
| `remote-01` | remote control | `openpiste / any piste / remote / …` |
| the referee's phone | scoresheet | `openpiste / any piste / scoresheet / …` |
| `software-cms` | competition software | `openpiste / any piste / software / …` |

If the phone tries to write a score under `apparatus`, the broker throws the note away. No reader ever
sees it.

**Why in the broker,** and not in the competition software? Because every message passes there, also
those to the screens. Nobody can go around it, and other software doesn't have to repeat the check.

**Why "any piste"?** Because scoring devices are moved during the day. If apparatus-07 only worked on
piste 7, you couldn't replace a broken one quickly.

## 8. How does a new device get in? Pairing

**The situation.** You unpack a new scoring device. It has no certificate, and doesn't know our CA. The
authenticator can give it one, but how does it know that this request comes from your new device and not
from the laptop in the stands? Everything we have so far depends on a certificate, and it has none.

**What we need** is somebody who can vouch for it. That is the organiser, who is standing in front of it.
A person sees what no computer can: this is really our device.

**The solution** is a code that connects the two. The organiser gets it from the authenticator and types
it into the device. Only the device in front of the organiser then knows the code. This is called
**pairing**, as you may know it from Bluetooth headphones.

```mermaid
sequenceDiagram
  actor O as Organiser
  participant D as New scoring device
  participant A as Authenticator
  O->>A: I want to add a scoring device
  A->>O: Use code 482913, within 5 minutes
  O->>D: types 482913
  Note over D: makes a key pair.<br>The private key stays here
  D->>A: Code 482913, and this is my public key
  Note over A: The code is right:<br>makes a certificate
  A->>D: Your certificate: apparatus-07,<br>and the public key of our CA
  Note over D: From now on it connects<br>with its certificate
```

The messages between the device and the authenticator also go over the notice board; the drawing leaves
that out. This raises some questions:

**Can't the laptop read along?** Yes, but it doesn't help. It sees a public key and a certificate, and
neither is secret. It also sees the code, but that works only once, and it has just been used.

**Can't it guess the code?** It has five minutes and a million possibilities, and after ten wrong
attempts all open codes are cancelled.

**What if it is faster than my device?** Somebody who reads the code on the network and uses it first
would get the certificate. The real device is then refused, and the organiser gets a warning that the
code was used twice, and can withdraw that certificate.

**Why does the device itself not show a code?** That seems easier: the device shows a code, and the
organiser confirms it. But then the code is visible to everybody *before* it has been approved, and
somebody else could use it.

**How does the device know that this is the real authenticator?** At that moment it doesn't: this is the
only weak moment. To check it, the pairing page shows a short number that belongs to our CA, its
**fingerprint**. The scoring device shows the number of the CA it received. If the two are the same, all is
well.

## 9. And the referee's phone?

**The situation.** The electronic scoresheet is a web page on a phone or tablet. We would like to give it
a certificate too, but a web page has no practical way of using one. That is a restriction of browsers,
not of ours.

**The solution** is the second best: each phone gets its own user name and a long random password. We saw
three weaknesses of passwords in chapter 4. This is what we do about them:

| Weakness | What we do |
|---|---|
| Somebody listens in | The password only goes through a closed TLS tube |
| It is stolen from the server | Only the authenticator and administrators can read it there; the broker keeps a scrambled version |
| A false broker receives it | The phone first checks the certificate of the broker. For that, our CA is installed on the phone once |

**Pairing** is done with a QR code on the organiser's screen, which the phone scans. So nobody has to
type a long password, and it doesn't travel over the network.

**What remains:** somebody who takes a photo of that QR code has a working password. So close it as soon
as it has been scanned, and lock the phone when it isn't used. Because every phone has its own password,
you can always withdraw one without affecting the others. And even with that password, somebody can only
write on scoresheets and never invent a touch: that is what the roles of chapter 7 are for.

The specification calls devices with a certificate **Tier A** and those with a password **Tier B**.

## 10. A device is lost. Now what?

**The situation.** After the competition a scoring device is missing. Whoever has it also has a valid
certificate, and can take part in your next competition. You can't get it back, and the certificate is
valid for months.

**What we need** is what border officers have too: a list of passports that no longer count, although
they look fine.

**The solution** is the **certificate revocation list**, or **CRL**: a list of serial numbers. On the
pairing page you click "Revoke" next to the lost device. The authenticator adds its number to the list and
gives the new list to the broker. The broker looks at it every time a device connects. Only that one
device is refused; the others don't notice anything.

Two things about it can surprise you.

**The list itself has an expiry date.** Suppose somebody manages to give the broker last year's list: the
lost device would be welcome again. So a list has a limited life, 180 days. The authenticator makes a
new one every week, and every time it starts. The other side of this is:

> If the list has expired, the broker refuses **every** device with a certificate, also the good ones.
> It can no longer be sure about any of them.

So if one day nothing can connect, think of this. It happens when the authenticator hasn't been able to
make a new list for half a year.

**A device that is connected at that moment stays connected.** The passport is checked at the door, not
inside. Part 2 explains how to take away its rights immediately.

All these dates also mean that the clock of the server has to be right. If it is a year wrong, good
certificates look expired.

## 11. Everything together: one touch on piste 7

We go back to the semi-final. This is what happens, with the chapter that explains it:

1. **In the morning** the scoring device is switched on. It connects to the broker. Each shows its
   certificate and proves that it is theirs (4, 5).
2. The broker looks at the list: apparatus-07 hasn't been withdrawn (10).
3. The tube between them is closed (6).
4. **The touch.** The scoring device puts up a note: `openpiste/7/apparatus/score`, 6–3.
5. The broker looks at the rules: apparatus-07 is a scoring device, so it may write under `apparatus` (7).
6. The competition software, the referee's phone and the screen get the new score.

And the others?

- **The laptop in the stands** connects without a certificate, and writes a score as if it were the
  competition software. The broker throws it away: only `software-cms` may do that. *(If it acts as a
  scoring device, this doesn't work yet. See chapter 13.)*
- **The authenticator** has nothing to do in all this. It has made the passports and the rules, and the
  broker applies them. If it is switched off, the competition simply continues; only pairing and
  withdrawing have to wait.

| The question | Our answer | Technique |
|---|---|---|
| Who are you? | Every device has its own key and certificate | Key pair, certificate, CA |
| Are you allowed to do this? | Rules for each role, in the broker | Access control list (ACL) |
| Changed on the way? | A closed tube between device and broker | TLS |
| Can others read it? | Yes, except passwords and keys | TLS for the password |
| How do you get in? | The organiser vouches for you with a code | Pairing |
| How do you get out? | A list of certificates that no longer count | CRL |

We didn't invent any of these techniques. They are established standards, also used by banks and
websites. We chose them because inventing your own security almost always goes wrong.

## 12. What if…?

| Somebody… | What happens |
|---|---|
| reads along on the WiFi | They see scores, which are public. No private keys: those are never sent |
| copies the certificate of apparatus-07 | Useless without its private key |
| changes a score on its way from a paired device | It is noticed, and the connection is closed |
| makes their own CA and certificates | The broker refuses them |
| sets up a false broker | A paired device refuses it |
| tries out pairing codes | After ten wrong ones, all open codes are cancelled |
| uses a remote control to send scores as a scoring device | The broker throws them away: wrong role |
| pretends to be the competition software | The broker throws it away: only that one certificate may do so |
| photographs a referee's QR code | They can write on scoresheets until you withdraw that password |
| steals a paired scoring device | They can use it until you withdraw its certificate, so do that at once |
| steals the server | They have the key of the CA, and can do everything. Make a new CA and pair every device again |
| steals a backup of the authenticator | It is encrypted. Without its password it is of no use |
| disturbs the WiFi signal | Nothing in this document helps against that. Use a cable where you can |
| acts as a scoring device **without any certificate** | **Today that still works.** See the next chapter |

## 13. What is still open

If a document about security only lists strong points, don't trust it. This is what we know:

1. **Unpaired devices may still write in three roles:** scoring device, remote control and video
   referee. We left this open so that devices which have never been paired keep working. As long as it is
   open, the laptop of chapter 2 can still send a false score, by simply not showing any certificate. The
   same goes for a device that you have withdrawn. **Only the competition software and the scoresheet
   are really protected at the moment.** To solve it, the broker has to refuse these three roles without
   a certificate. That is possible once all devices are paired, and the specification already asks for it.
2. **The current ESP32 scoring device doesn't check the name of the broker,** only that its certificate
   comes from our CA.
3. **Some certificates have to be renewed by hand:** those of the devices and of the competition software
   (after 400 days), of the broker (825 days) and of the CA itself (825 days). When the CA expires, every
   device has to be paired again. There is no warning in advance yet.
4. **The first contact** depends on the organiser comparing the fingerprint, and most people won't.
5. **The private key can be read from a stolen scoring device** with the right tools, because its memory
   isn't encrypted. The damage is limited to that one device, and withdrawing its certificate ends it.

## 14. Words used

| Word | Meaning | Chapter |
|---|---|:---:|
| ACL | Access control list: the broker's rules about who may write what | 7 |
| Authentication | Proving who you are | 3 |
| Authenticator | Our program that holds the CA, pairs devices and writes the rules | 5 |
| Authorisation | Being allowed to do something | 3 |
| Broker | The notice board: passes on all messages. Ours is a program called Mosquitto | 1 |
| CA | Certificate authority: the passport office | 5 |
| Certificate | The passport of a device: its name and public key, signed by the CA | 5 |
| CMS | The competition management software | 1 |
| Confidentiality | Others can't read it | 3 |
| CRL | Certificate revocation list: the certificates that no longer count | 10 |
| CSR | Certificate signing request: a device's application for a certificate | 8 |
| Fingerprint | A short number that identifies one certificate | 8 |
| Integrity | Nobody has changed it | 3 |
| MQTT | The language in which devices and broker talk | 1 |
| mTLS | TLS in which both sides show a certificate | 6 |
| Pairing, provisioning | Giving a new device its certificate or password | 8 |
| Private / public key | Two numbers that belong together: one signs, the other checks | 4 |
| Revoke | Withdraw a certificate or password | 10 |
| Role | The kind of device: `apparatus`, `remote`, `var` (video referee), `scoresheet`, `software` | 7 |
| TLS | The closed tube, as in `https` | 6 |
| Topic | The address of a message, such as `openpiste/7/apparatus/score` | 7 |

The formal rules are in [OpenPiste/protocols](https://github.com/OpenPiste/protocols),
`docs/deployment.md`.
