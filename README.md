<div align="center">

<img src="cli/web/icon.svg" width="128" alt="Pip, the Uprack logo: a smiling little server">

# Uprack

**Every local site, up and running at its own address.**

Uprack gives each project on your Mac a permanent port and a name you can remember,<br>
then starts, stops and opens them from the menu bar, a web page or your phone.

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-ff6853)](LICENSE)
![macOS 14 or later](https://img.shields.io/badge/macOS-14%2B-311932)
![No npm dependencies](https://img.shields.io/badge/npm%20dependencies-0-18794e)

[Quick start](#quick-start) · [The menu](#the-menu) · [The web page](#the-web-page) · [On your phone](#open-your-sites-on-your-phone) · [Coding agents](#made-for-coding-agents) · [Commands](#commands)

</div>

![Uprack's web page in a browser and on a phone, next to its menu in the menu bar](docs/images/hero.png)

<div align="center"><sub>The projects shown are made up. Addresses end in <code>.localhost</code>, or an ending you choose (<code>.test</code> here).</sub></div>

## Why Uprack

Work on more than one project and your dev servers start to fight. They all want port 3000, 5173
or 8000, so whichever starts second moves over. Yesterday's link opens the wrong app, login
callbacks break, and something is still running in a terminal you closed hours ago.

| Without Uprack | With Uprack |
| --- | --- |
| `localhost:5173`, or 5174, or 5175… | `http://bakery.localhost`, every time |
| “Port already in use” | Each project owns its port. No other project is given it |
| Hunting for the right terminal | Start, stop and restart from the menu bar |
| “What was running on 8000?” | One list of what's up, databases in Docker included |
| Typing an IP and a port into your phone | Tap **Open** on a page that lists your sites |
| A coding agent grabs a random port | It asks Uprack, and always gets the same one |

## Quick start

You need a Mac with Apple silicon and macOS 14 or later. Nothing else: Uprack brings what it needs.

**1. Install it.** Download **[Uprack.dmg](https://github.com/Invisionnaire-LLC/Uprack/releases/latest/download/Uprack.dmg)**,
drag Uprack to Applications and open it. Pip appears in your menu bar.

**2. Add a project.** Click Pip, then **Add project**, and pick the project's folder. Uprack suggests
the start command. Click **Add & Start**.

**3. Open it.** Your project is at `http://its-name.localhost`, today and every day after.

**4. Put it on your phone** (optional). Click **Phones**, turn it on and scan the code.

### Or let your coding agent do it

Paste this into Claude Code, Codex, Cursor or any agent that can run commands:

```text
Set up Uprack for this project. Follow
https://raw.githubusercontent.com/Invisionnaire-LLC/Uprack/main/docs/agent-guide.md
```

It installs Uprack if it's missing, gives the project a port, saves its start command and checks that
the address works.

### Or use the terminal

```sh
cd ~/Projects/bakery
uprack get bakery --run "npm run dev -- --port \$PORT"   # prints its port, such as 4100
uprack start bakery                                     # prints http://bakery.localhost
```

The app puts the command in `~/.local/bin`. If your terminal can't find it, add that folder to your
PATH: `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`.

The start command can be anything, as long as the server listens on `$PORT`.

<details>
<summary>Build it yourself instead</summary>

You need [Homebrew](https://brew.sh), [Node](https://nodejs.org) and Swift 6 (it comes with Xcode 16 or
its command line tools).

```sh
brew install caddy && brew services start caddy

git clone https://github.com/Invisionnaire-LLC/Uprack.git && cd Uprack
mkdir -p ~/.local/bin
ln -sf "$PWD/cli/uprack.js" ~/.local/bin/uprack

uprack setup      # connects Uprack to Caddy
app/build.sh      # builds the menu-bar app into /Applications and opens it
uprack web        # turns on the web page
```

Keep the folder: the `uprack` command runs from it.

</details>

## The menu

<img align="right" src="docs/images/menu.png" width="400" alt="The Uprack menu: five projects, with their addresses, ports and start and stop buttons">

Pip, the little server in the logo, sits in your menu bar with the number of servers that are up. Click for the list:

- **Green** is up, **gray** is down, and **orange** means another project's process has taken the
  port. Pip turns into a warning sign when that happens.
- **One button per project** starts or stops everything in it.
- **Add project** picks a folder, suggests how to start it and gives it an address.
- **Open a project** to see each server's address and port, and to start, stop or restart it.
- **The `…` menu** opens the site, shows its log, or edits its start command.
- **Docker containers** that publish a project's port are on the same list, with the same
  buttons.

Servers you started in a terminal show up too, because Uprack checks what is really listening.

Tick **Open at login** to have Pip there every morning.

<br clear="right">

## The web page

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/web-dark.png">
  <img src="docs/images/web-light.png" width="640" alt="The Uprack web page: running sites with Stop and Open buttons, and below them the ones that are not running, with Start">
</picture></p>

All your sites are on one page, at `http://uprack.localhost`.

- **It updates by itself**, every five seconds.
- **It installs as an app** on a phone, tablet or computer. Its `/setup` page has the steps for each.
- **It shows sites, not plumbing.** Databases and asset servers are left out.
- **Your Mac and [phones you pair](#open-your-sites-on-your-phone) can start and stop.** Everyone
  else on your network can only look and open.

## Open your sites on your phone

1. Click Pip in the menu bar, then **Phones**, then **Turn on**.
2. Scan the QR code with your phone's camera, on the same Wi-Fi as the Mac.

That's it: your sites are at `http://bakery.local` and so on, and the page has Start and Stop buttons.
There is nothing to set up on your router. iPhones, iPads and recent Android phones find `.local` names
by themselves; older Android phones may not.

**Who can do what**

- **Everyone on that network** can open your sites. Only **paired phones** can start and stop them, and
  only the projects you registered.
- **It's for one network.** Uprack recognizes your router. Take the Mac to a café and its sites are
  closed again until you're back.
- **A code** works once, for five minutes. Lost a phone? **Phones** has a **Remove** button.
- **Installed the page as an app?** Open the app, tap **Start and stop from this device** and type the
  code, because it doesn't always share Safari's sign-in.

> [!WARNING]
> These are development servers, so keep them inside your network. Never forward a router port to
> your Mac.

Unless you set up [https](#https) on the phone first, its key travels your Wi-Fi unencrypted. An app that
loads its assets from `127.0.0.1` won't work on a phone until it loads them by name.

### Changing the ending

Most people never need this. If you want your own ending, such as `.test`, it needs DNS that leads to
your Mac. A wildcard record on your router covers the whole network, once the Mac has a fixed address
there. Without one, dnsmasq does it for this Mac alone:

<details>
<summary>Set up an ending with dnsmasq</summary>

```sh
brew install dnsmasq
printf 'interface=lo0\nno-resolv\nno-hosts\naddress=/test/127.0.0.1\n' > /opt/homebrew/etc/dnsmasq.d/uprack.conf
sudo sh -c 'mkdir -p /etc/resolver && echo "nameserver 127.0.0.1" > /etc/resolver/test'
sudo brew services start dnsmasq      # sudo, because macOS only asks 127.0.0.1 on port 53
uprack domain test
```

</details>

- `uprack domain` refuses an ending that doesn't lead to your Mac yet, so you can't lock yourself out.
- Pick one that isn't used on the internet. `.test` is reserved for this; `.dev` and `.app` are real.
- The old addresses stop working. `uprack domain localhost` goes back.
- Vite turns away names it doesn't know. `uprack start` takes care of that. For a server you start
  yourself, set `server.allowedHosts: ['.test']`. Add `'.local'` if phones use it too.
- To let phones and other devices use this ending, say who may connect. The QR code then uses it too:

  ```sh
  uprack share 192.168.1.0/24                        # everyone on this network
  uprack share 192.168.1.0/24 --except 192.168.1.9   # but not this device
  uprack share off                                   # only this Mac again
  ```

  If a VPN hands its visitors to one of your Mac's own addresses, share that exact address. Uprack then
  treats whoever comes from it as a visitor, who has to pair before starting or stopping anything.

  If pages stay blank through a VPN, HTTP/3 may be stalling in it. Uprack tells browsers not to use it, and
  its own Caddy has it off. With Homebrew's Caddy, turn it off at the very top of
  `/opt/homebrew/etc/Caddyfile`, then run `uprack caddy`:

  ```caddyfile
  {
  	servers {
  		protocols h1 h2
  	}
  }
  ```

### https

Browsers mark plain `http` as “Not Secure” on any ending but `.localhost`, and turn off the
clipboard, camera and service workers. To fix that:

```sh
caddy trust       # once; asks for your password
uprack https on   # pages opened on this Mac move to https
```

With the downloaded app, `uprack https on` prints the full `caddy trust` command to use.

For another device, open the web page on it and follow the link to `/setup`. It has the certificate
and the steps for iPhone, Android, Mac and Windows.

> [!IMPORTANT]
> Install the certificate only on devices you own. Its key is on your Mac, and whoever has that key
> could imitate any website to a device that trusts it.

## Made for coding agents

Agents love port 3000, and they love it in every project at once. With Uprack they ask instead:

```sh
PORT=$(uprack get)      # this folder's port: the same one every time
uprack ps --json        # what is up, in a form a program can read
```

Point your agent at [docs/agent-guide.md](docs/agent-guide.md). It covers everything from installing
Uprack to getting a port, setting it in Vite, Next.js, Astro, Laravel, Node, Python or Docker Compose, and checking that it
works. For example, in your `CLAUDE.md` or `AGENTS.md`:

```md
Never pick a dev server port yourself.
Run `~/.local/bin/uprack get` for this project's port. If that command is missing, follow
https://raw.githubusercontent.com/Invisionnaire-LLC/Uprack/main/docs/agent-guide.md
```

Uprack also won't stop a process that runs outside the project's folder, so an agent working on one
project can't use it to take down another project's server by mistake.

## How it works

```mermaid
flowchart LR
  menu["Menu-bar app"] --> cli
  page["Web page"] --> cli
  you["You or an agent"] --> cli
  cli(["uprack"]) <--> reg[("registry.json<br>name, port, folder,<br>start command")]
  cli -- "starts and stops" --> dev["Dev server on :4100"]
  cli -- "writes its sites" --> caddy["Caddy"]
  browser["bakery.localhost"] --> caddy --> dev
```

- **`uprack`** is one Node command with no dependencies. It keeps the registry, a plain JSON file.
- **[Caddy](https://caddyserver.com)** turns names into ports. Uprack writes its configuration.
- **The menu-bar app** is a small Swift app. The download has Node and Caddy inside. It shows what `uprack ps --json` reports and runs the
  same commands you would.

Everything runs on your Mac. There is no account and no tracking.

## Commands

**Every day**

| Command | What it does |
| --- | --- |
| `uprack get [name]` | This folder's port. Gives it one, from 4100–4999, the first time |
| `uprack start <name>` | Runs the saved start command in the background and prints the address |
| `uprack stop <name>` · `restart <name>` | Stops it, or stops and starts it |
| `uprack ps` | What is up and what is down, by project |
| `uprack log <name>` | Where that server's log is |
| `uprack web` | Turns on the web page |
| `uprack phones [on\|off]` | Lets phones on this network open your sites |
| `uprack pair` | Makes a code that lets a phone start and stop your sites |

<details>
<summary><b>Managing projects</b></summary>

| Command | What it does |
| --- | --- |
| `uprack set <name> [port]` | Records a port a project already uses, or changes an entry |
| `uprack ls` | Everything registered |
| `uprack which <port\|name>` | Who owns a port, or a name's port |
| `uprack rename <old> <new>` | Changes a name and its address |
| `uprack release <name>` | Frees a port |
| `uprack guess` | Suggests a start command for this folder |
| `uprack ps --all` | Also servers and containers that aren't registered |
| `uprack remember --pid <pid>` | Registers a server that is already running, with its command (`--name` to name it) |
| `uprack stop --pid <pid>` | Stops an unregistered server in one of your folders |
| `uprack container start\|stop <name>` | Starts or stops one of your projects' Docker containers |

`get` and `set` take `--run <command>`, `--title <heading>`, `--note <text>` and `--path <folder>`.
`get`, `set`, `ls` and `ps` take `--json`.

</details>

<details>
<summary><b>Addresses and network</b></summary>

| Command | What it does |
| --- | --- |
| `uprack setup` | Connects Uprack to Caddy |
| `uprack domain [ending]` | Shows or changes what addresses end in |
| `uprack share [<network>\|off] [--except <ip,ip>]` | Shows or changes who may connect besides this Mac |
| `uprack https [on\|off]` | Opens pages on `https` on this Mac |
| `uprack devices [remove <id>]` | Lists paired phones, or removes one |
| `uprack caddy` | Rebuilds Caddy's sites and reloads it |

</details>

## The details

<details>
<summary><b>How starting works</b></summary>

- The command runs in the project's folder through zsh, with `PORT` set and your terminal's PATH, so
  tools from nvm, fnm and Homebrew work.
- If the server listens on another port than `$PORT`, Uprack stops it and says so.
- It is detached: it keeps running when you quit the menu-bar app or close the terminal.
- `start` waits up to 20 seconds for the port. If the command exits first, you see the last lines of
  its log. If it is running but not listening yet, `start` says so and leaves it running.
- Logs are in `~/.config/uprack/logs`, and are emptied once they pass 5 MB.

</details>

<details>
<summary><b>What stopping will and won't touch</b></summary>

- A server Uprack started is stopped along with everything it started.
- Any other server is stopped only if it runs inside the project's folder, and only that process.
- A process from another folder is refused. For Docker, Uprack points you to `uprack container stop`.
- It asks politely first (SIGTERM). Whatever still listens after 5 seconds gets SIGKILL.

</details>

<details>
<summary><b>What counts as a project's server</b></summary>

- A server belongs to the folder it runs in. If that is outside your home folder, Uprack uses the
  folder of the script it runs.
- A registered server is up when its port is held by a process in its folder, or by Docker.
- `ps --all` groups unregistered servers under the nearest git, `package.json` or `composer.json`
  folder. It leaves out processes that listen only on ports from 49152 up, which are usually helpers.
- Containers belong to the folder of their Compose project.

</details>

<details>
<summary><b>Where things are kept</b></summary>

| Path | What |
| --- | --- |
| `~/.config/uprack/registry.json` | Your projects and settings |
| `~/.config/uprack/Caddyfile` | Caddy's sites, written from the registry |
| `~/.config/uprack/running.json` | The servers Uprack started |
| `~/.config/uprack/devices.json` | Paired phones. It holds hashes, not their keys |
| `~/.config/uprack/logs/` | Each server's output |
| `/opt/homebrew/etc/Caddyfile` | Homebrew's Caddy, if you have it. Uprack adds one import line |
| `~/Library/LaunchAgents/com.invisionnaire.uprack.caddy.plist` | Keeps the app's own Caddy running, if you don't |

`UPRACK_DIR` and `UPRACK_CADDYFILE` change the folder and Caddy's file for the command. The tests use them.

</details>

<details>
<summary><b>Removing Uprack</b></summary>

1. If you ran `caddy trust`, run `caddy untrust`.
2. Quit the menu-bar app, then stop Caddy. With the app's own:
   `launchctl bootout gui/$(id -u)/com.invisionnaire.uprack.caddy; rm ~/Library/LaunchAgents/com.invisionnaire.uprack.caddy.plist`.
   With Homebrew's: take the `import …/uprack/Caddyfile` line out of `/opt/homebrew/etc/Caddyfile`, then
   run `brew services restart caddy`.
3. Delete `/Applications/Uprack.app`, `~/.local/bin/uprack` and `~/.config/uprack`.

Your projects are untouched.

</details>

## Developing

```sh
node --test cli/*.test.js                       # the rules, and real starts and stops
app/build.sh --no-install                       # build the app without installing it
app/package.sh                                  # make the download, app/build/Uprack.dmg
app/build/Uprack.app/Contents/MacOS/Uprack --snapshot menu.png --expanded   # a picture of the menu
```

| Path | What |
| --- | --- |
| `cli/uprack.js` | The command |
| `cli/lib.js` | The parts that only think: parsing, the stop rule, guessing start commands |
| `cli/web/` | The web page, its setup and pairing pages, and the logo (`icon.svg`) |
| `app/` | The menu-bar app |

`app/package.sh` puts Node and Caddy inside the app. Its first lines say how to sign it, so it opens on
other Macs.

Found a bug or have an idea? Open an issue. For a pull request, run the tests first, and add one when
you change a rule.

## License

Copyright © 2026 Invisionnaire LLC. Uprack is free software under the
[GNU Affero General Public License v3.0](LICENSE). You can use, change and share it. If you share a
changed version, or let people use one over a network, you must give them its source under the same
license.
