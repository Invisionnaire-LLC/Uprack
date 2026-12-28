#!/usr/bin/env node
// uprack — one place on this Mac that hands out dev-server ports.
//
// A project asks for a port once (`uprack get`), keeps it forever, and is
// reachable at http(s)://<name>.localhost through Caddy (`uprack domain` changes the ending).
//
//   Registry: ~/.config/uprack/registry.json   (source of truth)
//   Caddy:    ~/.config/uprack/Caddyfile        (generated from the registry)

'use strict';
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const dns = require('node:dns/promises');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const L = require('./lib.js');

const DIR = process.env.UPRACK_DIR || path.join(os.homedir(), '.config', 'uprack');
const REGISTRY = path.join(DIR, 'registry.json');
const LOCK = path.join(DIR, '.lock');
const SITES = path.join(DIR, 'Caddyfile');
const BREW_CADDYFILE = process.env.UPRACK_CADDYFILE || '/opt/homebrew/etc/Caddyfile';
/** Uprack.app when this runs from inside the downloaded one, which brings its own node and caddy. */
const APP = __dirname.match(/^(.*\.app)\/Contents\/Resources\/cli$/)?.[1];
const HELPERS = APP && path.join(APP, 'Contents', 'Helpers');
/** Runs the app's own caddy, on a Mac without Homebrew's. */
const AGENT = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.invisionnaire.uprack.caddy.plist');
const caddyMain = () => (fs.existsSync(BREW_CADDYFILE) || !fs.existsSync(AGENT) ? BREW_CADDYFILE : SITES);
const DEFAULT_RANGE = [4100, 4999];

const err = (...a) => console.error(...a);
const die = (msg) => { err(`uprack: ${msg}`); process.exit(1); };

// ---------- registry ----------

function load() {
  if (!fs.existsSync(REGISTRY)) return { range: DEFAULT_RANGE, projects: {} };
  const data = JSON.parse(fs.readFileSync(REGISTRY, 'utf8'));
  data.range ||= DEFAULT_RANGE;
  data.projects ||= {};
  return data;
}

function save(data) {
  const sorted = Object.fromEntries(Object.entries(data.projects).sort(([, a], [, b]) => a.port - b.port));
  const tmp = `${REGISTRY}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...data, projects: sorted }, null, 2) + '\n');
  fs.renameSync(tmp, REGISTRY);
}

let holding = false;
process.on('exit', () => { if (holding) fs.rmSync(LOCK, { recursive: true, force: true }); }); // die() skips finally

// Two projects asking at the same moment must not get the same port.
function withLock(fn) {
  fs.mkdirSync(DIR, { recursive: true });
  const start = Date.now();
  for (;;) {
    try { fs.mkdirSync(LOCK); holding = true; break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const held = fs.statSync(LOCK, { throwIfNoEntry: false });
      if (!held) continue; // released just now
      const age = Date.now() - held.mtimeMs;
      if (age > 10_000) { fs.rmSync(LOCK, { recursive: true, force: true }); continue; }
      if (Date.now() - start > 15_000) die(`registry is locked (${LOCK})`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try { return fn(); } finally { fs.rmSync(LOCK, { recursive: true, force: true }); holding = false; }
}

// ---------- helpers ----------

function listeningPorts() {
  const r = spawnSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' });
  const ports = new Set();
  for (const line of (r.stdout || '').split('\n')) {
    const m = line.match(/^n.*:(\d+)$/);
    if (m) ports.add(Number(m[1]));
  }
  return ports;
}

function slug(s) {
  const out = String(s).toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').replace(/\.{2,}/g, '.');
  if (!out) die(`"${s}" is not a usable name`);
  return out;
}

const hostOf = (name) => L.hostOf(load(), name);

/** A folder's real place: running servers report that one, not a symlink to it. */
function folder(p) {
  const full = path.resolve(p);
  return fs.existsSync(full) ? fs.realpathSync(full) : full;
}

function findByPath(data, dir) {
  return Object.entries(data.projects).find(([, p]) => p.path === dir)?.[0];
}

function pickPort(data) {
  const taken = new Set(Object.values(data.projects).map((p) => p.port));
  const busy = listeningPorts();
  const [min, max] = data.range;
  for (let p = min; p <= max; p++) if (!taken.has(p) && !busy.has(p)) return p;
  die(`no free port left in ${min}-${max}`);
}

/** This Mac's own addresses, minus those opened with `uprack share`: a VPN can hand over its visitors from one of them. */
const myAddresses = ({ share }) => Object.values(os.networkInterfaces()).flat().filter((a) => !share?.allow?.some((s) => s.replace(/\/32$/, '') === a.address));

/** On this Mac, pages opened over http move to https. Only pages: scripts and curl keep the http they asked for. */
function toHttps(data) {
  const mine = myAddresses(data).filter((a) => !a.internal && !a.address.startsWith('fe80')).map((a) => a.address);
  return `\t@page {\n\t\tprotocol http\n\t\tnot host *.localhost\n\t\theader Upgrade-Insecure-Requests 1\n\t\tremote_ip 127.0.0.0/8 ::1 ${mine.join(' ')}\n\t}\n\tredir @page https://{host}{uri} 302\n`;
}

/**
 * For visitors over a VPN. HTTP/3 stalled halfway through a page there (likely its packets, bigger than the tunnel's),
 * and browsers remember it for a month, so they are told to forget it. Compressed, a page is also far less to carry.
 */
const DELIVERY = '\theader >Alt-Svc clear\n\tencode zstd gzip\n';

/** Who Caddy answers: this Mac, plus the networks opened with `uprack share` and `uprack phones`. Everyone else is cut off. */
function guard({ share = {}, phones, https = false }) {
  const allow = ['127.0.0.0/8', '::1', ...(share.allow || []), ...(phones?.allow ? [phones.allow] : [])];
  const except = share.except?.length ? `\t@except remote_ip ${share.except.join(' ')}\n\tabort @except\n` : '';
  return `(uprack_guard) {\n${DELIVERY}\t@outside not remote_ip ${allow.join(' ')}\n\tabort @outside\n${except}${https ? toHttps({ share }) : ''}}\n`;
}

/** Settings for the app's own Caddy; Homebrew's keeps its own. Without the first it asks for a password out of nowhere; the second is no HTTP/3 (see DELIVERY). */
function caddyOptions() {
  return caddyMain() === SITES ? `{\n\tskip_install_trust\n\tservers {\n\t\tprotocols h1 h2\n\t}\n${process.env.UPRACK_CADDY_OPTIONS || ''}}\n\n` : '';
}

