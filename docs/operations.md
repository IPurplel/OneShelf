# Running OneShelf

Deployment, startup, storage, backup, restore and upgrade — what the software actually does, not a wish list.
Authority: Master §2.1, §13, §18, §24–25, §33–34, §42; Meta Prompt §C9.

## 1. What you need

- A container runtime (Docker or Podman), or Python 3.12+ for a direct run.
- Disk for the library itself. OneShelf keeps a reserve free on every storage location (5%, capped at 5 GB) and
  pauses background writes rather than filling the disk (§24.5).
- Nothing else. There is no cloud account, no external service and no telemetry.

## 2. Mounts, and why they are separate

| Mount | Holds | Notes |
|---|---|---|
| `/data` | `oneshelf.db` (authoritative), `cache.db` and `cover-cache/` (rebuildable), `secrets.db` (encrypted source sessions), staging, snapshots, diagnostics | Back this up. Losing `cache.db` or `cover-cache/` costs nothing but the time to fetch again. |
| `/data/plugins` | installed `.osp` packages, including the nine official sources installed on first run | Rebuildable by reinstalling, but keeping it avoids re-approving permissions. Recreating the container does **not** reinstall a source you removed. |
| `/keys` | `session.key`, the key for `secrets.db` | **Its own volume.** It is deliberately excluded from every backup (§33.3), so store it where you store passwords. Lose it and source logins must be redone; nothing else is affected. |
| `/content` | a storage location for downloaded and imported files | Add more locations in Settings → Storage; OneShelf never writes outside a registered location. |
| `/data/backups` | `.osbackup` archives | Prefer a different physical disk: OneShelf warns when backups sit on the same device as the library (§33.9). |

## 3. Start it

```sh
./install.sh
# Later manual operations, from the repository root:
# docker compose --env-file .env -f deploy/compose.yaml up -d --build
curl -fsS http://127.0.0.1:8420/api/ready
```

`/api/ready` returns `ready: true` only once migrations are applied and startup recovery has finished, which is
what the container healthcheck uses. `/api/health` is the lighter liveness check.

Direct run, without a container:

```sh
cd backend
python -m venv .venv && .venv/bin/pip install -r requirements.lock && .venv/bin/pip install --no-deps -e .
ONESHELF_DATA_DIR=./var .venv/bin/python -m oneshelf.api.app
```

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `ONESHELF_DATA_DIR` | `.oneshelf-dev` | Application data directory. |
| `ONESHELF_SESSION_KEY_FILE` | `<data>/keys/session.key` | Key for the encrypted source-session store; mount separately. |
| `ONESHELF_TRUSTED_NETWORKS` | empty | CIDRs treated as your LAN. Empty means loopback only. First Run and Settings can add more without a restart. |
| `ONESHELF_TRUSTED_PROXIES` | empty | CIDRs whose `X-Forwarded-For` is believed. Anything else is ignored entirely. |
| `ONESHELF_ALLOWED_HOSTS` | `localhost` plus IP literals | Host header allowlist (DNS-rebinding defence). The canonical hostname you set for remote access is accepted automatically. |
| `ONESHELF_HOST`, `ONESHELF_PORT` | `127.0.0.1`, `8420` | Bind address. |
| `ONESHELF_LAN_PROXY`, `ONESHELF_LAN_PORT` | `on`, `80` (install scripts and `.env.example`) | The bundled Nginx for the local network (§4). `off` leaves it out; the port must differ from `ONESHELF_PORT`. |
| `ONESHELF_REGISTRY_URL` | the Source Registry, `https://raw.githubusercontent.com/IPurplel/OneShelf-Adapters/registry/index.json` (Compose and `.env.example`) | Read only when Sources → Source Registry is opened. `ONESHELF_REGISTRY_URL=` (set, empty) switches it off. The old default `https://raw.githubusercontent.com/IPurplel/OneShelf/main/registry/index.json` is read as the new one at container start, without editing `.env`. `https://` or a local `file://` mirror. |
| `ONESHELF_FIRST_PARTY_REGISTRY_URL` | `https://raw.githubusercontent.com/IPurplel/OneShelf-Adapters/registry/index.json` (Compose and `.env.example`) | The Registry whose Official and Verified Community tiers are trusted without a signature — only while `ONESHELF_REGISTRY_URL` is exactly this URL. Empty: no Registry is trusted by its tiers. |
| `ONESHELF_REGISTRY_TRUSTED_KEYS` | empty | Optional **public** Ed25519 keys (`key-id:base64,…`). A valid signature from one of them makes an Official/Verified Community claim count from any Registry, shown as *Signed*. List two while rotating. A private key never goes in configuration. |
| `ONESHELF_DEV_TEST_SOURCE`, `ONESHELF_DEV_TEST_SOURCE_ADDRESS` | off | Development only: enables the bundled Test Source and its loopback exception. Never set these in a real deployment. |

