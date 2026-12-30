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

### 1.1 One touch, many readers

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

### 1.2 The notice board

Think of the notice board in the entrance hall of a sports club. Whoever has something to say pins up a note.
Whoever wants to know something looks at the board. The writer doesn't have to know who the readers are, and
the readers don't have to go and find the writer.

At a competition we have such a board too, only it is a program on a computer. It is called the **broker**. Each
piste has its own section on the board, with a fixed place for the score, one for the clock, and so on:

- the scoring device on piste 7 pins up a note in the section of piste 7: "score: 5–3";
- the next score goes in the same place, over the old one, so the board always shows the latest;
- readers don't even have to come and look. They tell the broker once what they are interested in, for example
  "everything about piste 7", and get a copy of each new note at once.

```mermaid
flowchart LR
  box["Scoring device<br>on piste 7"] -- "piste 7,<br>score: 5–3" --> broker(["Broker<br>the notice board"])
  broker -- copy --> cms["Competition<br>software"]
  broker -- copy --> phone["Referee's phone"]
  broker -- copy --> screen["Screen in the hall"]
```

A screen can be added, or fail, without the scoring device noticing. And a screen that is switched on in the
middle of a bout immediately gets the latest score. That makes the system simple and robust.

### 1.3 The real names

This way of working wasn't invented for fencing. It is a worldwide standard called **MQTT**, used in
factories, cars and homes. These are its words for what we have just seen:

| On the notice board | In MQTT |
|---|---|
| the board | the **broker**. We use a program called *Mosquitto* |
| a note | a **message** |
| the place on the board | a **topic**, for example `openpiste/7/apparatus/score` |
| pinning up a note | to **publish** |
| asking for a copy of new notes | to **subscribe** |