function writeCaddy(data) {
  const blocks = Object.entries(data.projects).map(([name, p]) => {
    const hosts = [L.hostOf(data, name), ...(data.phones ? [`${name}.local`] : [])];
    const sites = hosts.map((host) => `http://${host}, https://${host}`).join(', ');
    return `# ${(p.path || '(no path)').replace(/[\x00-\x1f\x7f]/g, '?')}\n${sites} {\n\ttls internal\n\timport uprack_guard\n\treverse_proxy localhost:${p.port}\n}\n`;
  });
  fs.writeFileSync(SITES, `# Generated by uprack. Do not edit; change the registry with \`uprack\`.\n\n${caddyOptions()}${guard(data)}\n${blocks.join('\n')}`);
}

function caddyBin() {
  if (spawnSync('which', ['caddy']).status === 0) return 'caddy';
  return APP ? path.join(HELPERS, 'caddy') : null;
}

/** true when Caddy took the sites, false when it did not, null when it is not set up. */
function reloadCaddy({ quiet = false } = {}) {
  const caddy = caddyBin();
  if (!caddy) { if (!quiet) err('uprack: caddy is not installed, names will not resolve yet'); return null; }
  const main = caddyMain();
  if (!fs.existsSync(main)) { if (!quiet) err(`uprack: ${main} missing, run \`uprack setup\``); return null; }
  const r = spawnSync(caddy, ['reload', '--config', main, '--adapter', 'caddyfile'], { encoding: 'utf8' });
  if (r.status !== 0) {
    if (!quiet) err(`uprack: caddy reload failed (is it running? \`brew services start caddy\`)\n${(r.stderr || '').trim().split('\n').slice(-3).join('\n')}`);
    return false;
  }
  return true;
}

function commit(data) { save(data); writeCaddy(data); return reloadCaddy(); }

/** For changes to who gets in: never says it is done while Caddy still goes by the old rules. */
function commitAccess(data) {
  if (commit(data) === false) die('saved, but Caddy did not load it, so if it is running the OLD rules still apply. Fix the problem above, then run: uprack caddy');
}

// Flags that always take the next argument, even an empty one (`--run ""` clears it).
const VALUE_FLAGS = new Set(['run', 'note', 'path', 'name', 'pid', 'title', 'except']);

function parseArgs(argv) {
  const flags = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split(/=(.*)/s);
      if (v !== undefined) flags[k] = v;
      else if (VALUE_FLAGS.has(k) && i + 1 < argv.length) flags[k] = argv[++i];
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}

// ---------- running servers ----------

const RUNNING = path.join(DIR, 'running.json');
const LOGS = path.join(DIR, 'logs');
const logPath = (name) => path.join(LOGS, `${name}.log`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 10_000, ...opts });

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** Servers uprack started, minus the ones whose process group is gone. */
function loadRunning() {
  let r = {};
  try { r = JSON.parse(fs.readFileSync(RUNNING, 'utf8')); } catch { /* none yet */ }
  for (const [n, v] of Object.entries(r)) if (!alive(v.pid)) delete r[n];
  return r;
}

/** Locked, as two servers may start or stop at the same moment. */
function updateRunning(change) {
  withLock(() => {
    const r = loadRunning();
    change(r);
    const tmp = `${RUNNING}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(r, null, 2) + '\n');
    fs.renameSync(tmp, RUNNING);
  });
}

/** Every TCP listener with its folder, executable and command line. */
function listeners() {
  const home = os.homedir();
  const rows = L.parseLsofListen(text('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-FpcnL']).stdout || '');
  const pids = [...new Set(rows.map((r) => r.pid))].join(',');
  if (!pids) return [];
  const cwd = L.parseLsofCwd(text('lsof', ['-a', '-d', 'cwd', '-p', pids, '-Fn']).stdout || '');
  const exe = L.parsePs(text('ps', ['-ww', '-o', 'pid=,comm=', '-p', pids]).stdout || '');
  const cmd = L.parsePs(text('ps', ['-ww', '-o', 'pid=,command=', '-p', pids]).stdout || '');
  return rows.map((r) => ({
    ...r,
    exe: exe.get(r.pid) || '',
    commandLine: cmd.get(r.pid) || r.command,
    dir: L.effectiveDir(cwd.get(r.pid) || '', cmd.get(r.pid), home),
  }));
}

function snapshot({ all = false } = {}) {
  const d = text('docker', ['ps', '-a', '--format', '{{json .}}']);
  return L.buildPs({
    all,
    registry: load(),
    listeners: listeners(),
    containers: d.status === 0 ? L.parseDocker(d.stdout) : [],
    dockerUp: d.status === 0,
    running: loadRunning(),
    home: os.homedir(),
    exists: fs.existsSync,
  });
}

/** A process's exact arguments, read by the Uprack app (ps joins them with spaces). */
function argvOf(pid) {
  const bins = [process.env.UPRACK_APP_BIN, '/Applications/Uprack.app/Contents/MacOS/Uprack',
    path.join(__dirname, '..', 'app', '.build', 'release', 'Uprack')].filter(Boolean);
  for (const bin of bins) {
    if (!fs.existsSync(bin)) continue;
    const r = text(bin, ['--argv', String(pid)]);
    if (r.status !== 0) continue;
    try { return JSON.parse(r.stdout); } catch { /* try the next */ }
  }
  return null;
}

function needName(pos, cmd) {
  if (!pos[0]) die(`usage: uprack ${cmd} <name>`);
  const name = slug(pos[0]);
  if (!load().projects[name]) die(`"${name}" is not registered (uprack ls)`);
  return name;
}

function tail(file, n = 20) {
  try { return fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-n).join('\n'); } catch { return ''; }
}

/** Vite answers only localhost names unless told otherwise; this lets our ending in. */
function viteHosts() {
  return { __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: `.${load().domain || 'local'}` }; // .local: `uprack phones`
}

/**
 * The PATH of the user's own terminal. nvm, fnm and the like set it in .zshrc, which a command started
 * from the menu would not read.
 */
function terminalPath() {
  if (process.stdin.isTTY) return process.env.PATH;
  const r = text('/bin/zsh', ['-ilc', 'print -rn -- "<uprack>$PATH</uprack>"'], { timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.stdout?.match(/<uprack>(.*)<\/uprack>/s)?.[1] || process.env.PATH;
}

/** Does any name with this ending lead to this Mac? Retries, as new DNS settings take a moment. */
async function resolvesHere(domain) {
  const mine = new Set(Object.values(os.networkInterfaces()).flat().map((a) => a.address));
  for (let i = 0; i < 10; i++) {
    const hit = await dns.lookup(`uprack-${process.pid}-${i}.${domain}`).catch(() => null);
    if (hit) return mine.has(hit.address);
    await sleep(500);
  }
  return false;
}

async function startEntry(name, entry) {
  fs.mkdirSync(LOGS, { recursive: true });
  const log = logPath(name);
  try { if (fs.statSync(log).size > 5 * 1024 * 1024) fs.truncateSync(log, 0); } catch { /* new log */ }
  fs.appendFileSync(log, `\n--- uprack start ${new Date().toISOString()} (port ${entry.port}): ${entry.run}\n`);
  const fd = fs.openSync(log, 'a');
  const child = spawn('/bin/zsh', ['-lc', `export PATH="$UPRACK_PATH"; unset UPRACK_PATH\n${entry.run}`], {
    cwd: entry.path,
    env: { ...viteHosts(), ...process.env, PORT: String(entry.port), UPRACK_PATH: terminalPath() },
    detached: true,
    stdio: ['ignore', fd, fd],
  });
  fs.closeSync(fd);
  let exited = null;
  child.on('exit', (code, signal) => { exited = signal || `exit ${code}`; });
  updateRunning((r) => { r[name] = { pid: child.pid, port: entry.port, started: new Date().toISOString() }; });

  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    await sleep(250);
    if (exited !== null) {
      updateRunning((r) => { if (r[name]?.pid === child.pid) delete r[name]; });
      // Started twice at once (the menu and a terminal, say): the other one got the port.
      if (listeningPorts().has(entry.port) && sharing(entry).length) return console.log(`http://${hostOf(name)}`);
      err(`uprack: ${name} stopped right away (${exited}). Last lines of ${log}:\n${tail(log)}`);
      process.exit(1);
    }
    if (listeningPorts().has(entry.port)) {
      child.unref();
      console.log(`http://${hostOf(name)}`);
      err(`started ${name} on port ${entry.port} (log: ${log})`);
      return;
    }
  }
  const elsewhere = portsOfGroup(child.pid);
  if (elsewhere.length) {
    await terminate({ pids: [child.pid], group: true });
    updateRunning((r) => { delete r[name]; });
    die(`${name} listens on port ${elsewhere.join(', ')} instead of ${entry.port}, so it was stopped. Its start command must use $PORT, for example by adding --port $PORT`);
  }
  child.unref();
  err(`uprack: ${name} is running but nothing listens on port ${entry.port} yet. Log: ${log}`);
}

