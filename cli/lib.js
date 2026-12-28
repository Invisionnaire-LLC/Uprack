'use strict';
const { createHash, randomBytes, randomInt } = require('node:crypto');
// Pure helpers for uprack: parsing lsof/ps/docker output, the safety rule for
// what may be stopped, and the shape `uprack ps --json` prints. No I/O here.

const path = require('node:path');

const inside = (dir, parent) => !!dir && !!parent && (dir === parent || dir.startsWith(parent.endsWith('/') ? parent : parent + '/'));

/** A project's address: its name plus the ending set with `uprack domain` (default: localhost). */
const hostOf = (registry, name) => `${name}.${registry.domain || 'localhost'}`;

/** `lsof -nP -iTCP -sTCP:LISTEN -FpcnL` → one row per (pid, port). */
function parseLsofListen(text) {
  const rows = [];
  const seen = new Set();
  let pid = 0;
  let command = '';
  for (const line of String(text).split('\n')) {
    const tag = line[0];
    const val = line.slice(1);
    if (tag === 'p') { pid = Number(val); command = ''; }
    else if (tag === 'c') command = val;
    else if (tag === 'n') {
      const m = val.match(/:(\d+)$/);
      if (!m || !pid) continue;
      const port = Number(m[1]);
      const key = `${pid}:${port}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ pid, command, port });
    }
  }
  return rows;
}

/** `lsof -a -d cwd -p <pids> -Fn` → pid → working folder. */
function parseLsofCwd(text) {
  const out = new Map();
  let pid = 0;
  for (const line of String(text).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n' && pid) out.set(pid, line.slice(1));
  }
  return out;
}

/** `ps -o pid=,comm=` or `ps -o pid=,command=` → pid → rest of the line. */
function parsePs(text) {
  const out = new Map();
  for (const line of String(text).split('\n')) {
    const m = line.match(/^\s*(\d+)\s(.*)$/);
    if (m) out.set(Number(m[1]), m[2].trim());
  }
  return out;
}

/**
 * Where a process "runs from": its cwd when that is inside home, else the folder of the
 * first absolute script path inside home in its command line (`node /…/tool.mjs` run from /).
 */
function effectiveDir(cwd, command, home) {
  if (inside(cwd, home) && cwd !== home) return cwd;
  for (const token of String(command || '').split(/\s+/).slice(1)) {
    if (token.startsWith('/') && inside(token, home) && !inside(token, path.join(home, 'Library'))) {
      return path.dirname(token);
    }
  }
  return cwd || '';
}

/** The rule for what uprack may list as unregistered and may stop by pid. */
function isUserProcess({ dir, exe }, home) {
  if (!inside(dir, home) || dir === home) return false;
  if (inside(dir, path.join(home, 'Library'))) return false;
  if (/\.app\//.test(String(exe || ''))) return false;
  return true;
}

/**
 * The project a folder belongs to: the nearest git root at or above it (below home), else
 * the nearest folder with package.json or composer.json, else the folder itself.
 */
function projectFolder(dir, home, exists) {
  const up = (marks) => {
    for (let d = dir; inside(d, home) && d !== home; d = path.dirname(d)) {
      if (marks.some((f) => exists(path.join(d, f)))) return d;
    }
    return null;
  };
  return up(['.git']) || up(['package.json', 'composer.json']) || dir;
}

const DOCKER_COMMANDS = /^(com\.docker|vpnkit|docker)/;

/** Who holds a registered entry's port. */
function classify(entry, listener, dockerPorts) {
  if (dockerPorts.has(entry.port) || DOCKER_COMMANDS.test(listener.command || '')) return 'docker';
  if (inside(listener.dir, entry.path)) return 'process';
  return 'other';
}

/** `docker ps -a --format '{{json .}}'` → containers with their compose folder. */
function parseDocker(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    let c;
    try { c = JSON.parse(line); } catch { continue; }
    const labels = String(c.Labels || '');
    const m = labels.match(/(?:^|,)com\.docker\.compose\.project\.working_dir=([^,]*)/);
    // Published ports; a stopped container has none in Ports, but Docker Desktop keeps them in a label.
    const published = [...String(c.Ports || '').matchAll(/:(\d+)->/g), ...labels.matchAll(/desktop\.docker\.io\/ports\/\d+\/\w+=[^,]*:(\d+)/g)];
    const ports = [...new Set(published.map((x) => Number(x[1])))].sort((a, b) => a - b);
    out.push({ name: c.Names, state: c.State, status: c.Status || '', ports, folder: m ? m[1] : '' });
  }
  return out;
}

/**
 * Everything the menu shows: the registered servers, grouped by folder, each with the Docker
 * container that publishes its port. A group's title is its folder's name, unless one of its
 * servers has a `title`. With `all`, also the folders' other Compose containers
 * and servers running in home that are not registered.
 * listeners: [{pid, port, command, dir, exe, commandLine}]
 */
function buildPs({ registry, listeners, containers, running = {}, home, exists = () => false, dockerUp = true, all = false }) {
  const entries = Object.entries(registry.projects || {});
  const registeredPorts = new Set(entries.map(([, p]) => p.port));
  const dockerPorts = new Set(containers.filter((c) => c.state === 'running').flatMap((c) => c.ports));
  const byPort = new Map();
  for (const l of listeners) if (!byPort.has(l.port)) byPort.set(l.port, l);

  const groups = new Map();
  const group = (dir) => {
    if (!groups.has(dir)) groups.set(dir, { path: dir, title: path.basename(dir) || dir, servers: [], containers: [] });
    return groups.get(dir);
  };

  for (const [name, p] of entries) {
    const l = byPort.get(p.port);
    const kind = l ? classify(p, l, dockerPorts) : null;
    const started = running[name];
    const g = group(p.path || '');
    if (p.title) g.title = p.title;
    g.servers.push({
      name,
      port: p.port,
      url: `http://${hostOf(registry, name)}`,
      note: p.note || '',
      run: p.run || '',
      up: kind === 'process' || kind === 'docker',
      conflict: kind === 'other',
      listener: l ? { pid: l.pid, command: l.commandLine || l.command, dir: l.dir, kind } : null,
      startedByUprack: !!(started && l && kind === 'process'),
      container: null,
    });
  }

  // A container publishing a registered port belongs to that server's row (a running one first).
  const claimed = new Set();
  for (const g of groups.values()) {
    for (const s of g.servers) {
      const c = [...containers].sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'))
        .find((x) => x.ports.includes(s.port) && !claimed.has(x.name));
      if (!c) continue;
      claimed.add(c.name);
      s.container = { name: c.name, state: c.state, status: c.status };
    }
  }

  const registeredDirs = new Set(entries.map(([, p]) => p.path));
  for (const c of all ? containers : []) {
    if (claimed.has(c.name)) continue;
    if (!inside(c.folder, home) || c.folder === home) continue;
    if (c.state !== 'running' && !registeredDirs.has(c.folder)) continue;
    group(c.folder).containers.push({ name: c.name, state: c.state, status: c.status, ports: c.ports });
  }

  const unregistered = new Map();
  for (const l of all ? listeners : []) {
    if (registeredPorts.has(l.port) || dockerPorts.has(l.port) || DOCKER_COMMANDS.test(l.command || '')) continue;
    if (!isUserProcess(l, home)) continue;
    const row = unregistered.get(l.pid) || { pid: l.pid, ports: [], command: l.commandLine || l.command, dir: l.dir, folder: projectFolder(l.dir, home, exists) };
    row.ports.push(l.port);
    unregistered.set(l.pid, row);
  }

  const live = (g) => g.servers.some((s) => s.up) || g.containers.some((c) => c.state === 'running');
  const projects = [...groups.values()]
    .map((g) => ({ ...g, servers: g.servers.sort((a, b) => a.port - b.port) }))
    .sort((a, b) => Number(live(b)) - Number(live(a)) || a.title.localeCompare(b.title));
  // A process listening only on ports the system hands out at random (49152 and up) is a
  // helper (an MCP server, a debugger), not a dev server someone opens.
  const EPHEMERAL = 49152;
  for (const [pid, row] of unregistered) if (row.ports.every((p) => p >= EPHEMERAL)) unregistered.delete(pid);

  return {
    projects,
    unregistered: [...unregistered.values()].map((r) => ({ ...r, ports: r.ports.sort((a, b) => a - b) })).sort((a, b) => a.folder.localeCompare(b.folder)),
    docker: dockerUp,
    upCount: projects.reduce((n, g) => n + g.servers.filter((s) => s.up && s.listener?.kind === 'process').length, 0),
    conflicts: projects.reduce((n, g) => n + g.servers.filter((s) => s.conflict).length, 0),
  };
}

