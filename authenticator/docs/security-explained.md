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
5. [Why should I believe that name?](#5-why-should-i-believe-that-name)
6. [Did anybody change it on the way?](#6-did-anybody-change-it-on-the-way)
7. [Are you allowed to do this?](#7-are-you-allowed-to-do-this)
8. [How does a new device get in?](#8-how-does-a-new-device-get-in)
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

Information also goes the other way. The competition software tells the scoring device which two
fencers are next, and a **remote control** can start and stop its clock.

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

The broker runs on a computer that we call the **server**. Often that is the same computer as the one with
the competition software, for example a small Raspberry Pi. All devices reach it over the **network** of the
hall: by cable, and mostly by WiFi.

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

The word "security" is vague. The root problem of chapter 2 is really four different questions, and
each has its own solution. In 3.1 to 3.4 we only look at what each question means in the hall. In 3.5 we
decide which of them we have to solve.

### 3.1 Who are you, really?

Everybody on the network can say anything about themselves:

| Somebody says | But it could also be |
|---|---|
| "I am the scoring device on piste 7" | the laptop in the stands |
| "I am the competition software" | a test program that is still running |
| "I am the scoresheet of the referee on piste 7" | the phone of a spectator |

If we can't tell the difference, a false score counts just as much as a real one.

Note that this is about *devices*, not people. We want to know that it is the phone that was given to the
referee. Who is holding it, we can't see.

The official word for finding out who somebody really is, is **authentication**.

### 3.2 Are you allowed to do this?

Suppose we know for sure who everybody is. The referee's phone is then a genuine, known device. But that
doesn't mean it may do everything:

| Who | Wants to | Should that be possible? |
|---|---|---|
| Scoring device | send the score of a bout | Yes, that is its job |
| Scoring device | tell which fencers are next | No, the competition software decides that |
| Referee's phone | record the reason for a card | Yes |
| Referee's phone | act as the scoring device and send a touch | No |
| Screen in the hall | show all scores | Yes |
| Screen in the hall | send a score | No, it only has to show them |

If every known device may do everything, one phone with a fault, or one stolen phone, can invent touches
on every piste.

The official word for deciding what somebody may do is **authorisation**.

### 3.3 Did anybody change it on the way?

Suppose the score really was sent by the scoring device. On its way to the broker, it passes through
equipment such as the WiFi of the hall, which often isn't ours. Somebody with the right knowledge can
place their own computer in between:

| The device sends | The broker receives | |
|---|---|---|
| "piste 7, score: 5–3" | "piste 7, score: 5–3" | nothing wrong |
| "piste 7, score: 5–3" | "piste 7, score: 5–4" | changed on the way |

The sender is genuine and was allowed to send it, and still the score is false.

The official word for "nobody has changed it" is **integrity** (aka tamper resistance).

### 3.4 Can anybody else read it?

What passes over the network can also be read along the way. How bad that is depends on what it is:

| Information | Is it bad if others see it? |
|---|---|
| The score on piste 7 | No, it is on the screen in the hall |
| Who fences whom, and when | No, it is on the wall |
| A yellow card | No, everybody saw it |
| A password | **Yes:** whoever knows it can use it |

The official word for "others can't read it" is **confidentiality**.

### 3.5 Which of these do we have to solve?

Every protection has a price. The organiser has more work before the competition, and there is more that
can go wrong on the day itself. A lock that nobody needs is only in the way. So we only want the
protection that a competition really needs:

| Question | Do we have to solve it? | Why |
|---|---|---|
| Who are you? | **Yes** | Otherwise anybody can send a score. The other questions also depend on it |
| Are you allowed to do this? | **Yes** | Otherwise one bad device can do damage everywhere |
| Changed on the way? | **Yes** | Otherwise even the score of a genuine device can be false |
| Can others read it? | **Only for secrets,** such as a password | The scores are public anyway |

The last line makes things much simpler: a screen, or a spectator's app, may read along without asking
permission. In one sentence:

> **Everybody may read. Only a known device may write, and only what belongs to its task, and messages can never be modified / tampered with.**

### 3.6 How far do we go?

A sports hall doesn't need the security of a bank. We assume that an organiser is present, who hands out the
devices in person, and that the server (containing the secrets and authorisations) isn't left where anybody can take it.

We want to stop the mistake, the joker, and also somebody who comes with a laptop to cheat. We don't try
to stop somebody who takes a scoring device apart unnoticed. No software can prevent that.

The next chapters solve the questions one by one: 3.1 in chapters 4 and 5, 3.3 in chapter 6, and 3.2 in
chapter 7.

## 4. Who are you? Proving it without giving away a secret

A device connects to the broker and says: "I am scoring device number 7", or `apparatus-07`, as we call it.
The broker can't see it. How can the device prove it?

### 4.1 First idea: a password

We give the device a secret word. It sends that word to the broker, and the broker checks whether it is
right.

The weakness: *to prove that you know the secret, you have to give it away.* Somebody who reads along on
the network sees the word go by. From then on, their laptop can send the same word, and the broker sees no
difference.

So we are looking for a way to prove that you have a secret, without ever saying it.

### 4.2 The key idea: ask a question that only the real one can answer

Imagine a guard at a gate, in the days before computers. The guard and all friends have the same secret
book. Somebody comes to the gate in the dark:

> "I'm a friend."\
> "Then tell me: page 47, third word?"\
> "*Lantern*."\
> "Come in."

The friend has proved that they have the book, without handing it over. An enemy who was listening behind a
tree has heard one word. When that enemy comes to the gate, the guard asks for *page 112, eighth word*, and
*lantern* is no help at all.

This is called **challenge-response**. The guard's question is the *challenge*, the answer is the
*response*. It works because of two things:

- **the question is different every time,** so an answer that somebody overheard is worthless;
- **only somebody with the secret can answer it,** and the answer doesn't give the secret away.

### 4.3 The same between the broker and a scoring device

A computer doesn't need a book. Its secret is a very large number, and it doesn't look up the answer but
calculates it from the question and that secret number. The question is a random number that the broker makes
up on the spot:

```mermaid
sequenceDiagram
  participant D as Scoring device
  participant B as Broker
  D->>B: I am apparatus-07
  B->>D: Challenge: 4711
  Note over D: calculates with 4711<br>and its secret number
  D->>B: Response: 90358
  Note over B: checks it: correct
```

The laptop in the stands has recorded all of this, and now tries it too:

```mermaid
sequenceDiagram
  participant L as Laptop in the stands
  participant B as Broker
  L->>B: I am apparatus-07
  B->>L: Challenge: 8265
  Note over L: only heard the response to 4711,<br>and doesn't have the secret number
  L->>B: Response: 90358
  Note over B: checks it: wrong
```

In reality the numbers are much longer, so guessing is hopeless, and the same question never comes back.

### 4.4 How can the broker check the response?

The guard could check the answer because he had the same book. That is a weak point: a book stolen from the
guard is as good as one stolen from a friend. If the broker had the secret numbers of all devices,
whoever breaks into the broker would have them all.

For computers there is something better than two copies of the same secret: **two different numbers that
belong together**. With one you can calculate responses. With the other you can only check them. A sudoku
gives you an idea of how that is possible: solving one is hard work, but anybody can quickly check a
solution.

The device makes these two numbers itself. Together they are called a **key pair**:

| | What it can do | Who has it |
|---|---|---|
| **Private key** (the secret number) | calculate a response | only the device. It never leaves it |
| **Public key** | check a response, but not make one | anybody may have it: the broker, and even the laptop |

In practice you can't calculate the private key from the public key. You don't need to know more about
the mathematics than that.

**For us this means:** each scoring device has its own private key, which never travels over the network.
Not even the organiser or the broker knows it. The device proves that it has the key by answering a new
challenge each time it connects.

## 5. Why should I believe that name?

### 5.1 The problem: whose public key is it?

With the public key of apparatus-07, the broker can check whether it is talking to apparatus-07. But how
does the broker get that public key?

If the device just sends it along, we have gained nothing. The laptop in the stands can make a key pair
too, and say: "I am apparatus-07, and here is my public key." It then answers every challenge correctly.
It proves that it has the private key that goes with *that* public key, but not that it is apparatus-07.

So we need something that reliably connects **a name** with **a public key**.

### 5.2 First idea: a list

The broker could keep a list: apparatus-07 has this public key, apparatus-08 has that one. That works, but
somebody has to update the list for every new device. And it only helps the broker. The scoring device has
a question too: is this really our broker, or a false one that somebody has set up? So each device would
need a list as well.

### 5.3 What a border officer does

A border officer has never seen you, and has no list of all people. But you show a passport. The officer
trusts the *office that issued it*. The passport connects your name with your photo, and the officer
compares the photo with your face.

We can do the same. Somebody whom everybody trusts, the *issuer*, writes a small text: "the public key of
apparatus-07 is …". The device carries that text with it and shows it to the broker.

But a text is easy to forge. How does the broker know that it really comes from the issuer, and that nobody
has changed it? For this we use a key pair once more, now the issuer's. With their private key, the issuer
calculates a number from the whole text, and adds it to the text. Anybody with the issuer's public key can
check that number. If a single letter of the text has been changed, it is no longer correct, and nobody else
can calculate a new one. Such a number is called a **digital signature**.

A text like this, with a name, a public key and the digital signature of the issuer, is called a
**certificate**:

| A passport has | A certificate has | For example |
|---|---|---|
| your name | the name of the device | `apparatus-07` |
| your photo, to check that it is you | its public key, to be used during challenge/response | a very large number |
| a number | a serial number | `1042` |
| an expiry date | an expiry date | 400 days after issue |
| the features that make it hard to forge | the digital signature of the issuer | a very large number |

The device sends its certificate to the broker when it connects. The broker then does two checks:

1. **Is the certificate genuine?** It checks the signature of the issuer.
2. **Is it yours?** It sends a new challenge, as in 4.3, and checks the response with the public key in the
   certificate. This is the step in which the officer looks at your face.

What can the laptop do now?

| The laptop | Result |
|---|---|
| sends a copy of the certificate of apparatus-07, which isn't secret | Check 2 fails: it can't answer the challenge without the private key |
| puts its own public key in that copy | Check 1 fails: the signature no longer fits the text |
| makes a completely new certificate and signs it itself | Check 1 fails: it isn't signed by the issuer we trust |

### 5.4 Who is our passport office?

The issuer of certificates is called a **certificate authority**, or **CA**. It is less grand than it
sounds: it is one more key pair. With its private key, the certificates of all others are signed.

In our system, a separate program looks after that key pair and signs the certificates. We call it the
**authenticator**. It normally runs on the server, next to the broker.

```mermaid
flowchart TD
  ca["The CA of this installation"]
  ca -- signs --> server["the broker<br>(openpiste.local)"]
  ca -- signs --> cms["the competition software<br>(software-cms)"]
  ca -- signs --> a1["a scoring device<br>(apparatus-07)"]
  ca -- signs --> r1["a remote control<br>(remote-01)"]
```

Between brackets is the name in the certificate. `openpiste.local` is the address of the broker on the
network.

Everybody only has to know one thing in advance: the public key of the CA. (How they get it is explained in
chapter 8.) With that, they can check every certificate, also of a device they have never seen. And it
works in both directions:

- the **broker** sees that apparatus-07 is one of ours;
- the **scoring device** sees that this is our broker, and not a false one.

### 5.5 Why our own CA?

Websites use the same technique, with commercial CAs that your browser already knows. We make our own, one
for each installation. That works without internet and costs nothing. And it only opens this one door: a
device from another club's installation can't get in here.

The weak spot is clear from the comparison: whoever steals the equipment of the passport office can make any
passport they like. **The private key of the CA is the most important secret in the whole system.** Much of
part 2 is about protecting it.

## 6. Did anybody change it on the way?

### 6.1 The problem: after the proof

Scoring device apparatus-07 has proved who it is, and the broker has let it in. Now it sends "piste 7,
score: 5–3". On the way, somebody's computer changes the 3 into a 4. Or it waits until the device has
proved its identity, and then sends its own messages over the same connection.

So a proof at the beginning isn't enough. We also have to be sure of everything that comes after it.

### 6.2 First idea: sign every message

The device could put a digital signature under each score. The broker would then notice every change. But
making such a signature is a lot of work for a small device, and somebody could still record a signed
score and send it again later.

### 6.3 What we would like: a closed tube

Better is a closed tube between the device and the broker. You can only enter it after showing your
certificate. What goes in at one end comes out at the other, and if somebody drills a hole in it, both ends
notice.

That exists, and you use it every day: it is what the `https` of a website stands for. The technique is
called **TLS**. In short, it works like this:

1. The two sides show their certificates and answer each other's challenge, as in chapter 5.
2. They agree on a new secret, which is only valid for this one connection. The mathematics makes it possible
   to do that without somebody who reads along finding out what it is.
3. With that secret, each message is scrambled so that nobody else can read it (this is called
   **encryption**), and it gets a **check number**, calculated from the message, its place in the row and the
   secret.

If somebody changes a message on the way, or sends an old one again, the check number is wrong. They can't
calculate the right one, because they don't have the secret. The receiver then closes the connection.

On a website, usually only the website shows a certificate; it doesn't know who you are. We use the variant
in which **both** do so, called *mutual TLS* or **mTLS**:

```mermaid
sequenceDiagram
  participant D as Scoring device
  participant B as Broker
  D->>B: I want to connect
  B->>D: My certificate: openpiste.local,<br>and proof that it is mine
  Note over D: Signed by our CA?<br>Then this is our broker
  D->>B: My certificate: apparatus-07,<br>and proof that it is mine
  Note over B: Signed by our CA? Not expired?<br>Then come in
  Note over D,B: The tube is closed
  D->>B: piste 7, score: 5–3
  D->>B: piste 7, score: 6–3
```

**For us this means:** the device proves its identity once, when it connects. After that, whatever comes out
of this tube was put in by apparatus-07, and hasn't been changed.

That nobody can read along is an extra. We don't need it for the scores, but we do for passwords
(chapter 9).

## 7. Are you allowed to do this?

**The situation.** The referee's phone is connected, and the broker knows for sure which one it is. Now it
sends a touch for piste 7, as if it were the scoring device. Perhaps through a fault in the app, perhaps
because somebody has tampered with it.

**What we would like** is a doorman who not only checks your passport, but also knows what you came to do:
a caterer may enter the kitchen, but not the treasurer's office.

**The solution** is a list of rules in the broker, called an **access control list** or **ACL**. Every
note on the notice board has an address that says from what kind of device it comes:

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

## 8. How does a new device get in?

**The situation.** You unpack a new scoring device. It has no certificate, and doesn't know our CA. The
authenticator can give it one, but how does it know that this request comes from your new device and not
from the laptop in the stands? Everything we have so far depends on a certificate, and it has none.

**What we need** is somebody who can vouch for it. That is the organiser, who is standing in front of it.
A person sees what no computer can: this is really our device.

**The solution** is a code that connects the two. The authenticator has a web page for the organiser, the
**pairing page**. It shows a code, and the organiser types that into the device. Only the device in front
of the organiser then knows the code. This is called **pairing**, as you may know it from Bluetooth
headphones.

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
only weak moment. For this check, the pairing page shows a short number that belongs to our CA, its
**fingerprint**. The scoring device shows the number of the CA it received. If the two are the same, all is
well.

## 9. And the referee's phone?

**The situation.** The electronic scoresheet is a web page on a phone or tablet. We would like to give it
a certificate too, but a web page has no practical way of using one. That is a restriction of browsers,
not of ours.

**The solution** is the second best: each phone gets its own user name and a long random password. In 4.1
we saw that a password can be recorded when it is sent, and there are two more ways to lose it. This is what
we do about them:

| Weakness | What we do |
|---|---|
| Somebody listens in | The password only goes through a closed TLS tube |
| It is stolen from the server | Only the authenticator and administrators can read it there; the broker only keeps the result of a calculation with it, from which you can't get the password back |
| A false broker receives it | The phone first checks the certificate of the broker. For that, our CA is installed on the phone once |

**Pairing** is done with a QR code on the organiser's screen, which the phone scans. So nobody has to
type a long password, and it doesn't travel over the network.

**What remains:** somebody who takes a photo of that QR code has a working password. So close it as soon
as it has been scanned, and lock the phone when it isn't used. Because every phone has its own password,
you can always withdraw one without affecting the others. And even with that password, somebody can only
write on scoresheets and never invent a touch: that is what the roles of chapter 7 are for.

The OpenPiste specification, the rules that all manufacturers of these devices follow, calls devices with
a certificate **Tier A** and those with a password **Tier B**.

## 10. A device is lost. Now what?

**The situation.** After the competition a scoring device is missing. Whoever has it also has a valid
certificate, and can take part in your next competition. You can't get it back, and the certificate is
valid for months.

**What we need** is what border officers have too: a list of passports that no longer count, although
they look fine.

**The solution** is the **certificate revocation list**, or **CRL**: a list of serial numbers. On the
pairing page you click "Revoke" next to the lost device. The authenticator adds its number to the list
and gives the new list to the broker. Besides the checks of chapter 5, the broker now also looks at this
list every time a device connects. Only that one device is refused; the others don't notice anything.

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
| Who are you? | It answers a new challenge with its own key, and its certificate shows whose key that is | Challenge-response, key pair, certificate, CA |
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
| changes a score on its way from a paired device (one with a certificate) | It is noticed, and the connection is closed |
| makes their own CA and certificates | The broker refuses them |
| sets up a false broker | A paired device refuses it |
| tries out pairing codes | After ten wrong ones, all open codes are cancelled |
| uses a remote control to send scores as a scoring device | The broker throws them away: wrong role |
| pretends to be the competition software | The broker throws it away: only that one certificate may do so |
| photographs a referee's QR code | They can write on scoresheets until you withdraw that password |
| steals a paired scoring device | They can use it until you withdraw its certificate, so do that at once |
| steals the server | They have the key of the CA, and can do everything. Make a new CA and pair every device again |
| steals a backup of the authenticator | It is encrypted (scrambled). Without its password it is of no use |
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
| Challenge-response | Proving that you have a secret by answering a new question each time, without giving the secret away | 4 |
| CMS | The competition management software | 1 |
| Confidentiality | Others can't read it | 3 |
| CRL | Certificate revocation list: the certificates that no longer count | 10 |
| CSR | Certificate signing request: a device's application for a certificate | 8 |
| Digital signature | A number calculated from a text with a private key. It shows who issued the text and that nobody has changed it | 5 |
| Encryption | Scrambling a message so that only the receiver can read it | 6 |
| Fingerprint | A short number that identifies one certificate | 8 |
| Integrity | Nobody has changed it | 3 |
| MQTT | The language in which devices and broker talk | 1 |
| mTLS | TLS in which both sides show a certificate | 6 |
| Pairing, provisioning | Giving a new device its certificate or password | 8 |
| Private / public key | Two numbers that belong together: with one you calculate a response or signature, with the other you can only check it | 4 |
| Revoke | Withdraw a certificate or password | 10 |
| Role | The kind of device: `apparatus`, `remote`, `var` (video referee), `scoresheet`, `software` | 7 |
| Server | The computer on which the broker and the authenticator run | 1 |
| TLS | The closed tube, as in `https` | 6 |
| Topic | The address of a message, such as `openpiste/7/apparatus/score` | 7 |

The formal rules are in [OpenPiste/protocols](https://github.com/OpenPiste/protocols),
`docs/deployment.md`.
