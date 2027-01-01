# ADR 0006 — The people of one household share one OneShelf through accounts

Status: accepted (2027-01-01).

OneShelf was one person's library: no account, no second user, and a guard in the test suite that failed if a
row ever said whose it was (REFERENCE §21). The owner decided on 2027-01-01 that a household shares one
OneShelf: each person signs in with a name and, if they want one, a password, so that nobody looks into
another's shelf. This record replaces that exclusion, and the guards were rewritten on purpose to hold what
stays excluded.

**Still no cloud account.** An account is a row in this library's own database. Nothing is registered anywhere,
nothing is sent anywhere, and there are no tenants, organisations or subscriptions.

**One library, personal places in it.** Works, chapters, files, sources, catalogues, downloaded files and storage
are the household's and exist once. What a person makes of them is theirs: shelf, progress, bookmarks, highlights,
notes, tags, collections, follows, reading days, goals, reading settings, release notices and which notices they
have seen. Correcting a title or a chapter number corrects it for everybody, because it describes the work.

**Ownership is only ever `profile_id`.** A personal row names its profile in a `NOT NULL` column without a
default, so a forgotten owner is an error and not a silent gift to the first account. Rows that hang from a
personal row (the works in a collection, the releases of a follow) have no column of their own and are always
read through their owner. `oneshelf/profiles/registry.py` lists every table and every route with its owner; a
table or a route that is not listed fails the suite.

**No hidden "current account".** Services take a required keyword `profile_id`. Background work has no current
person, so it can never borrow one: it loops over the people it concerns.

**One source, asked once.** However many people follow a work, its catalogue is fetched once; then each of them
gets their own notice and, if they asked for it, their own download. The file is stored once.

**The library that exists belongs to the first account.** It has the fixed id `first` and is a manager. It has no
name and no password until someone gives it one, so an update changes nothing for a person alone.

**Managers.** Storage, sources, backups, diagnostics, deleting files and other accounts are for managers.
Reading, searching and asking for a download are for everybody.

**The download list is for who asked.** What somebody downloads says what they read, so everybody sees the batches
they asked for, those of their follows included, and a manager, who looks after storage and sources, sees all of
them. Anybody else's answers like one that does not exist. The file is still everybody's: a work's page says that a
chapter is on its way or here, whoever asked, and the live events that keep it fresh name no work and nobody.

**One number is told on purpose.** Files are deleted for the whole house, so before that a manager learns how many
other people have the work (`others_with_it`), never who. In a small house that can give somebody away; deleting what
somebody is reading without a word would be worse. It is told only to who may delete, and only while there is a file.

**What a password does, and does not.** It keeps the people of a house out of each other's places inside OneShelf.
It does not encrypt the database: whoever can open the files on the disk, or a backup, can read them.

**A manager can set somebody's password, and not in secret.** They could enter with it, so the account gets a notice
that says who did it and each time the account was opened since. It cannot be put away until the account has a password
of its own. This leaves a trace, it does not prevent: a manager who is inside can also set that password, and then
the one the owner was told no longer works.

**Backups carry the accounts, never their passwords or sessions.** An account that a restore
adds stays locked until a manager sets a password for it, also when it had none in the backup: it may have got one, or
have been deleted, since. Only a person alone in the library goes on without one. An account that is still here keeps
its own password. A backup made before accounts restores into the first account.
