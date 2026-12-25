# 0019: Passkeys

Status: Accepted, 2026-12-25

## Situation

People sign in with a link sent by email ([decision 0008](0008-editing.md)). That's slow for someone who edits often, and it needs a mail app on the same device. A passkey signs them in with the fingerprint, face or PIN of their device, and a false copy of the site can't use it.

## Decision

### Passkeys come second to the email link

- Every account has an email address, and the first sign-in is always the link, which creates the account. Only someone who is signed in can add a passkey, and only to their own account. The link always keeps working, so a lost device never locks anyone out.
- No change asks for a second confirmation. In its place, the site emails the account's address when a passkey is added or removed, and the account page can sign out every other browser. A failed email doesn't undo the change. The log then says so, without the address.
- A D1 trigger refuses a passkey for a suspended account and for an account without an email address, also when the account changes at the same moment.
- An account can have a fixed number of passkeys (`MAX_PASSKEYS` in core).

### The sign-in and account pages

- On the sign-in page, the email field comes first and has the primary button, because it works for everyone. The passkey follows below a line, for people who already added one.
- The email field has `data-1p-ignore`. Without it, 1Password offers the login of someone who has a passkey here, at that field. It looks like a sign-in with the passkey, but it only fills in the address. The field keeps `autocomplete="email"`, so browsers still suggest the address.
- The first passkey of an account gets a default name. The account page asks for a name only when there's another passkey to tell it apart from, and the name is optional.

### One offer after a sign-in with a link

Someone who never opens the account page wouldn't learn that they can have a passkey. So the first sign-in with a link leads to a page of its own (`/account/passkey-offer`) that offers one, and then on to where the person was going. This holds for new accounts and for accounts from before passkeys. A new account gets the offer right after it's created, because the first link proves the email address, and the passkey is then how the person signs in from there on.

- "No thanks" ends the offer for the account, in every browser. So does adding a passkey, there or on the account page, also if it's removed later. `users.passkey_offer_answered_at` holds the time of the answer. Afterwards, people add a passkey on the account page.
- Closing the browser's dialog or leaving the page is no answer, so the offer comes back at the next sign-in with a link.
- The browser's dialog opens only after someone presses the button.
- The server can't see whether a browser has WebAuthn. The script on the page of the sign-in link fills in a hidden field if it does. Without that field there's no offer, so nobody gets a page that they can't use.
- The offer never stops a sign-in. The session exists before the offer, and if the database doesn't say whether to make one, the person goes on without it.
- A sign-in with a passkey never leads to the offer.

### The library