/** The ports a process group listens on. */
function portsOfGroup(pgid) {
  const r = text('lsof', ['-nP', '-a', '-g', String(pgid), '-iTCP', '-sTCP:LISTEN', '-Fn']);
  return [...new Set([...(r.stdout || '').matchAll(/^n.*:(\d+)$/gm)].map((m) => Number(m[1])))];
}

/** Signal a process group uprack started, or single processes; then wait for the port to free. */
async function terminate({ pids, group, port }) {
  const send = (sig) => { for (const pid of pids) try { process.kill(group ? -pid : pid, sig); } catch { /* gone */ } };
  const gone = () => !pids.some(alive) && !(port && listeningPorts().has(port));
  send('SIGTERM');
  for (let i = 0; i < 20 && !gone(); i++) await sleep(250);
  if (!gone()) {
    send('SIGKILL');
    for (let i = 0; i < 8 && !gone(); i++) await sleep(250);
  }
  return gone();
}

/** The entry's own processes on its port: PHP's server, for one, has workers that all hold it. */
function sharing(entry) {
  const r = text('lsof', ['-nP', `-iTCP:${entry.port}`, '-sTCP:LISTEN', '-t']);
  const onPort = new Set((r.stdout || '').split('\n').filter(Boolean).map(Number));
  const cwd = L.parseLsofCwd(text('lsof', ['-a', '-d', 'cwd', '-p', [...onPort].join(','), '-Fn']).stdout || '');
  const cmd = L.parsePs(text('ps', ['-ww', '-o', 'pid=,command=', '-p', [...onPort].join(',')]).stdout || '');
  return [...onPort].filter((pid) => L.inside(L.effectiveDir(cwd.get(pid) || '', cmd.get(pid), os.homedir()), entry.path));
}

async function stopEntry(name, entry, { quietIfDown = false } = {}) {
  const running = loadRunning();
  const mine = running[name];
  const server = snapshot().projects.flatMap((g) => g.servers).find((s) => s.name === name);
  const l = server?.listener;
  if (l && l.kind === 'docker') die(`port ${entry.port} is a Docker container's; stop it with uprack container stop <container>`);
  if (l && l.kind === 'other') die(`port ${entry.port} is held by pid ${l.pid} from ${l.dir}, not ${entry.path}; not stopping it`);
  if (!mine && !l) { if (!quietIfDown) err(`${name} is not running`); return; }
  const ok = mine
    ? await terminate({ pids: [mine.pid], group: true, port: entry.port })
    : await terminate({ pids: sharing(entry), group: false, port: entry.port });
  updateRunning((r) => { delete r[name]; });
  if (!ok) die(`${name} did not stop (port ${entry.port} still in use)`);
  err(`stopped ${name}`);
}

async function stopPid(pid) {
  const row = snapshot({ all: true }).unregistered.find((u) => u.pid === pid);
  if (!row) die(`pid ${pid} is not one of your unregistered servers (uprack ps); not stopping it`);
  if (!(await terminate({ pids: [pid], group: false, port: row.ports[0] }))) die(`pid ${pid} did not stop`);
  err(`stopped pid ${pid}`);
}

// ---------- web page ----------

const WEB = 'uprack';

/** Does this running server answer with a page? Asked once per process; no answer is asked again later. */
const answers = new Map();
async function probe(s) {
  const key = `${s.name}:${s.listener.pid}`;
  const known = answers.get(key);
  if (known && Date.now() < known.until) return known.site;
  let site = false;
  let until = Infinity;
  try {
    const r = await fetch(`http://localhost:${s.port}/`, { redirect: 'manual', signal: AbortSignal.timeout(2500) });
    r.body?.cancel().catch(() => {});
    site = (r.status >= 300 && r.status < 400) || ([200, 401, 403].includes(r.status) && /html/.test(r.headers.get('content-type') || ''));
    if (r.status >= 500) until = Date.now() + 15_000;
  } catch {
    // Still starting, perhaps: list it meanwhile if it is something the user starts.
    if (s.listener.kind !== 'docker') { until = Date.now() + 15_000; site = !!s.run; }
  }
  answers.set(key, { site, until });
  return site;
}