/** A start command to offer (never run without the user saving it). */
function guessRun(dir, exists, readFile) {
  const pkgPath = path.join(dir, 'package.json');
  if (exists(pkgPath)) {
    try {
      const { scripts = {} } = JSON.parse(readFile(pkgPath));
      const script = ['dev', 'start'].find((s) => scripts[s]);
      if (script) {
        const has = (...files) => files.some((f) => exists(path.join(dir, f)));
        const [tool, dashes] = has('pnpm-lock.yaml') ? ['pnpm', ''] : has('yarn.lock') ? ['yarn', ''] : has('bun.lockb', 'bun.lock') ? ['bun run', ''] : ['npm run', '-- '];
        const port = portFlag(scripts[script]);
        return `${tool} ${script}${port && ` ${dashes}${port}`}`;
      }
    } catch { /* not JSON */ }
  }
  if (exists(path.join(dir, 'artisan'))) return 'php artisan serve --port=$PORT';
  const launch = path.join(dir, '.claude', 'launch.json');
  if (exists(launch)) {
    try {
      const cfg = JSON.parse(readFile(launch)).configurations?.[0];
      if (cfg?.runtimeExecutable) return [cfg.runtimeExecutable, ...(cfg.runtimeArgs || [])].map(shellQuote).join(' ');
    } catch { /* not JSON */ }
  }
  return '';
}