[SimpleWebAuthn](https://simplewebauthn.dev) checks the answers on the server and talks to the browser. Its license is MIT, and it runs in workerd without compatibility flags. Writing our own parser for CBOR and our own signature checks would be a risk with nothing to gain. The server part takes a noticeable moment to start, so the Worker loads it only when a request needs it.

### A form carries the answer

1. The script from `packages/passkeys` sends the form's fields to a route that ends in `/options` and gets a challenge.
2. The browser asks the person and returns an answer.
3. The script puts the answer into a hidden field and sends the form. The server answers with a redirect or with the page and a message, as for any other form.

The account page, the sign-in page and the offer contain these forms hidden, and the script shows them in a browser that has WebAuthn. Without JavaScript there's no button that does nothing. Renaming, removing, signing out other browsers and "No thanks" are plain forms. Only these three pages and the page of the sign-in link load the script, and it asks the browser for nothing until someone presses a button.

### Challenges

A challenge is a row in D1. One `DELETE` statement checks and uses it, so of two copies of an answer only one counts. It lasts five minutes and belongs to one purpose:

- A challenge to sign in belongs to a browser, through a cookie of its own (`__Host-passkey`, `HttpOnly`, `SameSite=Strict`). Several tabs share the cookie.
- A challenge to add a passkey belongs to the session. The statement that stores the passkey also requires that the session still exists. So a request that runs while someone signs out, or signs out every other browser, leaves no passkey behind.

### What the server checks

- The challenge, the type, the origin, the relying party, the signature, and that a person was present and proved who they are.
- An answer from inside a frame of another site is refused, also if the browser doesn't name that site, as in Safari.
- User verification is required. The passkey is the only thing that a sign-in asks for, so a security key that someone finds must not be enough. An admin has no second check either. A device that can't verify its user can't have a passkey here, and its owner uses the link.
- The user handle must be the one of the account. It's a random value that the account gets with its first passkey. The id of an account isn't used, because an import can choose ids that name a person. The device also stores the email address and the display name, so that it can show which account a passkey belongs to.
- A credential id belongs to one account for good. The table has a unique index, and a trigger refuses to change the key or the account.
- The site asks for no attestation and refuses an answer with a certificate. Nobody here would use what a certificate says, and checking one can make the server open the address of a revocation list that the certificate names. The library does that only for a certificate from a maker it trusts, but that's a setting of the library and could change.

### The signature counter

Passkeys that sync between devices always report 0. Some security keys count, and a counter that doesn't rise can mean that a copy of the key exists. It can also mean that the key counts wrong. [WebAuthn](https://www.w3.org/TR/webauthn-3/#sctn-sign-counter) leaves the choice to the site. We let the sign-in go on, store the new value and write `account.passkey-counter` to the audit log. Refusing would lock out an honest owner, or make them use the link.

### What a stranger learns

A sign-in needs no email address, so it can't reveal one. An unknown passkey, a removed one, a wrong key and a wrong handle all get the same answer. Only a challenge that's too old or was used has its own message. The server says that an account is suspended only after the signature proved who asks, as the email link does.

### Where passkeys work

- The relying party is the host name of `site.origin`, and answers must come from exactly that origin. On a local development server, it's the address that the browser opened.
- Browsers allow WebAuthn only over HTTPS or at `localhost`, and never for an IP address. At any other address the pages leave passkeys out, and everything else works.
- A passkey works only for the host name that it was made for. The server checks that too, because a key in software can sign for any name. After a change of `site.origin`, people sign in with the link and add new passkeys. The account page marks the old ones, which can still be removed.
- `Permissions-Policy` allows WebAuthn on the sign-in page, the account page and the offer, and turns it off everywhere else. The page of the sign-in link only looks whether the browser has WebAuthn, which needs no permission.

### Limits

The rules are those of [decision 0017](0017-rate-limits.md): hourly counts in D1, and a client is a keyed hash.

- Challenges to sign in count per client, because there's no account yet.
- Challenges to add a passkey count per account. That also limits the emails, because only a passkey that was added can be removed. The emails take no slot of the sign-in emails, so nobody loses a link to them.
- Removing a passkey and signing out other browsers have no limit, because someone may need them in a hurry.
- If the limiter fails, signing in goes on, because someone may have no other way in at that moment. Adding a passkey answers 503: nobody needs it to sign in, and each one sends an email.

## Options we did not take

- Suggesting passkeys in the email field (conditional mediation). Password managers can open their own popup for it as soon as the page opens. A locked 1Password does that [even for someone without a passkey here](https://www.1password.community/1password-at-home-31/disable-sign-in-with-a-passkey-popup-completely-5471), because it can't look before it's unlocked. The page would also write a challenge to D1 each time it opens, and its script would have to renew the challenge while the page stays open. That's a lot for something people do rarely.
- Opening the browser's dialog by itself after a sign-in, or an offer in a popup. People would have to close something that they didn't ask for.
- Offering a passkey again after some time, or once in each browser. Someone who said no would have to say it again and again.
- Looking only for passkeys on this device (immediate mode). It would spare people the QR code for another device. But Chrome [advises against it on a sign-in page](https://developer.chrome.com/docs/identity/ux-quick-signins), and someone whose passkey is on another device would need an extra step.
- Challenges signed by the server and not stored. They need a secret, and a list of the used ones, so they save nothing.
- A counter that refuses the sign-in, for the reason above.
- Preferring user verification without requiring it. More old security keys would work, but the server would have to accept a sign-in by anyone who holds one.
- Letting a new domain use the passkeys of the old one ([related origins](https://www.w3.org/TR/webauthn-3/#sctn-related-origins)). The old domain would have to stay online, and not every browser supports it. It can be added when an instance moves.
- Telling the device to delete a removed passkey (`signalUnknownCredential`). Few browsers have it. The page of a passkey says to delete it on the device too.

## Consequences

- After a change of `site.origin`, people who had a passkey or said no don't get the offer again. They add a new passkey on the account page.
- An instance has to build the script and send its `_headers` rule ([Deploying](../deploying.md)).
- A device can keep a passkey that the site no longer knows, for example if the connection breaks right after the device made it. It has to be deleted on the device.
- Signing out every other browser doesn't remove passkeys, and the audit log gets a row only if another browser was signed in.
- Someone who takes over an open session can add a passkey, which outlives the session. The email tells the owner, who can remove it and sign out every other browser.
