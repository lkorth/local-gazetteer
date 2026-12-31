# 0030: Accounts that an admin adds

Status: Accepted, 2026-12-31

## Situation

With a [limit on editing by location](0028-limits-by-location.md), nobody outside the area can make an account. That also keeps out people with ties to the place, such as someone who grew up there and has photos to share. A form to ask for an account would attract spam.

## Decision

An admin enters the email address of a person at `/admin/accounts/new` and chooses the role that the account will have, new or trusted. The site emails the person. They sign in with the usual link, from anywhere, and choose their own display name. There's no account until they do, and nobody can ask for one on the site. A site without limits has the form too, for example to make someone a trusted editor from the start.

### An entry is not an account

- The table `added_accounts` holds the address, the role and the admin until the person makes the account or an admin removes the address. An address has an account or an entry, never both. Triggers make sure of that, also after a change with SQL.
- `createAccount` reads the role from the entry in the statement that makes the account. The role therefore applies once, and never to an account that exists. The form refuses an address with an account, also a suspended one, and leads to that account.
- Only the roles new and trusted are possible, in the form and in the table. Someone who should be a moderator or an admin gets that role on the page of their account, with a reason.
- An entry doesn't expire. The list shows how old it is, and an admin can remove it.

### Who gets in from outside

- The sign-in form, the page of the link and the transaction that makes the account each look for the entry. They compare the address as sign-in does, so only exactly this address gets in. For everyone else, nothing changes.
- If an admin removes the address while the person signs in, the transaction decides. If the removal comes first, someone outside gets no account, and someone inside gets a new one, like anyone else there. If the account comes first, the admin reads that the person has an account now, with a link to it.
- Someone outside can find out whether an address was added, because the sign-in form sends a link to it. Decision 0028 accepts the same for addresses with an account, and the limit on sign-in emails per client covers both.

### If the admin loses the role

The entry stays valid, as the roles that this admin gave to accounts do. The list marks an entry whose admin lost the role or is suspended, so the other admins can remove it. Adding, removing and sending the email again check in the database, at the moment of the change, that the sender is still an active admin.

### The email

- It names the admin and the site, and leads to the sign-in page. A sign-in link works for 15 minutes, which is too short for an email that nobody expects, so there's none in it. The configuration doesn't say who runs a site, so the display name of the admin has to do.
- The entry is stored before the email is sent, and keeps what became of the email. After a failure the admin reads that the email didn't go out, and the list has a button for another try. If the server stops before it knows, the list says that a second email is possible.
- Each try has a number, and a form carries the number that it saw. Two presses of the button, or two admins, therefore send one email.
- An email that was sent has no such button. To send another one, the admin removes the address and adds it again.
- A limit caps how many of these emails an admin can send in a day of UTC (`accountAdd` in `packages/core/src/rate-limits.ts`). Another try counts, and so does an address that was removed again. If the limiter fails, nobody is added, for the reason that [decision 0017](0017-rate-limits.md) gives for sign-in emails.
- Without a mail provider, the form says so and adds nobody.

### Where the address shows

- The list of people who haven't signed in shows their addresses, unlike every other list ([decision 0018](0018-roles.md)), because they have no name yet. Only admins see it.
- Forms and links name an entry by a random id. The audit log has that id when an admin adds or removes an address, and again when the account is made, together with the account. It never has the address.
- When the entry goes, the address goes with it.

## Options we did not take

- An account that exists from the start. It needs a display name, which the admin would have to choose, and it would stay if the person never came.
- A link in the email that signs in. It would have to work for days, and anyone who gets the email forwarded could use it.
- The form on `/admin/accounts` itself. That page is long already, and the explanation of the roles needs room.
- Entries that end when their admin loses the role. People who were added in good faith would find that the email isn't true, and the admin's other decisions stay too.

## Consequences

- A trusted account that an admin adds can publish and review from anywhere, before anyone saw an edit by that person. The form says so.
- If the admin mistypes the address, a stranger gets the email and can make the account. The admin can remove the address until then, and suspend the account after that.
- An account made by a script with the same address ends the entry without its role.