## 4. Access

- **Local**: loopback is trusted, no authentication.
- **LAN**: list your subnets in `ONESHELF_TRUSTED_NETWORKS` (or finish First Run with Access Mode = LAN). A genuine
  LAN device needs no passkey. What it may do then depends on the account it is in (below); only LAN Recovery, which
  resets remote passkeys, is open to every device at home.
- **LAN proxy (Nginx)**: `./install.sh` and `./update.sh` start the `lan-proxy` service (`docker.io/library/nginx`,
  Compose profile `lan`) when `ONESHELF_LAN_PROXY=on` — the default — and `ONESHELF_LAN_PORT` (80) is free. Other
  devices then open `http://<this machine>/`; OneShelf itself stays on `127.0.0.1`. It compresses text, lets
  browsers keep the hashed interface files, and passes event streams, file streams and uploads through
  unbuffered. It connects to OneShelf from `127.0.0.2`, which the container adds to `ONESHELF_TRUSTED_PROXIES`
  (`ONESHELF_LAN_PROXY_ADDRESS`), and it overwrites `X-Forwarded-For` with the visitor's address — so a LAN
  device gets LAN trust, anything else is remote, and no visitor ever borrows this machine's own trust. A
  port already in use, or a port below 1024 under rootless Podman, skips the proxy with a warning instead
  of failing. `ONESHELF_LAN_PROXY=off` leaves it out (and stops one that was running). By hand:
  `docker compose --env-file .env -f deploy/compose.yaml --profile lan up -d`.
- **Remote**: put OneShelf behind HTTPS on a stable hostname, set that hostname in First Run, and register a
  passkey from a LAN device. Remote clients then need a passkey session. Record the Recovery Code it shows once.
  The interface has no page to sign in with that passkey from outside yet: only a client that calls
  `/api/auth/sign-in` itself gets in, and everybody else is refused.
- Behind a reverse proxy, add the proxy's address to `ONESHELF_TRUSTED_PROXIES`. An unlisted proxy
  contributes its own peer address, which is trusted if it is loopback or an allowed LAN address.
  Configure a same-host or LAN proxy **before** exposing it publicly; a listed proxy requires the
  forwarded client identity and never lends its own LAN trust to remote visitors.
- If every client appears to arrive from one address, OneShelf says so in Settings: that means a router or proxy is
  forwarding, and your trusted networks are wider than you think.

### Accounts

Until you name an account, everybody at home shares the library as before. The first account is the manager's: set it
up yourself, from home, before others do. Managers look after sources, storage, backups, remote access and the other
accounts. From the moment the first account has a password, every browser has to choose an account.

- **A manager needs a password before anybody else can join**, and keeps one while others have an account: whoever
  enters a manager's account can change everybody's password. Alone you need none, and the others may do without.
- **Somebody forgot their password**: a manager sets a new one in Settings, with their own password. The account
  is signed out everywhere and finds a notice about it.
