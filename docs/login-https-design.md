# Logging in to Atlas only through the closed tube

Design, 2026-12-30. Built the same day, with both proposals of chapter 7. **Later the same day, looking was limited too:** the
management pages now need a login as well, see `login-required-design.md`. Chapter 2 below is the earlier rule.

## 1. The problem

Atlas can be reached at two addresses: `http://…:3001` and `https://openpiste.local:3443`. They show the same pages,
and you can log in at both. At the first one there is no closed tube, so anybody on the network can read:

- the **PIN**, when somebody logs in;
- the **session cookie**, which the browser sends with every page after that. Whoever copies it is logged in too,
  without knowing the PIN.

With that, they can change results. If the authenticator is part of Atlas, they can also pair devices.

Two related weak spots were found in the same code:

- **A PIN can be guessed.** It has six digits, and Atlas doesn't limit the number of attempts.
- **The session keeps its number when somebody logs in.** Somebody who can plant a session number in a browser
  beforehand would be logged in together with the victim. The remedy is a new number at each login.

## 2. The rule

| | `http` (3001) | `https` (3443) |
|---|---|---|
| Looking: schedule, pools, results, screens in the hall | yes | yes |
| Logging in, and everything that needs a login | **no, sends you to `https`** | yes |

So nothing changes for spectators and screens. Whoever clicks "Sign in" arrives at the `https` address and stays there.

**Exception: the computer on which Atlas itself runs** (`localhost`). There, nothing goes over the network.

## 3. Nobody may be locked out

`https` needs a certificate, and not every installation has one:

| Installation | Certificate? |
|---|---|
| The prepared Pi image, or the authenticator as a service | yes |
| `install.sh` on its own | **no**: somebody has to run `generate-tls-cert.sh` by hand |

If we simply forbade `http`, the second kind could only be used on the machine itself. So:

1. **`install.sh` makes the certificate**, if there is none and the authenticator isn't a service.
2. **An existing installation without a certificate keeps working as it does today**, but the login page says clearly that
   others can read the PIN, and which command solves it. The rule starts as soon as Atlas has started with `https`.

An attacker can't cause situation 2 from the network: it depends only on whether Atlas could start `https`.

## 4. What the organiser notices

**The browser doesn't know our CA.** On each computer or tablet where somebody logs in, our CA has to be installed
once, or the browser gives a warning. That is the price of this change. The login page therefore links to the page that
explains how (`install-cert.html`), and says not to type a PIN as long as the browser warns.

**The address has to be the name.** The certificate is for `openpiste.local`, not for a number such as
`192.168.1.20`. Whoever uses the number gets a warning, even with our CA. So "Sign in" goes to
`openpiste.local`, unless the browser already uses `localhost`. On a network where that name can't be found, the
page shows the address with the number as a second possibility, with an explanation of the warning.

**Everybody has to log in again once**, because the cookie gets a new name.

## 5. What has to be built

1. **One check in `middleware/auth.js`:** a request is safe if it is `https`, if it comes from the machine itself, or if
   Atlas has no `https`. If it isn't, a session is ignored and `/api/auth/login` refuses.
2. **The cookie** gets the `secure` attribute with `https`, so the browser never sends it over `http`. It also gets a new
   name, so that an old, readable cookie is of no use any more.
3. **Redirects:** `login.html`, `change-pin.html` and every page that needs a login go to the same page on `https`. The QR code on a
   badge gets the `https` address. An old badge keeps working, because it is redirected.
4. **Limiting attempts:** after ten wrong PINs for one account within ten minutes, one attempt per minute for that account. It is
   per account *and address*, so that somebody who guesses can't keep the user out. For one account, 100 wrong PINs from
   all addresses together have the same effect. Whoever is logged in stays logged in.
5. **A new session number at each login.**
6. **`install.sh`** makes the certificate, and all addresses it shows for logging in become `https`. The same goes for the
   README, the Pi guide and the manual.

Not included: turning off `http` completely. Screens, and devices that don't know our CA, need it.

Found while building:

- **The built-in scoresheet** (`scoresheet.html`) used the unencrypted port 9001, which a browser blocks on an `https` page.
  There it now uses 9002.
- **A certificate made by `install.sh` is at first only for `https`** (`data/tls/only-for-https`). Otherwise Atlas would also
  use that CA at a broker that doesn't know it, and lose its connection. `install-broker-cert.sh` removes that mark.
- **An old session never counts on `https`**, even if somebody copied its number: a session remembers how it was made.
- **`login.html?next=…`** only leads to a page of Atlas itself. Before, a link made by somebody else could lead elsewhere after
  the login.

## 6. How it is tested

On a copy with its own database, never on the real one:

- with a certificate: logging in over `http` is refused, and with a stolen cookie you can do nothing over `http`;
- without a certificate: logging in works, with the warning;
- on `localhost`: works;
- every page that needs a login ends up at the right page on `https`, in a real browser;
- screens and public pages still work over `http`, including live updates;
- guessing a PIN is slowed down, for that one account only;
- `install.sh` twice in a row: the second time, it leaves the certificate alone.

## 7. Decided (as proposed)

1. **An installation without a certificate:** keep working with a warning (proposed), or refuse to log in over the network
   until there is a certificate?
2. **"Sign in" goes to `openpiste.local`** (proposed), or to the address that the browser already uses? The first gives no
   warnings once the CA is installed. The second always finds the server, but gives a warning when it is a number.
