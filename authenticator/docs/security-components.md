# The parts and how they fit together

Part 2 of [Security explained](security-explained.md). Part 1 explains the ideas: challenge-response,
certificates, the closed tube and the list of who may write what. This part shows what that looks like on the
server: which programs run there, why there are so many users and files, and what to do when something doesn't
work.

It is for whoever installs or looks after the server. The words of part 1 are used here without explaining them
again; its [word list](security-explained.md#14-words-used) helps if you have forgotten one.

> **This is one way to do it.** This document describes how the authenticator in this repository works today, on a
> server with Linux and with Mosquitto as the broker. The later chapters in particular are about our own choices: the
> names of the users, the folders, the script, the commands.
>
> The ideas of part 1 don't depend on these choices. Somebody else can build an authenticator that works
> differently inside, or use another broker. What every system has to have in common is in the OpenPiste specification, in
> [deployment.md](https://github.com/OpenPiste/protocols/blob/main/docs/deployment.md).
>
> How to do this on Windows or macOS is not described here.

1. [Three programs on one server](#1-three-programs-on-one-server)
2. [The doors of the server](#2-the-doors-of-the-server)
3. [Keeping the programs apart](#3-keeping-the-programs-apart)
4. [Three kinds of users](#4-three-kinds-of-users)
5. [How Mosquitto decides](#5-how-mosquitto-decides)
6. [Who may write what](#6-who-may-write-what)
7. [Room for new devices](#7-room-for-new-devices)
8. [The files](#8-the-files)
9. [Taking away access](#9-taking-away-access)
10. [Starting, and replacing the server](#10-starting-and-replacing-the-server)
11. [Looking after it](#11-looking-after-it)
12. [When something is refused](#12-when-something-is-refused)

## 1. Three programs on one server

### 1.1 Three jobs

On the server, three things have to be done:

| Job | What is special about it |
|---|---|
| Pass on all messages, and check who may write | It has to run all day without interruption |
| Run the competition: fencers, pools, results | It is large, changes often, and many people work with it |
| Look after the private key of the CA, and make certificates with it | It does little, but that key must never leak |

### 1.2 Why not one program?

One program that does everything would be easier to install. But then a fault in any part of it is a fault in
all. A mistake in the page with the results could make the key of the CA readable. And each time the
competition software is restarted, all pistes would lose their connection.

These jobs ask for opposite things, so each has its own program:

```mermaid
flowchart LR
  subgraph server["The server"]
    auth["Authenticator<br>holds the CA"]
    mos["Mosquitto<br>the broker"]
    cms["Competition<br>software"]
  end
  auth -- "who may come in,<br>who may write what" --> mos
  cms <-- "messages, just like<br>any other device" --> mos
```

| Program | Its job | If it stops |
|---|---|---|
| **Mosquitto** | the broker | No messages between pistes, software and screens. The scoring devices themselves keep working |
| **Authenticator** | the CA, pairing, withdrawing, and the lists for Mosquitto | The competition continues, but nothing can be paired or withdrawn |
| **Competition software** (CMS) | the competition | The pistes stay connected |

### 1.3 What they have to do with each other

As little as possible:

- **The authenticator and Mosquitto.** The authenticator writes the lists, and Mosquitto applies them. The
  authenticator is also connected to Mosquitto itself, because the pairing requests of new devices arrive there.
- **The competition software and Mosquitto.** For Mosquitto, the competition software is a device like any other,
  with a certificate of its own.
- **The competition software and the authenticator.** The software may ask two questions, so that it can
  show a warning: "is there a second authenticator?" and "when does the list of withdrawn certificates expire?" It
  can't pair or withdraw anything, and can't see any password.

## 2. The doors of the server

### 2.1 Not everybody brings the same thing

Part 1 showed that not everybody can prove who they are in the same way:

- a paired device, or an app, has a **certificate**;
- a web page, such as the scoresheet, has a **password**;
- a screen, or a device that still has to be paired, has **nothing**.

Mosquitto can't guess what it is going to get. The simplest solution is to give each its own entrance. At the
entrance for certificates, whoever has none is sent away at once.

### 2.2 Ports

Such an entrance is called a **port**. It is simply a numbered door of the server. Mosquitto calls a door that it
has opened a *listener*. These are the doors:

| Port | Of | For whom | What you must show | Closed tube (TLS)? |
|---|---|---|---|---|
| **8883** | Mosquitto | paired devices, the competition software, the authenticator | a certificate of our CA | yes |
| **9002** | Mosquitto | web pages that write, such as the scoresheet | a name and a password | yes |
| 1883 | Mosquitto | new devices that want to pair, screens | nothing | no |
| 9001 | Mosquitto | web pages that only read | nothing | no |
| **3444** | the authenticator | the organiser, for the pairing page | the password of that page | yes |

```mermaid
flowchart LR
  dev["Paired devices,<br>apps"] -- "certificate" --> p1
  tab["Scoresheet<br>as a web page"] -- "password" --> p2
  scr["Screens,<br>new devices"] -- "nothing" --> p3
  org["Organiser's<br>browser"] -- "password of<br>the page" --> p4
  subgraph server["The server"]
    p1["8883"] --> mos["Mosquitto"]
    p2["9002"] --> mos
    p3["1883, 9001"] --> mos
    p4["3444"] --> auth["Authenticator"]
  end
```

Why do web pages have doors of their own? A web page can't use MQTT directly. It has to pack the messages in a
form that browsers know, called *WebSockets*. Behind the door there is no difference.

**A password only belongs at a door with a closed tube:** 9002 and 3444. There, the tube is closed first, and only then is
the password sent. At 1883 and 9001 there is no tube, so everybody on the network could read it. Mosquitto doesn't
refuse a password at those two doors, so the web page has to take care of it. The scoresheet of Atlas only connects with a
password if the address of the broker starts with `wss://`. That stands for a closed tube; `ws://` has none.

At 9002 you also get in without a password. You can then do no more than at 1883. What that is, is in chapter 6.

*The pairing page can also be part of the competition software, without a service of its own. Then it has no door 3444 and no
password: you log in to the competition software. In that case, that software has to take
care of the closed tube. Atlas only accepts a login at its `https` address.*

## 3. Keeping the programs apart

### 3.1 The problem: they share one computer

The three programs are separate, but they run on the same computer, with the same disk. The private key of the
CA is a file on that disk. What stops the competition software from simply opening that file?

### 3.2 Each program its own user

Linux has a solution for this, meant for people who share a computer. Each has their own user account, and can't
read the files of the others, unless that is allowed.

We use this for programs. Each runs under its own user, although nobody ever logs in as that user:

```mermaid
flowchart LR
  subgraph u1["user openpiste-auth"]
    auth["Authenticator"]
  end
  subgraph u2["user mosquitto"]
    mos["Mosquitto"]
  end
  subgraph u3["user of the CMS"]
    cms["Competition<br>software"]
  end
  auth -- "may read" --> ca[("Private key<br>of the CA")]
  mos -- "may not" --x ca
  cms -- "may not" --x ca
  style ca stroke:#c0392b,stroke-width:3px
```

So even if somebody finds a fault in the competition software and takes it over completely, they still can't
reach the key of the CA.

| Linux user | Is | May |
|---|---|---|
| `openpiste-auth` | the authenticator | read the key of the CA, and write in its own folder only |
| `mosquitto` | the broker | read its own certificate and its lists |
| the user of the CMS | the competition software | read its own certificate, and ask the authenticator the two questions of 1.3 |
| `root` | the administrator: you, when you type `sudo` | everything |

For the two questions there is also a *group*, `openpiste-auth-admin`. Only the user of the CMS is in it. Other
programs on the server can't ask them.

### 3.3 Mosquitto may read its lists, but not change them

Mosquitto works with a few lists: who may write what, the passwords, and the withdrawn certificates. It runs as
its own user, `mosquitto`. So it seems logical that these lists belong to that user too.

But Mosquitto only has to *read* them. And it is the program that everybody in the hall connects to. Suppose
somebody finds a fault in it and takes it over. If the lists belonged to `mosquitto`, the intruder could change
them: give themselves every right, and keep it, even after a restart.

So running a program and changing its files are two different things:

| | Who |
|---|---|
| runs the program | `mosquitto` |
| may read the lists | `mosquitto` |
| may change the lists | only `root`, the administrator |

### 3.4 One exception: the script that runs as root

This causes one difficulty. The authenticator is yet another user, so it can't change the lists of Mosquitto
either. That is what we want. But when you withdraw a stolen device at eight in the evening, the new list of
withdrawn certificates has to get to Mosquitto at once, without an administrator.

We could make the authenticator `root`. Then a fault in it would open the whole server. So we allow it exactly
one thing: it may start one fixed script as `root`, called `push-tier-a-crl.sh`. That script puts the list of
withdrawn certificates in place, makes sure that Mosquitto uses it, and does nothing else. The script itself
belongs to `root` too, so the authenticator can't change what is in it.

The rules about who may write what are *not* included. Whoever can change those can open the whole system. So
for that, an administrator is needed, with a command on the server.

## 4. Three kinds of users

The word "user" has now been used for programs on the server. But there are two other kinds, and mixing them up
causes most of the confusion:

| | Who are they? | Known to | Example |
|---|---|---|---|
| **Linux users** | the programs on the server | Linux | `openpiste-auth` |
| **Names at the broker** | the devices and programs that send messages | Mosquitto | `apparatus-07` |
| **People** | the organiser, the administrator | the pairing page, the server | you |

They have nothing to do with each other. There is no Linux user `apparatus-07`, and Mosquitto has never heard of
`openpiste-auth`.

### 4.1 The names at the broker

| Name | Is | Proves it with |
|---|---|---|
| `apparatus-01`, `-02`, … | a scoring device | certificate |
| `remote-01`, … | a remote control | certificate |
| `var-01`, … | a video referee system | certificate |
| `scoresheet-01`, … | a scoresheet as an app | certificate |
| a random name for each phone | a scoresheet as a web page | password |
| `software-cms` | the competition software | certificate |
| `authenticator` | the authenticator | certificate |
| no name | everybody else. This is called *anonymous* | nothing |

### 4.2 The people

| Who | Where | For what |
|---|---|---|
| Organiser | the pairing page, `https://openpiste.local:3444`, with the one password of that page | pairing and withdrawing |
| Administrator | the server itself, with `sudo` | installing, backups, changing the rules |
| Users of the competition software | that software, with their own accounts | the competition. The authenticator doesn't know them |

The organiser and the administrator can of course be the same person.

## 5. How Mosquitto decides

### 5.1 Two questions

Mosquitto is a general program, used all over the world. It knows nothing about fencing, pistes or scoring
devices. It asks only two questions:

1. **What is your name?** Once, when somebody connects.
2. **May this name write here?** For every message.

The whole of part 1 comes down to giving Mosquitto the right information for these two questions.

### 5.2 What is your name?

That depends on the door:

```mermaid
flowchart TD
  start(["Somebody connects"]) --> port{"Which door?"}
  port -- "8883" --> c1{"A genuine certificate<br>of our CA?"}
  c1 -- no --> refuse["Refused"]
  c1 -- yes --> c2{"Expired, or<br>withdrawn?"}
  c2 -- yes --> refuse
  c2 -- no --> name1["Name = the name<br>in the certificate"]
  port -- "9002 (closed tube),<br>9001, 1883 (no tube)" --> p1{"Gives a name<br>and password?"}
  p1 -- no --> anon["No name:<br>anonymous"]
  p1 -- yes --> p2{"Correct?"}
  p2 -- no --> refuse
  p2 -- yes --> name2["Name = the<br>name given"]
```

The diagram shows what Mosquitto does, not what you should do. A name and password belong only at 9002, where the
tube is already closed (2.2).

### 5.3 May this name write here?

From now on, it makes no difference how somebody proved their name. Mosquitto looks at the place where the
message has to go, and at its rules:

```mermaid
flowchart LR
  msg(["apparatus-07 writes to<br>openpiste/7/apparatus/score"]) --> acl{"Is there a rule<br>that allows this?"}
  acl -- yes --> pass["Passed on<br>to all readers"]
  acl -- no --> drop["Thrown away,<br>without a word"]
  style drop stroke:#c0392b,stroke-width:3px
```

Note the last box. **The sender isn't told that its message was thrown away.** To the device, it looks as if all
is well. So if a device is connected but its scores don't arrive, think of this first.

### 5.4 Where you find this in the settings

You normally don't have to change these: the installation does it. But if you look in
`/etc/mosquitto/mosquitto.conf`, this is what you see. The last two are in `conf.d/scoresheet-acl.conf`.

| Setting | In plain words |
|---|---|
| `listener 8883` | Open this door |
| `certfile`, `keyfile` | The certificate and private key of the broker itself |
| `cafile` | The certificate of the CA that we trust |
| `require_certificate true` | At this door: no certificate, no entry |
| `use_identity_as_username true` | The name in the certificate is the name of the sender |
| `crlfile` | The list of withdrawn certificates |
| `allow_anonymous true` | At the other doors: you may come in without a name |
| `password_file` | The names and (unreadable) passwords |
| `acl_file` | The rules: who may write what |

## 6. Who may write what

### 6.1 How a rule is written

The rules are in one file, `/etc/mosquitto/acl.conf`. For apparatus-07 it says:

```
user apparatus-07
topic write openpiste/+/apparatus/#
```

The second line is a topic with two special characters. `+` means "anything in this one place", and `#` means
"everything that follows". So it says: *apparatus-07 may write, for any piste, everything that a scoring device
has to say.* For example `openpiste/7/apparatus/score`, or `openpiste/12/apparatus/clock`.

The authenticator makes this file. Don't change it yourself: the next time it is made, your changes are gone.

### 6.2 First a choice: may somebody without a name write?

A rule like the one above starts with a name. But what about a device that shows no certificate, and so has no
name? Before anybody can write the rules, somebody has to answer that question. It is the choice of
[chapter 7.5 of part 1](security-explained.md#75-how-strict-somebody-has-to-choose), and it belongs to whoever sets up
the broker.

**The normal answer is no.** Without a name you may read, and ask to be paired. Nothing else. This is called *only
paired devices*. Every score then comes from a device that somebody has allowed, and you can withdraw that
permission.

**The exception is yes.** Scoring devices, remote controls and video systems may then write without being
paired. This is called an *open* system. Why would you ever allow that? Because pairing is work, and sometimes there is
nothing to protect:

- you are developing or testing a device, and want to try it out at once;
- you want to show the system to somebody, or set it up quickly for a training evening in the club.

The price is high: anybody on the network can send a score for any piste, and nobody can tell it from a real one.
Withdrawing a device doesn't help either: it simply comes back without a certificate. So **don't use an open system
at a competition**, or anywhere else where the result matters.

Even in an open system, two things always need a name: the competition software and the scoresheet.

**How do you choose?** The installer asks. If nobody is there to answer, it takes "only paired devices". Later, you
can look at the choice or change it on the server:

```bash
sudo openpiste-authenticator access               # which choice was made?
sudo openpiste-authenticator access paired-only
sudo openpiste-authenticator access open
```

Change to "only paired devices" *before* a competition, because all pistes are disconnected for a moment. The command first
shows which devices are connected without a name, so that you can still pair them.

**How do the others know?** The authenticator puts a message on the notice board, at
`openpiste/_system/authenticator/connection`. With only paired devices, that message contains the line
`provisioning_tiers`. In an open system, that line is missing. Atlas and the pairing page show a warning as
long as the system is open. (An installation from before this choice existed is open until somebody chooses: see
[chapter 13.1 of part 1](security-explained.md#131-the-choice-of-75-what-to-watch-out-for).)

### 6.3 What is in the file

The file has two parts that are always there, and one that depends on the choice.

**For everybody,** with or without a name: read everything, and ask to be paired.

```
pattern read #
pattern write openpiste/_system/provision/request
```

**For each name:** the one place where it may write, as for apparatus-07 in 6.1.

**Only in an open system,** for somebody without a name:

```
topic write openpiste/+/apparatus/#
topic write openpiste/+/remote/#
topic write openpiste/+/var/#
```

There is no name above these lines, and that is exactly what they mean: they are for everybody who doesn't have one. With
only paired devices, these lines are not in the file. What isn't allowed anywhere in the file is forbidden.

### 6.4 The result

This is who may write what:

| | `apparatus` | `remote` | `var` | `scoresheet` | `software` | answer a pairing request |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| Scoring device | ✓ | | | | | |
| Remote control | | ✓ | | | | |
| Video referee system | | | ✓ | | | |
| Scoresheet | | | | ✓ | | |
| Competition software | | | | | ✓ | |
| Authenticator | | | | | | ✓ |
| No name, with only paired devices | | | | | | |
| No name, in an open system (the exception) | ✓ | ✓ | ✓ | | | |

*Asking* to be paired is not in the table, because the file allows that to everybody. It is meant for new devices, which
don't have a name yet. The competition software and the authenticator never need it: they get their certificate during the
installation.

The last column matters: only the authenticator may answer a pairing request. Otherwise the laptop in the stands
could hand out certificates of its own CA to new devices.

## 7. Room for new devices

### 7.1 The problem: a new name needs a new rule

You pair a new scoring device during the competition. It gets the name apparatus-08. But as long as there is no
rule for apparatus-08, Mosquitto throws all its messages away. And in 3.3 we decided that only an administrator can
change the rules. Do you need one for every new device?

### 7.2 Names in advance

No, because the rules are made before the devices exist. During the installation, there are already rules for
`apparatus-01` to `apparatus-60`. Compare it with a cloakroom, where the numbered hooks are there before the
visitors arrive. Pairing only means: this device gets the next free name.

A name without a device does no harm, because nobody has a certificate for it.

| For | Prepared | Making more |
|---|---|---|
| scoring devices, remote controls, scoresheets as an app | 60 each | `sudo openpiste-authenticator add-slots apparatus 20` |
| video referee systems | 20 | `sudo openpiste-authenticator add-slots var 10` |
| scoresheets as a web page | none: make some first, a name and password for each phone | `sudo openpiste-authenticator add-credentials 10` |

Sixty scoring devices may seem a lot for one competition. But the same server often goes from one competition to the
next, while the equipment around it changes: other scoring devices this time, another video system the next. Each
of them is paired once and keeps its name, also when it isn't there. So after a while, many more devices are paired than
you ever use in one competition.

After a device has been withdrawn, its name isn't used for a day. It could still be connected under that name, and
otherwise it would get its rights back together with the new device.

## 8. The files

If you remember one thing: **a file that ends in `.key` is secret, and a file that ends in `.crt` never is.** The
first is a private key, the second a certificate. Never e-mail or copy a `.key` file. Use the encrypted backup of
chapter 10.

### 8.1 Of the authenticator

In the folder `/var/lib/openpiste-authenticator`. Only `openpiste-auth` can read it.

| File | What | Secret? |
|---|---|---|
| **`tls/ca.key`** | **the private key of the CA** | **The most secret file of all** |
| `tls/ca.crt` | the certificate of the CA | No: every device gets it |
| `tls/ca.crl` | the list of withdrawn certificates | No |
| `authenticator.db` | the paired devices, the codes, the passwords of the web pages | Yes |

The program itself is in `/opt/openpiste-authenticator` and belongs to `root`. So the authenticator can run it, but
not change it.

### 8.2 Of Mosquitto

In the folder `/etc/mosquitto`. The user `mosquitto` can read these.

| File | What | Secret? |
|---|---|---|
| `certs/server.key` | the private key of the broker | Yes |
| `certs/server.crt`, `certs/ca.crt`, `certs/ca.crl` | copies of the certificates and the list | No |
| `acl.conf` | the rules of chapter 6 | It contains the names of the phones |
| `passwd` | names and passwords, stored so that you can't read the passwords | Yes |

### 8.3 Of the competition software

In a folder of its own. Only the user of the CMS can read the keys.

| File | What | Secret? |
|---|---|---|
| `software-client.key` | its private key. Whoever has it can act as the competition software | Yes |
| `software-client.crt` | its certificate, `software-cms` | No |
| `server.key` | for its own web pages with `https`: the same private key as that of the broker | Yes |

### 8.4 In each device

Its own private key and certificate, and the certificate of the CA.

`root` can read everything on the server. No file permission helps against somebody who has the administrator's
password, or who takes the disk home.

## 9. Taking away access

### 9.1 A lost device with a certificate

You click "Revoke" on the pairing page. Now the script of 3.4 does its work:

```mermaid
sequenceDiagram
  actor O as Organiser
  participant A as Authenticator
  participant S as The one script (root)
  participant M as Mosquitto
  O->>A: Revoke apparatus-07
  Note over A: puts its number on the list<br>and signs the new list
  A->>S: Install the new list
  S->>M: puts the file in place and says:<br>read it again
  Note over M: All other devices<br>stay connected
```

From now on, the device can't connect any more.

### 9.2 If it is connected at that moment

Mosquitto only looks at the list when somebody connects. A device that is already connected stays connected and can
still write. To stop that too, its rule has to go, and for that you need the administrator:

```bash
sudo openpiste-authenticator crl
```

This installs the list as well as new rules. The other devices don't notice.

### 9.3 A lost phone with a password

The password is in a file of Mosquitto, and here too, only the administrator can change that. So there are two
steps:

1. "Revoke" on the pairing page. The page then tells you which command is needed.
2. On the server: `sudo openpiste-authenticator acl`

**The password works until you have done step 2.**

### 9.4 Somebody knows the password of the pairing page

Why this password matters is in [chapter 9.7 of part 1](security-explained.md#97-the-most-important-password-that-of-the-pairing-page).
Do this, in this order:

1. Change the password: on the pairing page, or on the server with `sudo openpiste-authenticator password`. Everybody else is
   logged out at once.
2. Withdraw every device in the list that you don't recognise.
3. Withdraw the passwords of the scoresheets, run `sudo openpiste-authenticator acl`, and give the phones new ones. The
   QR codes may have been seen.
4. Pair again what was withdrawn wrongly.

A new CA isn't needed: its key can't be reached through the page.

## 10. Starting, and replacing the server

### 10.1 When the server starts

The authenticator checks its own certificates and connects to Mosquitto. It installs a new list of withdrawn
certificates, so that the list is always recent, and tells everybody that it is there.

But first it checks whether another authenticator is already active. That can happen if somebody has restored a
backup on a second machine while the first is still running. With two of them, a device could be withdrawn on one and
still be welcome on the other. So the second one waits, and shows a warning.

### 10.2 When the server is broken

Without the private key of the CA, you would have to pair every device again. So there is a backup:

```bash
sudo openpiste-authenticator backup
```

It contains the CA, the paired devices and the password of the pairing page. Because the key of the CA is in it, the
file is encrypted, with a password that you choose.

On a new machine, you put it back with `sudo openpiste-authenticator restore <file>`. For every device, that machine
then *is* the old one, and nothing has to be paired again. Never switch the old one on again in the same network.

This also means that somebody with both the backup and its password has everything. So keep the two in different
places.

## 11. Looking after it

### 11.1 What to do when

| When | What |
|---|---|
| After pairing or withdrawing devices | Make a backup, and keep it somewhere else |
| A device or phone is lost | Withdraw it (chapter 9) |
| Before each season | Check the dates below |
| You think the key of the CA has leaked | Make a new CA, and pair every device again |

### 11.2 What expires, and when

Every certificate has an expiry date. Some are renewed automatically, others you have to renew yourself. There is
no warning in advance yet:

| What | Valid for | Renewing |
|---|---|---|
| the list of withdrawn certificates | 180 days | automatic, every week and at each start |
| the authenticator's own certificates | 398–400 days | automatic |
| the certificate of a device | 400 days | **you:** pair it again. You don't have to withdraw it first |
| the certificate of the competition software | 400 days | **you:** `sudo openpiste-authenticator issue-cms`, and follow the instructions it shows |
| the certificate of the broker | 825 days | **you:** `sudo openpiste-authenticator server-cert`. All pistes are disconnected for a moment, and the competition software has to be restarted if it uses this certificate |
| the certificate of the CA | 825 days | **you:** a new CA, and pair every device again |

To see until when the CA is valid:

```bash
sudo openssl x509 -enddate -noout -in /var/lib/openpiste-authenticator/tls/ca.crt
```

## 12. When something is refused

### 12.1 Find the cause

| What you see | Most likely |
|---|---|
| **One** paired device can't connect | Its certificate has been withdrawn or has expired. Pair it again |
| **All** paired devices can't connect | The list of withdrawn certificates has expired, the clock of the server is wrong, or the certificate of the broker or the CA has expired (11.2). First try `sudo openpiste-authenticator crl` |
| A device is connected, but its scores don't arrive | There is no rule that allows it (5.3): the wrong role, or its rights have been taken away |
| Pairing says "invalid or expired code" | The code is older than 5 minutes, has already been used, or is for another kind of device |
| A phone or browser warns about the certificate | Our CA hasn't been installed on it yet, or this isn't our server. Don't type a password until you know which |

### 12.2 Look in the logs

Both programs write down what happens. On the server:

```bash
sudo journalctl -u openpiste-authenticator -n 50
sudo tail -n 50 /var/log/mosquitto/mosquitto.log
```

The logs use the names at the broker, such as `apparatus-07`. The pairing page shows which device that is.
