# uprack: getting a dev port for a project

Instructions for a coding agent. You were sent here to give the current project a permanent
dev-server port and a `<name>.localhost` address. Follow the steps in order, starting with step 0
when `uprack` is not on this Mac yet.

## What uprack is

`uprack` is a command on this Mac (`~/.local/bin/uprack`) that hands out dev-server ports
so projects never collide. Each project gets one port, kept forever, recorded in
`~/.config/uprack/registry.json`. Caddy, running in the background, serves every
registered project at `http://<name>.localhost` (and `https://` once its certificate is
trusted), forwarding to that port.

This Mac may use another ending than `.localhost`: `uprack domain` prints it. Where this guide
says `.localhost`, use that ending; `.localhost` addresses then don't work, so never give one
out or write one down.

Rules:
- Never pick a port yourself, and never use framework defaults (3000, 5173, 8000, 8080…).
- Never edit `registry.json` or `~/.config/uprack/Caddyfile` by hand. Use the command.
- Always make the dev server fail if its port is taken (strict port), never silently move
  to another port. A moved port breaks the `.localhost` address.

## Steps

### 0. Install Uprack, if it is missing

Check: `ls -l ~/.local/bin/uprack`. If it's there, go to step 1.

Uprack needs a Mac with Apple silicon and macOS 14 or later (`uname -m` prints `arm64`; `sw_vers
-productVersion`). On anything else, stop and tell the user.

It adds an app to `/Applications` and a background web server (Caddy) on ports 80 and 443. If the user
only asked for a port, tell them that and get their OK. Then:

```bash
curl -fL -o /tmp/Uprack.dmg https://github.com/Invisionnaire-LLC/Uprack/releases/latest/download/Uprack.dmg
hdiutil attach -quiet -nobrowse -mountpoint /tmp/uprack-dmg /tmp/Uprack.dmg
spctl --assess --type execute -v /tmp/uprack-dmg/Uprack.app   # must say: accepted
ditto /tmp/uprack-dmg/Uprack.app /Applications/Uprack.app
hdiutil detach -quiet /tmp/uprack-dmg
open /Applications/Uprack.app
```

The app sets itself up when it opens. Wait for it:

```bash
for i in $(seq 30); do curl -sf -o /dev/null http://uprack.localhost && break; sleep 1; done
~/.local/bin/uprack ps
```

If the page doesn't answer, run `/Applications/Uprack.app/Contents/Helpers/node
/Applications/Uprack.app/Contents/Resources/cli/uprack.js setup`: it prints what is wrong, such as another
web server on port 80. Don't stop that one without asking.

If `uprack` alone is not found, use `~/.local/bin/uprack` in the commands below. Don't edit the user's
shell files unless they ask.

### 1. Check whether the project already has a port

From the project root:

```bash
uprack ls
```

If the project's folder is in the list, use that name and port and skip to step 3.
If the project already runs on a fixed port it must keep (another service depends on it),
record that instead of getting a new one: `uprack set <name> <port>`.

### 2. Get a port

```bash
uprack get <name> --note "<one line: what this is>"
```

- `<name>` becomes the address: `myshop` → `http://myshop.localhost`. Use short lowercase
  words with dashes. Leave it out to use the folder name.
- It prints only the port number. Running it again from the same folder always prints the
  same number.
- `--json` prints `{name, port, url, path, new}` if you need more than the number.

**Several servers in one project** (frontend + API, Laravel + Vite, etc.): get one port per
server, each with its own name:

```bash
uprack get myshop          # the app people open
uprack get myshop-api      # → http://myshop-api.localhost
```

### 3. Pin the dev server to that port

Write the port into the project's own config, so it is used every time without anyone
running uprack again. Use the matching recipe:

**Vite (React, Vue, Svelte, SvelteKit, Solid…)**: `vite.config.*`
```js
server: { port: 4100, strictPort: true }
```
Vite accepts `*.localhost` hosts by default. With another ending, add
`allowedHosts: ['.<ending>']` to `server`; add `'.local'` too if the user opens the site on a phone and
starts it outside Uprack.

**Next.js**: `package.json`
```json
"dev": "next dev -p 4100"
```
and in `next.config.*`, so dev assets load through the name:
```js
allowedDevOrigins: ['myshop.localhost', 'myshop.local']   // .local: on a phone
```

**Astro**: `astro.config.*` → `server: { port: 4100 }`

**Laravel**: `package.json` / Composer script or docs: `php artisan serve --port=4100`,
and in `.env`: `APP_URL=http://myshop.localhost`. For its Vite dev server, get a second
port (`uprack get myshop-vite`) and set `server: { port: <that>, strictPort: true }` in
`vite.config.js`.

**Node / Express / Fastify / Hono**: `.env` → `PORT=4100`, and make sure the code reads
`process.env.PORT`.

**Python (FastAPI / Django / Flask)**: `uvicorn app:app --port 4100`,
`python manage.py runserver 4100`, `flask run --port 4100`. Put it in the project's run
script, Makefile or `.env`, wherever the project starts its server.