You don't need more than this to read on. If you want to know more about MQTT, and why we chose it, read
[MQTT — A Practical Introduction for Fencing Electronics](https://github.com/OpenPiste/protocols/blob/main/docs/mqtt-introduction.md).

### 1.4 Where is the broker?

The broker runs on a computer that we call the **server**. Often that is the same computer as the one with
the competition software, for example a small Raspberry Pi. All devices reach it over the **network** of the
hall: by cable, and mostly by WiFi.

## 2. What can go wrong

Our notice board has the same weakness as the one in the sports club.

**Anybody who is in the entrance hall can pin up a note.** In our case the entrance hall is the network. Who is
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
protection that a competition really needs. (How strict you want to be in the end remains your own choice: see 7.5.)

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

So we are looking for a way to prove that you have a secret, without ever saying it. (Later we will use a password in two
places after all, but only once nobody can read along any more: see chapter 9.)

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

There is one weak spot. With the private key of the CA you can sign certificates. So whoever steals that key
can make a valid certificate for any device, just as somebody who steals the equipment of the passport office
can make any passport. **The private key of the CA is therefore the most important secret in the whole
system.** It is a file on the server, and only the authenticator and the administrator of the server can read it. How the server takes care of
that is described in the second document, [The parts and how they fit together](security-components.md).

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
called **TLS**, short for *Transport Layer Security*: it secures the messages while they are being
transported. In short, it works like this:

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

That nobody can read along is an extra. We don't need it for the scores, but we do for passwords. For those, there is
one fixed rule: **first the tube, and only then the password** (chapter 9).

## 7. Are you allowed to do this?

### 7.1 The problem: a genuine device that does the wrong thing

The referee's phone is connected, and the broker knows for sure which one it is. Now it sends a touch for
piste 7, as if it were the scoring device. Perhaps through a fault in the app, perhaps because somebody has
tampered with it.

Everything we have so far is of no help here. The phone is genuine, and nobody changed the message on the
way.

### 7.2 First idea: the reader checks it

The competition software could check every message: does this score really come from a scoring device?

But a reader only sees the note on the notice board, not who put it there. And even if it could see that, the
screen in the hall, the referee's phone and every other program would have to do the same check. One of them
will forget it.

### 7.3 The broker checks it

All messages pass through the broker, and the broker does know who sent them. So that is the right place. It is
like a doorman who not only looks at your passport, but also knows where you may go: the caterer may enter the
kitchen, but not the treasurer's office.

The doorman needs to know two things: what kind of note it is, and who may write that kind of note.

**The place on the board.** In chapter 1 we saw that every note has its own place, the *topic*. That place says not
only which piste it is about, but also which kind of device writes there:

```
openpiste / 7 / apparatus / score
            |   |           |
            |   |           what it is about
            |   the kind of device that writes it
            the piste
```

The kind of device is called its **role**.

**The list.** For every name, the broker knows where it may write:

| Name | Role | May only write under |
|---|---|---|
| `apparatus-07` | scoring device | `openpiste / any piste / apparatus / …` |
| `remote-01` | remote control | `openpiste / any piste / remote / …` |
| the referee's phone | scoresheet | `openpiste / any piste / scoresheet / …` |
| `software-cms` | competition software | `openpiste / any piste / software / …` |

This list is called an **access control list**, or **ACL**. The authenticator writes it, and the broker applies
it to every message.

When the phone now tries to write a score under `apparatus`, the broker throws the note away. No reader ever
sees it.

The same phone, with two different notes:

```mermaid
flowchart LR
  phone["Referee's phone<br>role: scoresheet"]
  phone -- "piste 7, scoresheet:<br>reason for a card" --> check{"Broker:<br>may this name<br>write here?"}
  phone -- "piste 7, apparatus:<br>score 6–3" --> check
  check -- "scoresheet: yes" --> readers["Passed on to<br>all readers"]
  check -- "apparatus: no" --> bin["Thrown away"]
  style bin stroke:#c0392b,stroke-width:3px
```

### 7.4 Why "any piste"?

It would be stricter to allow apparatus-07 only on piste 7. But scoring devices are moved during the day. If
one breaks down during a bout, you want to put another one there at once, without changing a list on the
server first.

The price is that a paired scoring device that is set to the wrong piste can still cause confusion.

### 7.5 How strict? Somebody has to choose

Security isn't free, and the price is mostly paid by people. Somebody has to pair every device, withdraw the lost
ones, and help the referee whose phone isn't let in. At a big competition that is worth it. On a training
evening in a club it may not be, and somebody who is developing a new device wants to try it out at once.

So the level of security is a **choice**, and it is made by whoever sets up the broker:

| | Open | Only paired devices |
|---|---|---|
| Who may send scores? | every device on the network | only devices with a certificate |
| Work for the organiser | none | pair each device once, and withdraw lost ones |
| What it protects against | nothing: the situation of chapter 2 | everything in this document |

**Only paired devices is the normal choice.** An open system is an exception, for testing, development or a quick
setup where security doesn't matter. Whoever chooses it has to do so knowingly, and never for a competition.

**Everybody has to know which choice was made.** The broker can be strict or open, but a scoring device or
the competition software can't see that by itself. So the system has to tell them. Each can then decide for itself
how to work. For example:

- a scoring device that isn't paired can show "not paired: scores are not accepted", instead of seeming to work;
- the competition software can show that the scores come from an open system;
- a component can decide not to take part in an open system at all.

The rest of this document describes the strict choice. (What isn't finished yet is in chapter 13.)

## 8. How does a new device get in?

### 8.1 The problem: the first time

You unpack a new scoring device. It has no certificate yet. The authenticator can make one, and the device can
ask for it over the network. But the laptop in the stands can ask for one too. How does the authenticator
know which request comes from your new device?

Everything so far depends on a certificate, and that is just what is missing here.

### 8.2 Somebody has to vouch for it

No computer can solve this, but a person can. The organiser is standing in front of the device and can see:
this is ours. So we need a way to pass on what the organiser sees to the authenticator.

### 8.3 First idea: the device shows a code

The device could make up a code, show it on its display and send it with its request. The organiser sees the
same code on the server, and clicks "approve".

The weakness: the code goes over the network *before* the organiser approves it. The laptop reads it and
quickly sends a request of its own, with the same code. The organiser now sees two requests with the right
code, and may well approve the wrong one.

### 8.4 The other way round: the organiser brings the code

So we turn it around. The authenticator makes up the code, and shows it only to the organiser, on a web page
that is protected with a password: the **pairing page**. The page and its password only go through a closed tube, so
nobody can read along (more about that password in 9.7). The organiser types the code into the device. At that
moment, only the organiser and that device know it.

This is called **pairing**, a word you may know from Bluetooth headphones:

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

The device makes its key pair itself. So its private key never leaves the device, not even during pairing.
(The messages between the device and the authenticator go through the broker; the drawing leaves that out.)

### 8.5 What can the laptop do now?

The device has no certificate yet, so there is no closed tube yet either. The laptop can read along:

| The laptop | Result |
|---|---|
| reads the public key and the certificate as they go by | They aren't secret, and are useless without the private key |
| guesses a code | There are a million possibilities and only five minutes. After ten wrong attempts, all open codes are cancelled |
| reads the code and uses it afterwards | Too late: a code works only once |
| reads the code and manages to use it *before* your device | It gets a certificate. But your device is then refused, and the organiser gets a warning that the code was used twice, and can withdraw that certificate (chapter 10) |

### 8.6 And is this the real authenticator?

The device has a question too. It has just received "the public key of our CA", and from now on it trusts
everything signed by that CA. But what if it was a false broker that sent it?

The device can't know, because this is the first time they meet. Here too, the organiser has to help. A public
key is far too long to compare by eye. So both sides calculate a much shorter number from the certificate of
the CA: its **fingerprint**. Another certificate gives another number.

The pairing page shows the fingerprint of our CA, and the scoring device shows that of the CA it received. If
the two are the same, all is well.

This is only needed once. After that, the device recognises our broker by itself, as in chapter 5.

## 9. And the referee's phone?

### 9.1 With an app: nothing new

The electronic scoresheet can be an **app** that you install on a phone or tablet. For our purposes, such an app
is a device like any other. It makes its own key pair, keeps the private key on the phone, is paired with a
code, and gets a certificate. Everything in chapters 4 to 8 applies, and this chapter isn't needed.

### 9.2 With a web page: one step doesn't work

The scoresheet can also be a **web page**. That has a practical advantage: there is nothing to install, and it
works on almost any phone. The scoresheet that comes with Atlas is made that way.

But a web page isn't an independent program. It runs inside a browser, and it is the browser that makes the
connection to the broker. The page can't tell the browser: "use this private key and this certificate". Somebody
would have to install a certificate by hand in the settings of each phone, and that is different on every
kind of phone. For a competition with twenty referees that isn't realistic.

So what exactly are we missing? We go through the steps of connecting:

| Step | Device or app | Web page |
|---|---|---|
| The broker proves who it is, with its certificate | yes | yes, as with every `https` website |
| The tube is closed, and nobody can read or change anything | yes | yes |
| **The other side proves who it is, with its certificate** | yes | **no** |
| The broker checks what this name may write | yes | yes, as soon as it knows the name |

Only one step is missing: the broker doesn't know *which phone* is at the other end of the tube.

### 9.3 A password after all?

In 4.1 we rejected the password, because somebody who reads along on the network can see it. But now the tube is
already closed *before* the phone has to say who it is. If it sends a password through that tube, nobody can
read along.

So for a web page, a password can fill the gap. The phone sends a name and a password, and from then on
the broker knows who it is. This only holds if the tube really leads to our broker, and not to a false one that
collects passwords. The browser checks that with the certificate of the broker, but it doesn't know our own CA
(5.5). That is why our CA has to be installed on such a phone once.

Compare this with the drawing in chapter 6. The order is what matters: first the tube, and only then the password.

```mermaid
sequenceDiagram
  participant P as Web page on the phone
  participant B as Broker
  P->>B: I want to connect
  B->>P: My certificate: openpiste.local,<br>and proof that it is mine
  Note over P: The browser checks:<br>signed by our CA?<br>Then this is our broker
  Note over P,B: The tube is closed, but the broker<br>doesn't know yet who is at the other end
  P->>B: My name and my password
  Note over B: Correct?<br>Then I know which phone this is
  P->>B: piste 7, reason for a card
```

### 9.4 How does the password get on the phone?

As with a new device, the organiser has to vouch for the phone. On the pairing page, the organiser asks for access
for a scoresheet. The authenticator makes up a name and a long random password, which are only for this one phone.

The password must not go over the network unprotected, and nobody wants to type a long random password on a phone.
So the page shows it as a QR code, and the referee's phone scans it from the organiser's screen. Only
somebody who is standing at that screen can do so. The password reaches that screen through the closed tube of the
pairing page, and later goes from the phone to the broker through the closed tube of 9.3.

### 9.5 Is this as good as a certificate?

No. It is good enough for a scoresheet, but it is second best:

| | Certificate | Password |
|---|---|---|
| Where is the secret? | only in the device | on the phone, and the authenticator knows it too |
| Is it ever shown or sent? | never | yes: as a QR code, and through the tube at each connection |
| What if somebody takes a photo during pairing? | the code works only once, and only for a few minutes | they have a working password |

So close the QR code as soon as it has been scanned. If it goes wrong all the same, the damage is limited: with
that password you can only write on scoresheets and never invent a touch (chapter 7), and it can be withdrawn
without affecting the other phones.

### 9.6 The names for these two ways

The OpenPiste specification, the rules that all manufacturers of these devices follow, calls them:

- **Tier A:** with a certificate. For everything that can use one: scoring devices, remote controls, competition
  software and apps.
- **Tier B:** with a name and a password. **Only for parts of the system that are web pages.**

If nothing in your system is a web page that has to write, you don't need Tier B at all.

### 9.7 The most important password: that of the pairing page

There is a second web page with a password: the pairing page itself. Whoever can log in there decides which devices
get in. So is all our security behind one simple password after all?

**Reading along gives nothing.** The order is the same as in 9.3: first the tube, then the password. The pairing page can only
be reached with `https`, so the tube is closed before the organiser types anything. You log in to your bank in the
same way.

**The weak spot is a false page.** A closed tube is of no use if the laptop in the stands is at the other end. The laptop can
show a page that looks exactly like ours, and wait for the organiser to type the password. The browser can tell the
difference, because the laptop has no certificate signed by our CA. But it can only do so if our CA is installed on
the organiser's computer. If not, the browser warns about our real page too, and then people get used to
clicking the warning away. So there are two rules:

- install our CA on the computer that you use for pairing. Do that before the competition, on a network without strangers,
  because this is a first meeting, as in 8.6;
- if the browser warns about the certificate, **don't type the password**.

**Guessing takes too long.** The password has at least ten characters. After ten wrong attempts, only one attempt per
minute is accepted.

**And if somebody gets hold of it all the same?** Then they can pair their own devices, withdraw yours, and see the
QR codes of the scoresheets. That is serious, but it isn't the end: the private key of the CA can't be reached through the
page, and neither can the rules of the broker. So you can put it right without pairing everything again.
[The second document](security-components.md#94-somebody-knows-the-password-of-the-pairing-page) tells how.

## 10. A device is lost. Now what?

### 10.1 The problem: it can still get in

After the competition, a scoring device is missing. Perhaps it is in somebody else's bag, perhaps it was stolen.
Its private key and its certificate are inside it. At your next competition, whoever has it can switch it on, and
the broker lets it in as apparatus-07.

What we want is simple: this one device must not get in any more, and all others must keep working without
anybody having to do anything to them.

### 10.2 Why can't we just delete it?

You would expect that the organiser can simply delete the device from a list. But there is no list of devices
that are allowed in. In 5.2 we chose not to have one. The broker lets in *everybody who shows a genuine certificate
of our CA*. That is convenient when a device is added, because the broker doesn't have to be told anything. But now
it works against us: the certificate of the lost device is still just as genuine as before.

And we can't take the certificate back either, because it is in the device.

### 10.3 First ideas

**Start again with a new CA.** Then the old certificates are worth nothing. That works, but it also shuts out all
the good devices. You would have to pair every one of them again because one is missing.

**Let certificates expire quickly,** for example after a week. Then the problem would solve itself. But you would
have to pair all devices again before every competition, also when nothing is missing.

### 10.4 A list of the exceptions

Border officers have the same problem with stolen passports. They don't have a list of everybody who may come
in, but they do have a short list of passport numbers that no longer count.

That works for us too. Every certificate has a serial number (5.3), so we only have to tell the broker which
numbers it must refuse:

1. On the pairing page, the organiser clicks "Revoke" next to the lost device. *To revoke* means to withdraw.
2. The authenticator puts the serial number on the list and gives the new list to the broker.
3. Each time a device connects, the broker now also checks whether its number is on the list.

The lost device is refused, and the others don't notice anything. This list is called a **certificate
revocation list**, or **CRL**.

For example, when apparatus-07, with serial number 1042, has been withdrawn:

```mermaid
flowchart LR
  lost["The lost device<br>apparatus-07<br>number 1042"] --> c1{"Genuine certificate<br>of our CA?"}
  good["A good device<br>apparatus-08<br>number 1043"] --> c1
  c1 -- "both: yes" --> c2{"Number on the list<br>of withdrawn ones?"}
  c2 -- "1043: no" --> ok["Comes in"]
  c2 -- "1042: yes" --> no["Refused"]
  style lost stroke:#c0392b,stroke-width:3px
  style no stroke:#c0392b,stroke-width:3px
```

### 10.5 And a lost phone?

If the phone has an app with a certificate, it works in the same way.

If it uses a web page with a password, it is simpler. For passwords, the broker does have a list of who may come
in. The password is taken off that list, and it no longer works. That takes one extra command on the server:
see [the second document](security-components.md#93-a-lost-phone-with-a-password).

### 10.6 What you have to know about it in practice

**A device that is connected at that moment stays connected.** The broker checks the list when a device comes in,
not afterwards. [The second document](security-components.md#92-if-it-is-connected-at-that-moment) explains how to take away its
rights at once.

**The broker must have a recent list.** Suppose that the authenticator can't deliver new lists because of a fault.
You click "Revoke", but the broker keeps using its old list and lets the lost device in, and nobody notices. To
prevent this from going on unnoticed, each list says until when it may be used: 180 days. The authenticator
replaces it every week, so you will normally never see this happen. But if it does:

> When the list has expired, the broker refuses **every** device with a certificate. It can no longer know which
> ones have been withdrawn.

So if one day no device at all can connect, check this first, and check whether the clock of the server is right.

## 11. Everything together: one touch on piste 7

### 11.1 What happens

We go back to the semi-final of chapter 1. The numbers between brackets are the chapters that explain each step.

This is the drawing of chapter 1 again, now with everything that has been added since. It shows a system that
only accepts paired devices (7.5):

```mermaid
flowchart LR
  box["Scoring device<br>apparatus-07"] == "closed tube, certificate:<br>may write scores" ==> broker(["Broker<br>checks every device<br>and every message"])
  phone["Referee's phone<br>web page"] == "closed tube, password:<br>may write on the scoresheet" ==> broker
  cms["Competition software<br>software-cms"] == "closed tube, certificate:<br>may tell who is next" ==> broker
  bad["The laptop<br>in the stands"] -- "no certificate:<br>false score thrown away" --x broker
  auth["Authenticator<br>holds the CA"] -. "makes the lists<br>beforehand" .-> broker
  broker -- "all scores,<br>for everybody" --> screen["Screen in the hall"]
  style bad stroke:#c0392b,stroke-width:3px
```

**In the morning,** the scoring device is switched on and connects to the broker:

1. Each shows its certificate, and answers the other's challenge (4, 5).
2. The broker checks that apparatus-07 isn't on the list of withdrawn certificates (10).
3. The tube between them is closed (6).

**In the afternoon,** a fencer scores a touch:

4. The scoring device puts up a note, "6–3", in the place `openpiste/7/apparatus/score`.
5. The broker looks at its list: apparatus-07 is a scoring device, so it may write under `apparatus` (7).
6. The competition software, the referee's phone and the screen get the new score.

### 11.2 And the others?

**The laptop in the stands** has no certificate. Suppose it acts as the competition software, and sends the wrong
fencers to piste 7. The broker throws that message away: only `software-cms` may do so. The same happens if it
acts as a scoring device, if the choice was made to accept only paired devices (7.5).

**The authenticator** has nothing to do in all this. It made the certificates and the lists beforehand, and the
broker applies them. If it is switched off, the competition simply continues. Only pairing and withdrawing have
to wait.

### 11.3 The questions and the answers

| The question | Our answer | Technique | Chapter |
|---|---|---|:---:|
| Who are you? | The device answers a new challenge with its own key, and its certificate shows whose key that is | Challenge-response, key pair, certificate, CA | 4, 5 |
| Changed on the way? | A closed tube between device and broker | TLS | 6 |
| Are you allowed to do this? | The broker has a list of who may write where | Access control list (ACL) | 7 |
| Can others read it? | The scores: yes. Passwords are only sent once the tube is closed, and private keys are never sent | TLS | 6, 9 |
| How do you get in? | The organiser vouches for you, with a code or a QR code | Pairing | 8, 9 |
| How do you get out? | A list of certificates that no longer count | CRL | 10 |

We didn't invent any of these techniques. They are established standards, also used by banks and websites. We
chose them because inventing your own security almost always goes wrong.

## 12. What if…?

### 12.1 Somebody on the network

| Somebody… | What happens | Chapter |
|---|---|:---:|
| reads along on the WiFi | They see scores, which are public. Passwords only go through the closed tube, and private keys are never sent | 3, 4, 9 |
| makes a false pairing page | The browser warns, if our CA is installed on that computer. Whoever types the password all the same, gives it away | 9.7 |
| copies the certificate of apparatus-07 | It is useless without its private key | 5 |
| makes their own CA and certificates | The broker refuses them | 5 |
| sets up a false broker | A paired device refuses it | 5 |
| changes a score on its way from a paired device | It is noticed, and the connection is closed | 6 |
| pretends to be the competition software | The broker throws it away: only that one certificate may do so | 7 |
| tries out pairing codes | After ten wrong ones, all open codes are cancelled | 8 |
| acts as a scoring device without a certificate | The broker throws it away if only paired devices are accepted. In an open system it works | 7.5, 13 |
| disturbs the WiFi signal | Nothing in this document helps against that. Use a cable where you can | |

### 12.2 Somebody who gets hold of something

| Somebody… | What happens | Chapter |
|---|---|:---:|
| uses a paired remote control to send scores as a scoring device | The broker throws them away: wrong role | 7 |
| photographs a referee's QR code | They can write on scoresheets until you withdraw that password | 9 |
| learns the password of the pairing page | They can pair and withdraw devices, until you change the password. They can't reach the key of the CA | 9.7 |
| steals a paired scoring device | They can use it until you withdraw its certificate, so do that at once | 10 |
| steals the server | They have the private key of the CA, and can do everything. Make a new CA and pair every device again | 5 |
| steals a backup of the authenticator | It is encrypted, so it is of no use without its password | |

## 13. What is still open

If a document about security only lists strong points, don't trust it. This is what we know.

### 13.1 The choice of 7.5: what to watch out for

- **An installation from before 30 December 2026 is open** until somebody chooses. An update doesn't change that by itself, because
  devices that aren't paired would suddenly stop working. The pairing page and Atlas show a warning as long as the
  system is open. [The second document](security-components.md#62-first-a-choice-may-somebody-without-a-name-write) tells how
  to change it.
- **In an open system, withdrawing a scoring device doesn't keep it out.** It can still send scores, by not showing any
  certificate.
- **The current ESP32 scoring device doesn't show the choice yet.** All components are told which choice was made, but
  this device doesn't use that yet. If it isn't paired and only paired devices may write, it seems to
  work while its scores go nowhere.

The competition software and the scoresheet are protected in both cases: nobody can act as one of those without a
certificate or password.

### 13.2 Some certificates have to be renewed by hand

| Certificate of | Valid for | When it expires |
|---|---|---|
| a device | 400 days | pair that device again |
| the competition software | 400 days | make a new one on the server |
| the broker | 825 days | make a new one on the server |
| the CA itself | 825 days | make a new CA, and pair **every** device again |

There is no warning in advance yet.
[The second document](security-components.md#112-what-expires-and-when) tells how to check the dates.

### 13.3 Smaller points

- **There is one password for the pairing page,** shared by all organisers. It can be passed on or watched while somebody
  types it. The name you enter there isn't checked. Challenge-response would be better here too: browsers can do that with a
  *passkey*, and that also doesn't work on a false page. This hasn't been built.
- **The broker doesn't refuse a password outside the tube.** Our scoresheet refuses to connect with a
  password if there is no closed tube. But a badly made web page of somebody else could still send its password that way.
- **The first meeting** (8.6) depends on the organiser comparing the fingerprint, and most people won't.
- **The current ESP32 scoring device doesn't check the name of the broker,** only that its certificate comes
  from our CA.
- **The private key can be read from a stolen scoring device** with the right tools, because its memory isn't
  encrypted. The damage is limited to that one device, and withdrawing its certificate ends it.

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
| MQTT | The standard for this way of working: the language in which devices and broker talk | 1 |
| mTLS | Mutual TLS: TLS in which both sides show a certificate | 6 |
| Pairing, provisioning | Giving a new device its certificate or password | 8 |
| Private / public key | Two numbers that belong together: with one you calculate a response or signature, with the other you can only check it | 4 |
| Revoke | Withdraw a certificate or password | 10 |
| Role | The kind of device: `apparatus`, `remote`, `var` (video referee), `scoresheet`, `software` | 7 |
| Server | The computer on which the broker and the authenticator run | 1 |
| Tier A, Tier B | Connecting with a certificate (A), or with a name and password (B, only for web pages) | 9 |
| TLS | Transport Layer Security: the closed tube, as in `https` | 6 |
| Topic | The place of a message on the notice board, such as `openpiste/7/apparatus/score` | 1, 7 |

The formal rules are in [OpenPiste/protocols](https://github.com/OpenPiste/protocols),
`docs/deployment.md`.