// ---------- paired devices ----------

const DEVICES = path.join(DIR, 'devices.json');
const loadDevices = () => (fs.existsSync(DEVICES) ? JSON.parse(fs.readFileSync(DEVICES, 'utf8')) : { devices: [] });

/** Changes the paired devices, locked and in one step, and returns what `change` returns. */
function updateDevices(change) {
  return withLock(() => {
    const data = loadDevices();
    const result = change(data);
    const tmp = `${DEVICES}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, DEVICES);
    return result;
  });
}

const COOKIE = 'uprack_device';
const keyOf = (req) => String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
const isPaired = (req) => !!L.deviceOf(loadDevices(), keyOf(req));

/** A small request body; more than that is cut off. */
async function bodyOf(req) {
  let body = '';
  for await (const chunk of req) if ((body += chunk).length > 200) break;
  return body.slice(0, 200);
}

const WEB_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/setup': ['setup.html', 'text/html; charset=utf-8'],
  '/pair': ['pair.html', 'text/html; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/icon-180.png': ['icon-180.png', 'image/png'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
};
const MANIFEST = JSON.stringify({
  id: '/', name: 'Uprack', short_name: 'Uprack', description: 'The sites running on this Mac', start_url: '/', scope: '/', display: 'standalone',
  background_color: '#161817', theme_color: '#161817',
  icons: ['any', 'maskable'].flatMap((purpose) => [192, 512].map((n) => ({ src: `/icon-${n}.png`, sizes: `${n}x${n}`, type: 'image/png', purpose }))),
});

/** The certificate other devices must trust for https. Public: it holds no key. */
function rootCertificate() {
  // Not fetch(): Caddy refuses callers that look like a browser.
  return JSON.parse(text('curl', ['-sf', '-m', '3', 'http://localhost:2019/pki/ca/local']).stdout).root_certificate;
}

/** Did this request come from this Mac? Caddy puts the caller's address in X-Forwarded-For, over any it was sent. */
function fromThisMac(req) {
  const caller = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim().replace(/^::ffff:/, '');
  return myAddresses(load()).some((a) => a.address === caller);
}

/** Sent by the page itself, not by another website open in the same browser. */
function fromOurPage(req) {
  const { host, origin } = req.headers;
  const ours = [hostOf(WEB), ...(load().phones ? [`${WEB}.local`] : []), `127.0.0.1:${process.env.PORT}`, `localhost:${process.env.PORT}`];
  return ours.includes(host) && [`http://${host}`, `https://${host}`].includes(origin);
}

/** The page links with the ending it was opened with: phones know the sites as <name>.local. */
const endingFor = (req) => (/\.local$/.test(req.headers.host || '') ? 'local' : load().domain || 'localhost');

/** Runs `uprack start|stop <name>` on its own, as those exit when they fail. Resolves to an error text or ''. */
function runCommand(action, name) {
  return new Promise((resolve) => {
    const { PORT, __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS, ...env } = process.env; // ours, not that server's
    const child = spawn(process.execPath, [__filename, action, name], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => resolve(e.message));
    child.on('exit', (code) => setImmediate(() => {
      const ok = code === 0 && (action === 'stop' || stdout.trim()); // start prints the address once it answers
      resolve(ok ? '' : stderr.replace(/^uprack: /, '').trim() || `${action} failed`);
    }));
  });
}

// ---------- phones ----------

/** The home or office network this Mac is on, known by its router's hardware address. */
function network() {
  for (const { router, iface } of L.parseRouters(text('netstat', ['-rn', '-f', 'inet']).stdout)) {
    const own = L.addressToward(os.networkInterfaces()[iface] || [], router);
    const mac = () => text('arp', ['-n', router]).stdout?.match(/ at ([0-9a-f:]+) on /)?.[1];
    const id = mac() || (text('ping', ['-c', '1', '-t', '1', router]), mac());
    if (own && id && L.isPrivate(own.address)) return { router: id, address: own.address, allow: L.subnetOf(own.address, own.netmask) };
  }
  return null;
}

/**
 * Tells the network where <name>.local is, so phones find it without any setting on the router, and
 * lets only that network in. On any other network it does neither. Runs with the web page.
 */
function announce() {
  const running = new Map(); // "<name> <address>" → dns-sd
  let refused = false; // Caddy still goes by the old rules: try again
  const look = () => {
    const { phones, projects } = load();
    const here = phones ? network() : null;
    const home = here?.router === phones?.router ? here : null;
    const allow = home?.allow || '';
    if (phones && (refused || phones.allow !== allow)) {
      withLock(() => {
        const data = load();
        if (data.phones) { data.phones.allow = allow; refused = commit(data) === false; }
      });
    }
    const want = new Set(home ? Object.keys(projects).map((name) => `${name} ${home.address}`) : []);
    for (const [key, child] of running) if (!want.has(key)) child.kill();
    for (const key of want) {
      if (running.has(key)) continue;
      const [name, address] = key.split(' ');
      const child = spawn('dns-sd', ['-P', name, '_http._tcp', 'local', '80', `${name}.local`, address], { stdio: 'ignore' });
      running.set(key, child);
      for (const end of ['exit', 'error']) child.on(end, () => { if (running.get(key) === child) running.delete(key); });
    }
  };
  process.on('exit', () => { for (const child of running.values()) child.kill(); });
  look();
  setInterval(look, 10_000); // the Mac may have moved to another network
  fs.watchFile(REGISTRY, { interval: 1000 }, look);
}

/** The page at uprack.<ending>. Everyone `uprack share` lets in can look; only this Mac and paired devices can start and stop. */
function serveWeb(port) {
  let last = { at: 0 };
  const busy = new Set();
  const sites = async () => {
    const ps = snapshot();
    const up = ps.projects.flatMap((g) => g.servers).filter((s) => s.up && s.name !== WEB);
    const open = new Set((await Promise.all(up.map(async (s) => (await probe(s)) && s.name))).filter(Boolean));
    return L.sitesOf(ps, (s) => open.has(s.name), WEB);
  };
  const server = http.createServer(async (req, res) => {
    const send = (status, type, body) => res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' }).end(req.method === 'HEAD' ? '' : body);
    const { pathname } = new URL(req.url, 'http://uprack');
    try {
      if (req.method === 'POST' && pathname === '/pair') {
        if (!fromOurPage(req)) return send(403, 'text/plain', 'Only from this page');
        const code = await bodyOf(req);
        const key = updateDevices((d) => L.pairDevice(d, { code, name: L.deviceName(req.headers['user-agent']), oldKey: keyOf(req) }, Date.now()));
        if (!key) return send(403, 'text/plain', 'That code is wrong or no longer works.');
        const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
        res.setHeader('set-cookie', `${COOKIE}=${key}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Strict${secure}`);
        return send(200, 'text/plain', 'ok');
      }
      if (req.method === 'POST') {
        const [, action, name] = pathname.match(/^\/(start|stop)\/([a-z0-9.-]+)$/) || [];
        if (!action || name === WEB || !Object.hasOwn(load().projects, name)) return send(404, 'text/plain', 'Not found');
        if (!(fromThisMac(req) || isPaired(req)) || !fromOurPage(req)) return send(403, 'text/plain', 'Only from the page, on this Mac or a paired device');
        if (busy.has(name)) return send(409, 'text/plain', 'Already working on it');
        busy.add(name);
        const problem = await runCommand(action, name).finally(() => busy.delete(name));
        last = { at: 0 };
        return send(problem ? 500 : 200, 'text/plain', problem || 'ok');
      }
      if (!['GET', 'HEAD'].includes(req.method)) return send(405, 'text/plain', 'Not allowed');
      if (Object.hasOwn(WEB_FILES, pathname)) {
        const [file, type] = WEB_FILES[pathname];
        return send(200, type, fs.readFileSync(path.join(__dirname, 'web', file)));
      }
      if (pathname === '/manifest.webmanifest') return send(200, 'application/manifest+json', MANIFEST);
      if (pathname === '/uprack.crt') return send(200, 'application/x-x509-ca-cert', rootCertificate());
      if (pathname !== '/sites.json') return send(404, 'text/plain', 'Not found');
      // Several open pages share one look at the ports.
      if (Date.now() - last.at > 3000) last = { at: Date.now(), body: sites() };
      send(200, 'application/json', JSON.stringify({ control: fromThisMac(req) || isPaired(req), https: !!load().https, ending: endingFor(req), sites: await last.body }));
    } catch (e) {
      last = { at: 0 };
      err(e);
      send(500, 'text/plain', 'uprack could not answer');
    }
  });
  server.on('error', (e) => die(e.message));
  server.listen(port, '127.0.0.1', announce); // only the one that got the port announces
}

// ---------- commands ----------

/** Makes Homebrew's Caddy load uprack's sites. */
function hookIntoBrew() {
  const want = `import ${SITES}`;
  const current = fs.existsSync(BREW_CADDYFILE) ? fs.readFileSync(BREW_CADDYFILE, 'utf8') : '';
  if (current.includes(want)) return;
  fs.writeFileSync(BREW_CADDYFILE, `${current}${current && !current.endsWith('\n') ? '\n' : ''}# Local dev sites, managed by uprack\n${want}\n`);
  err(`added "${want}" to ${BREW_CADDYFILE}`);
}

/** What the downloaded app does each time it opens; quick when nothing changed since the last time. */
async function setupApp() {
  if (!/\/Applications\/[^/]+\.app$/.test(APP)) die('move Uprack to your Applications folder, then open it from there');
  // The command for the terminal and for coding agents. One that is already there (a clone's) stays.
  const bin = path.join(os.homedir(), '.local', 'bin', 'uprack');
  const mark = '# Written by Uprack.app';
  const old = fs.existsSync(bin) ? fs.readFileSync(bin, 'utf8') : '';
  if (!fs.lstatSync(bin, { throwIfNoEntry: false })?.isSymbolicLink() && (!old || old.includes(mark))) {
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, `#!/bin/sh\n${mark}\nexec ${L.shellQuote(process.execPath)} ${L.shellQuote(__filename)} "$@"\n`, { mode: 0o755 });
  }
  const stampFile = path.join(DIR, 'app-version');
  const stamp = `${APP} ${fs.statSync(__filename).mtimeMs}`;
  const isNew = !fs.existsSync(stampFile) || fs.readFileSync(stampFile, 'utf8') !== stamp;
  if (fs.existsSync(BREW_CADDYFILE)) {
    hookIntoBrew();
    if (!reloadCaddy()) process.exit(1);
  } else await ownCaddy(isNew);
  const page = load().projects[WEB];
  if (isNew || !page || !listeningPorts().has(page.port)) await commands.web([], {});
  fs.writeFileSync(stampFile, stamp);
}

/** Keeps the app's own caddy running, from login on. */
async function ownCaddy(restart) {
  const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const args = [path.join(HELPERS, 'caddy'), 'run', '--config', SITES, '--adapter', 'caddyfile'];
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${path.basename(AGENT, '.plist')}</string>
<key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join('')}</array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>StandardErrorPath</key><string>${xml(path.join(LOGS, 'caddy.log'))}</string>
</dict></plist>
`;
  const me = `gui/${process.getuid()}`;
  const label = `${me}/${path.basename(AGENT, '.plist')}`;
  const loaded = () => text('launchctl', ['print', label]).status === 0;
  const same = fs.existsSync(AGENT) && fs.readFileSync(AGENT, 'utf8') === plist;
  if (same && loaded() && !restart) return void reloadCaddy();
  if (loaded()) {
    text('launchctl', ['bootout', label]);
    for (let i = 0; i < 40 && loaded(); i++) await sleep(250);
  } else if (!process.env.UPRACK_CADDY_OPTIONS && await answersOn(80)) {
    die('another web server on this Mac already uses port 80 (Apache, nginx, Valet…). Stop it, then open Uprack again');
  }
  fs.mkdirSync(path.dirname(AGENT), { recursive: true });
  fs.mkdirSync(LOGS, { recursive: true });
  fs.writeFileSync(AGENT, plist);
  writeCaddy(load());
  const r = text('launchctl', ['bootstrap', me, AGENT]);
  if (r.status !== 0) die(`macOS did not start Caddy: ${(r.stderr || '').trim()}`);
  for (let i = 0; i < 20; i++) { if (reloadCaddy({ quiet: true })) return; await sleep(250); }
  die(`Caddy did not start. Last lines of its log:\n${tail(path.join(LOGS, 'caddy.log'), 5)}`);
}

const answersOn = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1');
  s.on('connect', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});

const commands = {
  // Port for this project: the one it already has, or a new one.
  get(pos, flags) {
    const dir = folder(flags.path || process.cwd());
    return withLock(() => {
      const data = load();
      let name = pos[0] ? slug(pos[0]) : findByPath(data, dir) || slug(path.basename(dir));
      const existing = data.projects[name];
      if (existing) {
        if (!pos[0] && existing.path && existing.path !== dir) {
          die(`"${name}" already belongs to ${existing.path}; pass a name: uprack get <name>`);
        }
        if (typeof flags.run === 'string') setRun(existing, flags.run);
        if (typeof flags.title === 'string') setTitle(data, existing, flags.title);
        if (typeof flags.run === 'string' || typeof flags.title === 'string') commit(data);
        out(name, existing, flags, false);
        return;
      }
      const entry = { port: pickPort(data), path: dir, created: new Date().toISOString().slice(0, 10) };
      if (flags.note) entry.note = String(flags.note);
      if (typeof flags.run === 'string' && flags.run) entry.run = flags.run;
      data.projects[name] = entry;
      if (typeof flags.title === 'string') setTitle(data, entry, flags.title);
      commit(data);
      out(name, entry, flags, true);
    });
  },

  // Record a port a project already uses (e.g. Laravel on 8000).
  set(pos, flags) {
    const [rawName, rawPort] = pos;
    if (!rawName) die('usage: uprack set <name> [port] [--path dir] [--run cmd] [--title text]');
    const name = slug(rawName);
    withLock(() => {
      const data = load();
      if (!rawPort && !data.projects[name]) die(`"${name}" is not registered; give a port: uprack set ${name} <port>`);
      const port = rawPort ? Number(rawPort) : data.projects[name].port;
      if (!Number.isInteger(port) || port < 1 || port > 65535) die(`bad port ${rawPort}`);
      const clash = Object.entries(data.projects).find(([n, p]) => p.port === port && n !== name);
      if (clash) die(`port ${port} already belongs to "${clash[0]}"`);
      const prev = data.projects[name] || { created: new Date().toISOString().slice(0, 10) };
      data.projects[name] = { ...prev, port, path: folder(flags.path || prev.path || process.cwd()) };
      if (flags.note) data.projects[name].note = String(flags.note);
      if (typeof flags.run === 'string') setRun(data.projects[name], flags.run);
      if (typeof flags.title === 'string') setTitle(data, data.projects[name], flags.title);
      commit(data);
      out(name, data.projects[name], flags, true);
    });
  },

  ls(pos, flags) {
    const data = load();
    const rows = Object.entries(data.projects);
    if (flags.json) return console.log(JSON.stringify(data.projects, null, 2));
    if (!rows.length) return console.log('No ports assigned yet. In a project folder: uprack get');
    const live = listeningPorts();
    const table = [['PORT', 'NAME', 'URL', 'UP', 'RUN', 'PATH'],
      ...rows.map(([n, p]) => [String(p.port), n, `http://${hostOf(n)}`, live.has(p.port) ? '●' : '', p.run ? '▸' : '', (p.path || '').replace(os.homedir(), '~')])];
    const w = table[0].map((_, i) => Math.max(...table.map((r) => r[i].length)));
    for (const r of table) console.log(r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd());
  },

  which(pos) {
    if (!pos[0]) die('usage: uprack which <port|name>');
    const data = load();
    const hit = /^\d+$/.test(pos[0])
      ? Object.entries(data.projects).find(([, p]) => p.port === Number(pos[0]))
      : [slug(pos[0]), data.projects[slug(pos[0])]];
    if (!hit || !hit[1]) die(`nothing registered for ${pos[0]}`);
    console.log(`${hit[0]}  port ${hit[1].port}  http://${hostOf(hit[0])}  ${hit[1].path || ''}`);
  },

  release(pos) {
    if (!pos[0]) die('usage: uprack release <name>');
    const name = slug(pos[0]);
    withLock(() => {
      const data = load();
      if (!data.projects[name]) die(`"${name}" is not registered`);
      const { port } = data.projects[name];
      delete data.projects[name];
      commit(data);
      err(`released ${name} (port ${port})`);
    });
  },

  rename(pos) {
    if (pos.length < 2) die('usage: uprack rename <old> <new>');
    const [a, b] = pos.map(slug);
    withLock(() => {
      const data = load();
      if (!data.projects[a]) die(`"${a}" is not registered`);
      if (data.projects[b]) die(`"${b}" already exists`);
      data.projects[b] = data.projects[a]; delete data.projects[a];
      commit(data);
      err(`renamed ${a} → ${b} (http://${hostOf(b)})`);
    });
  },

  // Write Caddy's main config so it loads uprack's sites.
  setup() {
    fs.mkdirSync(DIR, { recursive: true });
    withLock(() => { const data = load(); save(data); writeCaddy(data); });
    if (APP) return setupApp();
    hookIntoBrew();
    reloadCaddy();
  },

  // The ending of every address. Refuses one that does not lead to this Mac yet.
  async domain(pos) {
    if (!pos[0]) return console.log(load().domain || 'localhost');
    const domain = pos[0].toLowerCase().replace(/^\.+/, '');
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(domain)) die(`"${pos[0]}" is not a usable ending`);
    if (domain === 'local') die('phones get .local addresses with: uprack phones on');
    if (domain !== 'localhost' && !(await resolvesHere(domain))) {
      die(`*.${domain} does not lead to this Mac yet, so nothing was changed. Set up its DNS first (README, "Changing the ending")`);
    }
    withLock(() => {
      const data = load();
      if (domain === 'localhost') delete data.domain; else data.domain = domain;
      commit(data);
    });
    err(`addresses are now http://<name>.${domain}`);
  },

  // Who may open the addresses besides this Mac.
  share(pos, flags) {
    const show = ({ share }) => (share ? `${share.allow.join(', ')}${share.except?.length ? ` except ${share.except.join(', ')}` : ''}` : 'only this Mac');
    if (!pos[0]) return console.log(show(load()));
    const isRange = (s) => {
      const [ip, bits, extra] = s.split('/');
      const max = { 4: 32, 6: 128 }[net.isIP(ip)];
      return !!max && extra === undefined && (bits === undefined || (/^\d+$/.test(bits) && Number(bits) >= 8 && Number(bits) <= max));
    };
    const except = typeof flags.except === 'string' ? flags.except.split(',').map((s) => s.trim()).filter(Boolean) : [];
    if (pos[0] !== 'off') for (const s of [...pos, ...except]) if (!isRange(s)) die(`"${s}" is not a network or address, like 192.168.1.0/24`);
    withLock(() => {
      const data = load();
      if (pos[0] === 'off') delete data.share; else data.share = { allow: pos, ...(except.length && { except }) };
      commitAccess(data);
      err(`addresses answer: ${show(data) === 'only this Mac' ? show(data) : `this Mac and ${show(data)}`}`);
    });
  },

  // Pages on https: this Mac moves to it by itself, other devices once they trust the certificate.
  https(pos) {
    if (!pos[0]) return console.log(load().https ? 'on' : 'off');
    if (!['on', 'off'].includes(pos[0])) die('usage: uprack https [on|off]');
    if (pos[0] === 'on') {
      const [name] = Object.keys(load().projects);
      if (!name) die('register a project first');
      if (text('curl', ['-s', '-m', '8', '-o', '/dev/null', `https://${hostOf(name)}/`]).status !== 0) die(`this Mac does not trust Caddy's certificate yet, so nothing was changed. Run: ${caddyBin() === 'caddy' ? 'caddy' : L.shellQuote(caddyBin() || 'caddy')} trust`);
    }
    withLock(() => {
      const data = load();
      if (pos[0] === 'on') data.https = true; else delete data.https;
      commitAccess(data);
    });
    err(`https is ${pos[0]}`);
  },

  caddy() { const data = load(); writeCaddy(data); if (reloadCaddy()) err('caddy reloaded'); },

  // What is up right now: registered servers, their containers, and unregistered servers.
  ps(pos, flags) {
    const ps = snapshot({ all: !!flags.all });
    if (flags.json) return console.log(JSON.stringify(ps, null, 2));
    const home = os.homedir();
    for (const g of ps.projects) {
      console.log(`${g.title}  ${g.path.replace(home, '~')}`);
      for (const s of g.servers) {
        const state = s.conflict ? `taken by pid ${s.listener.pid}` : s.up ? (s.listener.kind === 'docker' ? 'up (docker)' : 'up') : 'down';
        console.log(`  ${s.up ? '●' : s.conflict ? '!' : '○'} ${s.name.padEnd(20)} :${String(s.port).padEnd(6)} ${state.padEnd(18)} ${s.url}`);
      }
      for (const c of g.containers) console.log(`  ${c.state === 'running' ? '●' : '○'} ${c.name.padEnd(20)} ${c.ports.map((p) => ':' + p).join(' ').padEnd(7)} docker ${c.state}`);
    }
    if (ps.unregistered.length) {
      console.log('Not registered');
      for (const u of ps.unregistered) console.log(`  ● ${u.folder.replace(home, '~')}  ${u.ports.map((p) => ':' + p).join(' ')}  pid ${u.pid}  ${u.command.slice(0, 80)}`);
    }
    if (!ps.docker) console.log('(Docker is not running; containers not shown)');
  },

  async start(pos) {
    const name = needName(pos, 'start');
    const entry = load().projects[name];
    if (!entry.run) die(`"${name}" has no start command; save one: uprack set ${name} --run "<command>"`);
    if (listeningPorts().has(entry.port)) die(`port ${entry.port} is already in use (uprack ps)`);
    if (!entry.path || !fs.existsSync(entry.path)) die(`folder ${entry.path} is missing`);
    await startEntry(name, entry);
  },

  async stop(pos, flags) {
    if (flags.pid !== undefined) return stopPid(Number(flags.pid));
    const name = needName(pos, 'stop');
    await stopEntry(name, load().projects[name]);
  },

  async restart(pos) {
    const name = needName(pos, 'restart');
    const entry = load().projects[name];
    if (!entry.run) die(`"${name}" has no start command; save one: uprack set ${name} --run "<command>"`);
    await stopEntry(name, entry, { quietIfDown: true });
    await startEntry(name, entry);
  },

  // The page listing every site. Registered like any project, so the menu shows it and starts it at login.
  async web(pos, flags) {
    if (flags.serve) return serveWeb(Number(process.env.PORT) || die('web --serve needs PORT'));
    // The app's folder is outside home, where uprack does not look for servers; its settings folder is not.
    const dir = APP ? DIR : path.join(__dirname, '..');
    const node = APP ? L.shellQuote(process.execPath) : 'node';
    withLock(() => {
      const data = load();
      const prev = data.projects[WEB];
      if (prev && !/ web --serve$/.test(prev.run)) die(`"${WEB}" already belongs to ${prev.path}`);
      data.projects[WEB] = { port: prev?.port || pickPort(data), created: new Date().toISOString().slice(0, 10), note: 'Web page listing every site', title: 'Web page', ...prev, path: dir, run: `${node} ${L.shellQuote(__filename)} web --serve` };
      commit(data);
    });
    const entry = load().projects[WEB];
    await stopEntry(WEB, entry, { quietIfDown: true });
    await startEntry(WEB, entry);
  },

  // Lets phones on this network open the sites as <name>.local, with nothing to set up on the router.
  async phones(pos, flags) {
    if (!pos[0]) {
      const { phones, domain, share, projects } = load();
      const away = !!phones && !phones.allow;
      const ready = !!projects[WEB] && !!((phones && !away) || (domain && share));
      if (flags.json) return console.log(JSON.stringify({ on: !!phones, away, ready }));
      return console.log(!phones ? 'off' : away ? 'on, but this is another network than the one it was turned on for' : `on: http://${WEB}.local, from ${phones.allow}`);
    }
    if (!['on', 'off'].includes(pos[0])) die('usage: uprack phones [on|off]');
    const here = pos[0] === 'on' ? network() : null;
    if (pos[0] === 'on' && !here) die('this Mac is not on a home or office network right now');
    withLock(() => {
      const data = load();
      if (here) data.phones = { router: here.router, allow: here.allow }; else delete data.phones;
      commitAccess(data);
    });
    const page = load().projects[WEB]; // it announces the names, and sees this change by itself
    if (here && !(page && listeningPorts().has(page.port))) await commands.web([], {});
    err(here ? `phones on this network can open http://${WEB}.local` : 'phones can no longer open your sites');
  },

  // A code that lets one phone start and stop from the web page. The menu shows it as a QR code.
  pair(pos, flags) {
    const { projects, domain, share, phones } = load();
    if (!projects[WEB]) die('phones use the web page; turn it on first: uprack web');
    const own = !!(domain && share); // an ending of their own that other devices can already open
    if (!own && phones && !phones.allow) die('this is another network than the one phones were turned on for. To use this one: uprack phones on');
    if (!own && !phones) die('phones can\'t open the page yet. Turn that on: uprack phones on');
    const { code, expires } = updateDevices((d) => L.newCode(d, Date.now()));
    const url = `http://${own ? hostOf(WEB) : `${WEB}.local`}/pair`;
    if (flags.json) return console.log(JSON.stringify({ url: `${url}#${code}`, code, expires }));
    console.log(`On the phone, open ${url} and enter ${code.slice(0, 4)}-${code.slice(4)}`);
    err('It works once, for 5 minutes.');
  },

  // Paired devices, and removing one.
  devices(pos, flags) {
    if (pos[0] === 'remove') {
      const gone = updateDevices((d) => {
        const device = d.devices.find((x) => x.id === pos[1]);
        d.devices = d.devices.filter((x) => x !== device);
        return device;
      });
      if (!gone) die('usage: uprack devices remove <id> (see uprack devices)');
      return err(`removed ${gone.name}; it can no longer start or stop anything`);
    }
    const list = loadDevices().devices.map(({ id, name, added }) => ({ id, name, added }));
    if (flags.json) return console.log(JSON.stringify(list));
    if (!list.length) return console.log('No paired devices. Pair one: uprack pair');
    for (const d of list) console.log(`${d.id}  ${d.name.padEnd(12)}  paired ${d.added.slice(0, 10)}`);
  },

  log(pos) {
    const name = needName(pos, 'log');
    console.log(logPath(name));
  },

  // Register a server that is already running, with its own command line as the start command.
  remember(pos, flags) {
    const pid = Number(flags.pid);
    const row = snapshot({ all: true }).unregistered.find((u) => u.pid === pid);
    if (!row) die(`pid ${flags.pid} is not an unregistered server (uprack ps)`);
    const name = slug(flags.name || path.basename(row.folder));
    withLock(() => {
      const data = load();
      if (data.projects[name]) die(`"${name}" already exists; pick another: --name <name>`);
      const port = row.ports[0];
      const clash = Object.entries(data.projects).find(([, p]) => p.port === port);
      if (clash) die(`port ${port} already belongs to "${clash[0]}"`);
      const run = L.rememberRun(L.commandOf(argvOf(pid), row.command), row.dir, row.folder);
      data.projects[name] = { port, path: row.folder, created: new Date().toISOString().slice(0, 10), run };
      commit(data);
      out(name, data.projects[name], flags, true);
    });
  },

  container(pos) {
    const [action, cname] = pos;
    if (!['start', 'stop'].includes(action) || !cname) die('usage: uprack container start|stop <container>');
    const known = snapshot({ all: true }).projects.some((g) =>
      g.containers.some((c) => c.name === cname) || g.servers.some((s) => s.container?.name === cname));
    if (!known) die(`"${cname}" is not one of your projects' containers (uprack ps)`);
    const r = spawnSync('docker', [action, cname], { encoding: 'utf8', timeout: 60_000 });
    if (r.status !== 0) die((r.stderr || r.error?.message || `docker ${action} failed`).trim());
    err(`${action === 'start' ? 'started' : 'stopped'} ${cname}`);
  },

  // A start command to offer for a folder; prints nothing when there is no good guess.
  guess(pos, flags) {
    const dir = path.resolve(flags.path || process.cwd());
    const g = L.guessRun(dir, fs.existsSync, (f) => fs.readFileSync(f, 'utf8'));
    if (g) console.log(g);
  },

  help() {
    console.log(`uprack — hands out dev-server ports and names them <name>.${load().domain || 'localhost'}

  uprack get [name]          port for this project (assigns one the first time)
                              prints only the port, so: PORT=$(uprack get)
      --json                  print name, port, url, path as JSON instead
      --path <dir>            project folder (default: current folder)
      --note <text>           remember what it is
      --run <cmd>             the command that starts it (also on set; "" clears it)
      --title <text>          heading for its folder in the menu and ps (also on set;
                              default: the folder's name, "" goes back to it)
  uprack set <name> <port>   record a port a project already uses
  uprack ls [--json]         everything assigned (● = something listening now)
  uprack which <port|name>   who owns a port, or a name's port
  uprack rename <old> <new>  change a project's name (and its URL)
  uprack release <name>      free a project's port
  uprack setup               hook the registry into Caddy
  uprack domain [ending]     show or change what addresses end in (default: localhost)
  uprack share [<network>|off] [--except <ip,ip>]
                              who may open the addresses besides this Mac (default: nobody)
  uprack https [on|off]      open pages on https on this Mac, and offer other devices the setup
  uprack caddy               rebuild Caddy's sites and reload

  uprack ps [--all] [--json]  what is up: registered servers and their containers
                              (--all: also unregistered servers and other containers)
  uprack start|stop|restart <name>
                              run the saved start command (--run) in the background, or stop it
  uprack stop --pid <pid>    stop an unregistered server in one of your folders
  uprack remember --pid <pid> [--name n]
                              register a running server with its command as --run
  uprack container start|stop <name>
                              start or stop one of your projects' containers
  uprack web                 turn on the page that lists every site (http://uprack.<ending>)
  uprack phones [on|off]     let phones on this network open the sites as <name>.local
  uprack pair                a code that lets a phone start and stop from that page
  uprack devices [remove <id>]
                              paired phones, or take one's access away
  uprack log <name>          path of a server's log
  uprack guess [--path dir]  suggest a start command for a folder

Ports come from ${DEFAULT_RANGE[0]}-${DEFAULT_RANGE[1]}. Registry: ${REGISTRY.replace(os.homedir(), '~')}`);
  },
};

function setRun(entry, run) {
  if (run) entry.run = run; else delete entry.run;
}

/** The heading of the entry's folder. Kept on one entry only, so the folder never has two. */
function setTitle(data, entry, title) {
  for (const p of Object.values(data.projects)) if (p.path === entry.path) delete p.title;
  if (title.trim()) entry.title = title.trim();
}

function out(name, p, flags, isNew) {
  if (flags.json) {
    console.log(JSON.stringify({ name, port: p.port, url: `http://${hostOf(name)}`, path: p.path, new: isNew }));
  } else {
    console.log(p.port);
    if (process.stderr.isTTY) err(`${isNew ? 'assigned' : 'already has'} ${p.port} → http://${hostOf(name)}`);
  }
}

const [cmd = 'help', ...rest] = process.argv.slice(2);
const fn = commands[cmd] || (['-h', '--help'].includes(cmd) ? commands.help : null);
if (!fn) die(`unknown command "${cmd}" (see uprack help)`);
const { flags, pos } = parseArgs(rest);
Promise.resolve(fn(pos, flags)).catch((e) => die(e.message));