/** What to add to a package script so it listens on $PORT. Next, Nuxt and most Node servers read it themselves. */
function portFlag(script) {
  if (/[;&|]|--port|\s-p\s/.test(script)) return ''; // several commands, or a port already chosen
  const words = script.trim().split(/\s+/).filter((w) => !/^(npx|bunx|cross-env|\w+=\S*)$/.test(w));
  if (words[0] === 'vite' && !['build', 'preview'].includes(words[1])) return '--port $PORT --strictPort';
  if (words[0] === 'astro' || (words[0] === 'ng' && words[1] === 'serve')) return '--port $PORT';
  return '';
}

/** `netstat -rn -f inet` → the routers this Mac reaches over Wi-Fi or a cable, not through a VPN. */
function parseRouters(text) {
  return [...String(text).matchAll(/^default\s+(\d+\.\d+\.\d+\.\d+)\s+\S+\s+(en\d+)/gm)].map((m) => ({ router: m[1], iface: m[2] }));
}

const isPrivate = (ip) => /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip);

/** The network an address is on: 192.168.1.20 with 255.255.255.0 → 192.168.1.0/24. */
function subnetOf(address, netmask) {
  const mask = netmask.split('.').map(Number);
  const bits = mask.reduce((n, byte) => n + byte.toString(2).replace(/0/g, '').length, 0);
  return `${address.split('.').map((byte, i) => byte & mask[i]).join('.')}/${bits}`;
}

/** An interface's own address on its router's network. It may have others, like one a VPN hands its visitors to. */
function addressToward(addresses, router) {
  return addresses.find((a) => a.family === 'IPv4' && subnetOf(a.address, a.netmask) === subnetOf(router, a.netmask));
}

function shellQuote(s) {
  s = String(s);
  return /^[\w@%+=:,./$-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * A shell command that runs a process again: its exact arguments when known, else the line
 * ps printed with each word quoted as needed (arguments that held spaces cannot be recovered).
 */
function commandOf(argv, line) {
  const words = Array.isArray(argv) && argv.length ? argv : String(line || '').split(/\s+/).filter(Boolean);
  return words.map(shellQuote).join(' ');
}

/** The command `remember` saves: the process's own line, run from where it ran. */
function rememberRun(commandLine, dir, folder) {
  return dir && dir !== folder ? `cd ${shellQuote(dir)} && ${commandLine}` : commandLine;
}

/**
 * What the web page lists: servers a person can open, and the ones that are down.
 * isSite(server) says whether a running one answers with a page (a database or an asset server
 * does not). Down, that can't be asked: a project's helpers are the ones without a start command.
 * Only names and titles, as anyone the addresses are shared with can read this.
 */
function sitesOf(ps, isSite, own) {
  const sites = ps.projects.flatMap((g) => {
    const shown = g.servers.filter((s) => s.name !== own && (s.up ? isSite(s) : !s.container && (s.run || g.servers.length === 1)));
    return shown.map((s) => ({ name: s.name, title: shown.length === 1 ? g.title : `${g.title} · ${s.name}`, up: s.up, canStart: !s.up && !s.conflict && !!s.run, canStop: s.up && s.listener?.kind === 'process' }));
  });
  return sites.sort((a, b) => a.title.localeCompare(b.title));
}

// ---------- pairing ----------
// A phone trades a code from this Mac's menu for a key of its own. Only hashes are kept.

const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // none that look alike
const sha = (s) => createHash('sha256').update(s).digest('hex');
const cleanCode = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');

/** A new code, replacing any before it: good for one phone, five minutes and ten wrong tries. */
function newCode(data, now) {
  const code = Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
  data.code = { hash: sha(code), expires: now + 5 * 60_000, left: 10 };
  return { code, expires: data.code.expires };
}

/** The key for a phone that sent the right code, else null. `oldKey`: what it had, if it was paired before. */
function pairDevice(data, { code, name, oldKey }, now) {
  const c = data.code;
  if (!c || c.expires <= now) return null;
  if (sha(cleanCode(code)) !== c.hash) {
    if (--c.left <= 0) delete data.code;
    return null;
  }
  delete data.code;
  const key = randomBytes(32).toString('base64url');
  const before = deviceOf(data, oldKey);
  data.devices = data.devices.filter((d) => d !== before);
  data.devices.push({ id: randomBytes(4).toString('hex'), name, added: new Date(now).toISOString(), hash: sha(key) });
  return key;
}

const deviceOf = (data, key) => (key ? data.devices.find((d) => d.hash === sha(key)) : undefined);

/** What to call a device in the menu, from its browser's description of itself. */
function deviceName(userAgent = '') {
  const known = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows PC'], [/Macintosh/, 'Mac or iPad']];
  return known.find(([re]) => re.test(userAgent))?.[1] || 'Device';
}

module.exports = {
  parseRouters, isPrivate, subnetOf, addressToward,
  newCode, pairDevice, deviceOf, deviceName,
  hostOf, inside, parseLsofListen, parseLsofCwd, parsePs, effectiveDir, isUserProcess, projectFolder,
  classify, parseDocker, buildPs, guessRun, shellQuote, rememberRun, commandOf, sitesOf,
};
