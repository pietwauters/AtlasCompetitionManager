# The choice: only paired devices, or open

*Proposal, 2026-12-28, revised 2026-12-30; built on 2026-12-30, the message on the
scoring device too; Piet agreed with all four points of section 7. For version 1.0.0 of the
authenticator. It closes point 13.1 of the authenticator's `docs/security-explained.md`. Certificates that expire are now in
`docs/authenticator-certificate-renewal-design.md`.*

## 1. The problem

At the moment the broker accepts scores from scoring devices, remote controls and video systems
with and without a certificate. So pairing a device doesn't keep anybody out, and a device that has
been withdrawn can simply come back without its certificate.

Closing that for everybody is not the answer either: somebody who is developing a device, or giving a
quick demonstration, wants it to work at once. So whoever sets up the broker chooses:

| | **Only paired devices** | **Open** |
|---|---|---|
| | the normal choice | an exception |
| Meant for | every competition | testing, development, a demonstration |
| Everybody may read | yes | yes |
| A new device may ask to be paired | yes | yes |
| Scoring device, remote or video system without a certificate | **ignored** | may write |
| Paired device, scoresheet, competition software | may write | may write |

Technically the difference is small: in an open system, the broker's rules have a few extra lines for
clients without a name (`authenticator/broker/mosquitto.js`).

## 2. Making the choice

**A new installation asks,** with only paired devices as the default:

```
Who may send scores to this broker?
  1  Only paired devices. For competitions. (default)
  2  Everybody on the network. Only for testing: anybody can send false scores.
```

When nobody can answer, as on a card that installs itself, it becomes only paired devices. The
installer can also be told: `--paired-only` or `--open`.

**An existing installation isn't changed by an update.** Otherwise devices that worked yesterday
would be ignored without anybody having chosen that. It stays open and shows the notice of section 3
until somebody chooses. A restored backup keeps the choice that was in it; one from before this
choice existed counts as open.

**Changing it later** is a command on the server:

```bash
sudo openpiste-authenticator access               # shows the choice
sudo openpiste-authenticator access paired-only
sudo openpiste-authenticator access open
```

It isn't a button on the pairing page. New rules need `root`, and the authenticator can do only one
thing as `root`: installing the list of withdrawn certificates. With a second such right, the
password of the page would be enough to open the system.

An open system does **not** close by itself after some hours: that could cut off pistes in the middle
of a bout.

**Atlas without the separate service** (the authenticator inside Atlas, for development) is open,
and says so. Whoever wants only paired devices installs the service. Going back from the service to
Atlas alone (`--revert`) keeps the choice.

## 3. Telling everybody

A component can't see which choice was made. In MQTT 3.1.1, which our devices use, the broker doesn't
even say that it ignores a message: the device shows "connected" while its scores go nowhere.

The specification already has what we need. The authenticator's `connection` message stays at the
broker, so every component can read it. Its field `provisioning_tiers` means that the broker follows
`deployment.md`, and that document says that nobody writes without a certificate or password
(sections 5 and 15). So:

| `openpiste/_system/authenticator/connection` | Meaning |
|---|---|
| with `provisioning_tiers` | only paired devices |
| without `provisioning_tiers` | not protected: open |
| no message at all | no authenticator, so not protected |
| `{"online": false}` | says nothing: the authenticator is off, but the broker keeps its rules |

There is **no new field**, and the specification doesn't change. Today our authenticator always sends
`provisioning_tiers`, also while the broker is open. That is wrong, and this corrects it.

One consequence: pairing also works in an open system, but the message no longer says so. A device
of another make could therefore hide its pairing function there. That does no harm, because it can
write without being paired. Our own scoring device doesn't look at this field for pairing.

Who does what with it:

- **Atlas** shows a permanent notice on its admin page and the page with the pistes while the
  system is open: "Open system, for testing only: anybody on the network can send scores." It reads
  the message at the broker, so this also works with an authenticator of somebody else.
- **The pairing page** shows the same notice.
- **The ESP32 scoring device** shows "Not paired: scores are not accepted" when it has no
  certificate and only paired devices may write. This is a separate change to the firmware, and
  the switch works without it.
- **Other components** can decide for themselves, for example not to take part in an open system.

## 4. What the change to only paired devices has to solve

**a. An ignored device would seem to be online for ever.** Its last message, "I am online", stays at
the broker, and its sign-off is now refused. So the command does this, in this order:

1. set every scoring device, remote and video system to offline;
2. install the new rules;
3. restart the broker, and then the authenticator, which announces the new choice.

Paired devices come back by themselves and announce that they are online. Tried on Mosquitto 2.0.18
with one paired and one unpaired test client: the paired one came back online by itself, the other
one stayed offline. How long a real scoring device takes has to be measured on the Pi.

This interrupts every piste for a moment. So the command says that it is meant for before the
competition, and asks for confirmation.

**b. Which devices will be ignored?** Before asking for confirmation, the command lists who is
connected without a name, with address and client name, from the broker's log. The list can also
contain screens that only read, and it doesn't show devices that are switched off.

Opening the system needs none of this: only the new rules and the new announcement. Nobody is
disconnected. The command does ask for confirmation, and says what the risk is.

## 5. Consequences for what exists now

- **The extensions of the ESP32 scoring device** (`x_ST37_…`) carry commands to the device, sent by a
  client without a name. They are for testing, so they only work in an open system.
- **The video referee software** (mpvffmpegsync) connects without a certificate, but only reads at the
  moment. Nothing changes. When it starts to write, it has to be paired.
- **Test programs** that write need an open system, or a certificate of their own.
- **Scoresheets and Atlas** already need a password or certificate: nothing changes.
- **Cyrano:** nothing changes. `lib/CyranoServer.js` isn't used anywhere, and the broker already refuses its topics.

## 6. Order of work

1. The choice in the authenticator: the rules, the message, the command with the list and the clean-up,
   and the question in the installer.
2. The notice in Atlas and on the pairing page.
3. Both security documents: the choice can now be made.
4. Separately, on its own branch: the message on the scoring device.

Automatic tests: an unpaired device is ignored with only paired devices, and accepted in an open system;
a paired device works in both; an ignored device doesn't stay online; the message always matches the
rules; an update doesn't change the choice. Then pretend machines, and then the Pi.

## 7. Decisions

1. **An update leaves an existing installation open,** with a notice, until somebody chooses?
2. **A card that installs itself** starts with only paired devices, without asking?
3. **In an open system the message leaves out `provisioning_tiers`,** as in section 3?
4. **The message on the scoring device:** do that in this round, or later?