**Docker Compose**: map the assigned port on the host side:
```yaml
ports:
  - "4100:3000"   # host:container — only the left side comes from uprack
```
Databases and other containers that the browser never opens do not need an Uprack name,
but if they publish a host port, get one so it cannot collide (`uprack get myshop-db`).

Anything else: find where the dev server's port is set, set it to the assigned port, and
turn on its "fail if taken" option if it has one.

### 4. Save the start command

Save the command that starts this server, so the Uprack menu-bar app and `uprack start`
can run it. It runs in the project folder through a login zsh, with `PORT` set to the
assigned port:

```bash
uprack set myshop --run "pnpm dev"
uprack set myshop-api --run "cd api && php artisan serve --port=\$PORT"
```

Check it: `uprack start myshop` (prints the address once the port answers; its output goes
to `~/.config/uprack/logs/myshop.log`), then `uprack stop myshop`.

### 5. Write it down in the project

Add a short note to the project's `CLAUDE.md` (create a "Dev server" section) or README:

```md
## Dev server
Port 4100, assigned by uprack (`uprack help`).
Open http://myshop.localhost. Don't change the port; run `uprack which myshop` to check it.
```

### 6. Check it works

Start the dev server, then:

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://myshop.localhost/
```

A `200` (or the app's normal redirect code) means it's working. A `502` means Caddy is fine
but nothing is listening on the port: the dev server did not start on the assigned port.
If the name doesn't answer at all, see "If something is wrong" below.

### 7. Tell the user

Report the name, the port and the address, e.g.
"`myshop` has port 4100 → http://myshop.localhost". If you installed Uprack, also say that it's in the
menu bar, that "Open at login" in its menu keeps it there, and that **Phones** in the same menu puts the
sites on their phone.

## Command reference

| Command | What it does |
| --- | --- |
| `uprack get [name]` | Port for this project; assigns one the first time |
| `uprack set <name> <port>` | Record a port a project already uses |
| `uprack ls` | Everything assigned (● = something is listening now) |
| `uprack which <port\|name>` | Who owns a port, or a name's port |
| `uprack rename <old> <new>` | Change a project's name and address |
| `uprack release <name>` | Free a port (only when the project is gone, and only if the user asks) |
| `uprack domain` | What addresses end in (don't change it unless the user asks) |
| `uprack https` | Whether pages open on `https` on this Mac; `http` keeps working for curl and scripts |
| `uprack share` | Who may open the addresses besides this Mac (don't change it unless the user asks) |
| `uprack caddy` | Rebuild Caddy's sites and reload |
| `uprack ps [--json]` | Registered servers, up or down, with their containers (`--all` adds unregistered servers) |
| `uprack start <name>` / `stop` / `restart` | Run the saved start command in the background, or stop it |
| `uprack stop --pid <pid>` | Stop an unregistered server in one of your project folders |
| `uprack remember --pid <pid> [--name n]` | Register a running server, saving its own command line as `run` |
| `uprack container start\|stop <name>` | Start or stop one of your projects' Docker containers |
| `uprack web` | Turn on the page that lists every site (`http://uprack.<ending>`) |
| `uprack phones [on\|off]` | Let phones on this network open the sites as `<name>.local` (only if the user asks) |
| `uprack pair` / `uprack devices` | Let a phone start and stop from that page, or list and remove phones (only if the user asks) |
| `uprack log <name>` | Path of a server's log |
| `uprack guess [--path dir]` | Suggest a start command for a folder |

Options for `get`: `--path <dir>` (default: current folder), `--note <text>`, `--json`,
`--run <command>`. `uprack set <name> --run <command>` changes the start command of a
registered server (`--run ""` clears it). `--title <text>`, on both, changes the heading of the project's
folder in the menu, which is otherwise the folder's name. Stop only touches a process running inside the
project's folder; it refuses Docker's backend and other folders' servers.

The Uprack menu-bar app (`/Applications/Uprack.app`) shows all of this and has Start /
Stop buttons. Source and full docs:
https://github.com/Invisionnaire-LLC/Uprack; this file lives there as `docs/agent-guide.md`.

## If something is wrong

- **`uprack: command not found`**: use the full path `~/.local/bin/uprack`.
- **Name doesn't answer at all**: Caddy isn't running. Open the Uprack app, which starts its own. If
  Uprack was built from a clone: `brew services start caddy`, then
  `uprack caddy`.
- **`https://` shows a certificate warning**: the user must run `caddy trust` once (it asks
  for their Mac password). Don't try to do it for them; use `http://` meanwhile.
- **`"<name>" already belongs to <other folder>`**: another project has that name. Pick a
  different name with `uprack get <new-name>`.
- **Port already in use when starting**: run `uprack which <port>` and `lsof -nP -iTCP:<port>`
  to see what holds it. Don't switch ports; tell the user.