- **The manager forgot theirs**: on the machine that runs OneShelf, while it runs, from the repository root:

  ```sh
  docker compose --env-file .env -f deploy/compose.yaml exec oneshelf python -m oneshelf profile list
  docker compose --env-file .env -f deploy/compose.yaml exec oneshelf python -m oneshelf profile clear-password <id>
  docker compose --env-file .env -f deploy/compose.yaml exec oneshelf python -m oneshelf profile make-manager <id>
  ```

  `clear-password` also signs that account out everywhere. Open it and set a new password right away: until then
  anybody at home can do the same, and the account manages nothing. An account given to `make-manager` without a
  password also manages nothing until it has one. With Podman, write `podman compose`. Without a container, run the same module with the server's `ONESHELF_DATA_DIR`.
- **After a restore** passwords are not there, because a backup never holds them. Every account that the restore
  added stays closed until a manager, or `clear-password`, opens it. See [§6](#6-restore).
- Scripts that call the API are asked for an account too. Sign in once and keep the cookie:
  `curl -c jar -H 'Content-Type: application/json' -d @password.json http://127.0.0.1:8420/api/profiles/<id>/select`,
  then `curl -b jar …`. `/api/health` and `/api/ready` stay open for health checks.

### OneShelf as an app on a phone

OneShelf can be added to a phone's home screen and opens full-screen, with its own icon and no browser bars. It
serves a web app manifest, icons, and a very small service worker; nothing needs configuring.

- **iPhone and iPad (Safari):** open `http://<this machine>/`, then Share → *Add to Home Screen*. This works over
  plain http on your home network.
- **Android (Chrome):** open the same address, then the menu → *Install app* or *Add to Home screen*. Browsers
  only offer a true install on a secure origin, so over plain http Chrome may add a shortcut that opens in a
  normal tab instead. To get the full app, reach OneShelf over https: a reverse proxy with a certificate on a
  hostname you control, or a private network tool that provides https. Which you get is the browser's decision,
  and it differs between phones and versions.
- **What the service worker does:** when the installed app is opened and your computer cannot be reached (you
  are away from home, or it is switched off), it shows a short page saying so instead of the browser's error. It
  keeps nothing else: no interface files, no covers, no books. Everything comes fresh from your computer, so an
  update is never hidden behind an old copy. Browsers run service workers only on https or `localhost`, so over
  plain http the page is simply the browser's own error.
- **Not included:** reading with no connection to your computer. Your books stay on your computer, not on the phone.

## 5. Backups

- A **Library Backup** runs every seven days and catches up after downtime. It holds library state — works, shelf,
  progress, follows, mappings, settings, plugin requirements — and no downloaded reading files.
- A **Full Backup** is manual and adds the content of the works you select.
- Sessions, cookies, tokens, account passwords, the recovery verifier, the master key, browser profiles, staging and rebuildable caches
  are excluded by construction, not by filtering.
- The last four **verified** archives are kept. A new archive is verified before any old one is rotated out, so a
  failed verification never costs you a good backup.
- An archive is **not encrypted** by OneShelf, and none is required: it carries no session, token or key, because
  those are excluded by construction above (§33.10). If the disk holding `/data/backups` needs to be encrypted — an
  off-site copy, a shared NAS — encrypt it where you already encrypt things: a LUKS volume, an encrypted dataset,
  or your own tool over the `.osbackup` file. OneShelf reads whatever it is given back, so nothing in it prevents
  that, and nothing in it pretends to have done it for you.

Once accounts have passwords, these need a manager's cookie (see *Accounts* in section 4):

```sh
curl -X POST http://127.0.0.1:8420/api/backups -d '{"kind":"library"}' -H 'Content-Type: application/json'
curl http://127.0.0.1:8420/api/backups           # list, due, same-disk warning
```

## 6. Restore

1. **Preflight** (`POST /api/restore/preflight`) checks the archive, its checksums, schema compatibility, space,
   and which plugins it expects. An older archive is migrated forward in a staging copy; the file itself is never
   modified. An archive from a newer OneShelf is refused rather than half-read.
2. **Merge** adds records you no longer have, keeps your current manual decisions, never moves reading progress
   backwards, and only repairs files that are missing or corrupt.
3. **Replace Current Library** takes a Safety Snapshot first, then replaces.
4. Missing plugins never block a restore; they are listed so you can reinstall or skip. New plugin permissions are
   reported for approval, never granted by a restore.
5. **Accounts** come back with everything that is theirs, but never with a password. An account that is already here
   keeps its name, its password and whether it is a manager. One that comes only from the archive is closed until a
   manager sets a password for it, **also if it had none**: somebody may have protected or deleted it since the backup.
   The answer names these accounts under `accounts.locked`. Only a person who is alone in the library goes on without a
   password. A library from before accounts goes to the first account.

**Moving to a new machine.** Start OneShelf there and restore before naming the first account: whoever was the first
account in the archive is then the first here. The interface offers only backups made on that machine, so copy the
archive into a folder the server can read (in a container: one that is mounted into it) and name it by its full path
as the server sees it. Look first, then restore:

```bash
curl -X POST http://127.0.0.1:8420/api/restore/preflight -H 'Content-Type: application/json' \
  -d '{"path":"/data/backups/oneshelf-library-….osbackup"}'
curl -X POST http://127.0.0.1:8420/api/restore -H 'Content-Type: application/json' \
  -d '{"path":"/data/backups/oneshelf-library-….osbackup","mode":"replace"}'
```

- If you were alone and had no password, you go on as before, with nothing to do.
- If others have accounts too, the answer of the restore (`accounts`) says what is left. Open the manager's account,
  which has no password yet, and **set one right away**: until then it manages nothing, and anybody at home can open it. Then
  set a new password for every account the answer lists as locked, and tell each person theirs. Who wants none can
  remove it again after signing in.
- If the first account was no longer in the archive, OneShelf asks for a name first. Whoever gives it manages this
  OneShelf and can let the others in.

## 7. Upgrades

- Pull the new image and recreate the container. Migrations are numbered and forward-only; they run inside a
  transaction after a consistent snapshot is taken, and the snapshot stays in `/data/snapshots` for recovery.
- A database newer than the running build is refused with a clear message rather than opened.
- Downgrading is not supported. Restore a backup taken with the older version instead.

## 8. When something goes wrong

- A storage location that is offline shows as **Storage Location Unavailable**. Files are never mass-marked missing
  and nothing is cleaned up; reconnect the disk and OneShelf reconciles.
- Interrupted downloads resume; unverified artefacts are never registered as library content.
- Diagnostics live under `/data/diagnostics`, rotate after 7 days or 100 MB, and are redacted at write time.
- If a source changes its markup, use the generator's **Repair Existing Adapter** flow: it diagnoses the live site,
  proposes a selector diff, validates the replacement, and only then lets you activate it.

## 9. The Source Registry

Published from [OneShelf-Adapters](https://github.com/IPurplel/OneShelf-Adapters). Installed sources never depend on it: if it cannot be reached,
Sources says so and everything else carries on; `/api/ready` does not consult it. To run without it, set
`ONESHELF_REGISTRY_URL=` in `.env`. To mirror it offline, copy the `registry` branch of OneShelf-Adapters
somewhere and point `ONESHELF_REGISTRY_URL` at `file:///that/directory`. It is read when the Sources screen
opens (cached 5 minutes, failures 60 seconds) — never polled in the background. Its Official and Verified
Community entries are trusted as such because it is the configured first-party Registry (`plugins.md` §7);
a mirror keeps that trust only if `ONESHELF_FIRST_PARTY_REGISTRY_URL` names the mirror too.

## 10. Where downloads go, and choosing your own storage folders

A fresh library starts with its folder already chosen: the container's `/content`, which is
`deploy/volumes/content` on your disk. Downloads work from the first minute and there is nothing to pick inside
the container. It is added once, only to a library that has no storage location yet. A library that chose
somewhere else keeps its choice, and content that belongs to another library is never claimed; restore or remap
decides that. Choosing a folder yourself, in *Settings → Storage*, is for a bigger disk or a different mount, and
the folder must be one the container can see: a path that is not a mount lives inside the container and is lost
when the container is recreated.

Everything persistent lives outside the container in five directories (`deploy/volumes/data`, `content`, `plugins`,
`keys`, `backups`). To keep your library somewhere else (a bigger disk, a different mount), set the matching
`ONESHELF_*_PATH` in `.env` to an absolute path **dedicated to OneShelf**.

- The installer may change ownership of those directories and label them for SELinux, so never select shared ones.
- Paths may not overlap or contain symlinks.
- A non-empty custom directory must already contain the `.oneshelf-managed` marker from a previous install,
  otherwise the installer stops before relabelling or changing ownership. When migrating existing OneShelf-only
  storage by hand, review its contents, back it up, and create that empty marker yourself to designate it for OneShelf.
- Changing a path does not move existing content: copy it while OneShelf is stopped, change `.env`, then run
  `./install.sh` again. The old copy is yours to keep.

`.env` is a literal `KEY=value` file at the repository root. Quotes and inline comments are supported; multiline
values, variable interpolation and escapes are rejected by the scripts. Exported `ONESHELF_*` deployment values
override `.env` consistently for Compose and the readiness probes.

## 11. Updating with `update.sh`

`./update.sh` pulls the latest version, rebuilds and restarts. Your library, settings and `.env` are left alone, and
database migrations run the same way as on any normal start.

- Automatic Git updates need `main` and `origin/main`, a clean tracked tree, no unfinished Git operation, and no local
  commits ahead of or diverged from the remote. A checkout without an upstream, or an archive without Git metadata,
  rebuilds locally with an explicit notice. Untracked files are preserved; Git refuses an update that would overwrite them.
- **Disk space.** Every update builds a new image of a few GB. After the new version has started healthy,
  `./update.sh` removes the image it replaced and OneShelf's own unused build leftovers (every stage of the
  Dockerfile carries the label `org.oneshelf.project=oneshelf`, which is how it finds them), and on Docker also
  build cache older than two days. It never removes an image a container still uses, and never a volume, so
  your library, settings and backups are untouched. `ONESHELF_KEEP_OLD_IMAGES=yes` in `.env` keeps the old
  images instead. This does not clear images that earlier versions of the script left behind; see
  [§16](#16-where-the-disk-went-and-starting-again).
- Back up before updating. Migrations run on startup and are forward-only: a failed health check does not mean the
  database is unchanged. Do not check out an older commit against a newer database; see [§7](#7-upgrades) and restore
  a compatible backup or pre-migration snapshot if you must go back.

## 12. Uninstalling

`./uninstall.sh` stops and removes the containers and **keeps every byte of your library**; `./install.sh` brings it
back. `./uninstall.sh --delete-data` also deletes the data: it lists exactly which directories it will remove and only
proceeds if you type the confirmation sentence in full. Automatic deletion is limited to the five default
`deploy/volumes/` directories. Custom, symlinked and overlapping paths are refused; review and remove custom storage
yourself. A failure to remove a directory is reported as a failure, never as success.

## 13. Running Compose yourself

The scripts are a convenience, not a requirement. The Compose file is `deploy/compose.yaml`. After the first
`./install.sh` has prepared configuration, directories and ownership, from the repository root:

```sh
# Podman
podman compose --env-file .env -f deploy/compose.yaml build
podman compose --env-file .env -f deploy/compose.yaml up -d
podman compose --env-file .env -f deploy/compose.yaml logs -f
podman compose --env-file .env -f deploy/compose.yaml down          # keeps volumes

# Docker
docker compose --env-file .env -f deploy/compose.yaml build
docker compose --env-file .env -f deploy/compose.yaml up -d
docker compose --env-file .env -f deploy/compose.yaml logs -f
docker compose --env-file .env -f deploy/compose.yaml down
```

Standalone `podman-compose` and `docker-compose` providers implementing the current Compose specification are detected
too. Legacy Docker Compose v1 is not a supported target. Configuration lives in `.env` at the repository root, not in
`deploy/`: always pass `--env-file .env`. Relative bind paths resolve relative to `deploy/`. The container runs as an
unprivileged user (uid 10001) and exposes a healthcheck on `/api/ready`.

The scripts prefer Podman when both are present; choose Docker with `ONESHELF_RUNTIME=docker ./install.sh` (use the same
prefix for update and uninstall). The Linux deployment uses host networking so the application sees the real client IP;
it binds only to loopback by default and shares the host network namespace. Docker Desktop is not a verified path.

## 14. Legacy deployment storage

Pre-release images stored plugins and backups inside the data directory, despite exposing separate mounts. The scripts
stop before new mounts could hide those files. If that check fails, inspect the runtime error first. For an actual
legacy install: stop it with `./uninstall.sh`, back up all five host directories, and copy the contents of
`<data-path>/plugins` and `<data-path>/backups` into the configured plugin and backup host directories **only when
those destinations are empty**. Use `podman unshare` for rootless-owned files. Never merge or overwrite populated
destinations. Rename the original subdirectories to `plugins.pre-release` and `backups.pre-release` to keep them, then
rerun `./install.sh`. These are file-location changes; database migrations still run only on startup. If unsure which
copies are authoritative, keep both and stop before moving anything.

## 15. Troubleshooting

- **`podman` or `docker` is installed but nothing happens.** Its service may not be running:
  `systemctl --user start podman.socket`, or `sudo systemctl start docker`.
- **OneShelf cannot write to its directories.** `install.sh` corrects ownership of its own directories through the
  runtime. If you moved them somewhere the container user cannot reach, point `ONESHELF_*_PATH` at a directory you own.
- **Something else is on port 8420.** Change `ONESHELF_PORT` in `.env` and run `./install.sh` again.
- **Look at the log.** `podman compose --env-file .env -f deploy/compose.yaml logs --tail=50`
- **It feels slow with one source.** `GET /api/diagnostics/traffic` shows, per source and host, what was sent, what came
  back, how long requests queued, and whether OneShelf has slowed itself down because a host answered 429 or 503.

## 16. Where the disk went, and starting again

Two different things fill a disk, and they are kept apart on purpose.

**Your library** is in `deploy/volumes/` on the host (or the folders you chose in `.env`): `content` is your
downloaded books, `data` the database and caches, `backups` the archives. Deleting a container never touches it.

```sh
du -sh deploy/volumes/*        # what your library takes
```

**The program** is images and build cache. Updates from before cleanup existed left one image behind each time, and
a few GB each adds up to tens of GB. See what is there, and remove what nothing uses:

```sh
podman system df               # or: docker system df
podman image prune -f --filter label=org.oneshelf.project=oneshelf    # unused OneShelf leftovers only
docker builder prune -f        # Docker only: all unused build cache
```

`podman system prune` and `docker system prune` remove every unused image on the machine, not just OneShelf's;
read what they list first.

**Starting again from nothing.** To throw the container and the library away and begin empty:

```sh
./uninstall.sh --delete-data   # lists exactly what it will delete, and asks you to type the confirmation
./install.sh                   # a brand-new, empty OneShelf; its content folder is chosen for you
```

To start the program again but keep your books, run `./uninstall.sh` (no flag) and then `./install.sh`.
