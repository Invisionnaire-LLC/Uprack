'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('./lib.js');

const HOME = '/Users/me';

test('parses lsof listen output, one row per pid and port', () => {
  const text = ['p40241', 'cnode', 'Lme', 'f20', 'n127.0.0.1:5182', 'f21', 'n[::1]:5182', 'p9', 'ccaddy', 'f3', 'n*:443', 'f4', 'n*:4100'].join('\n');
  assert.deepEqual(L.parseLsofListen(text), [
    { pid: 40241, command: 'node', port: 5182 },
    { pid: 9, command: 'caddy', port: 443 },
    { pid: 9, command: 'caddy', port: 4100 },
  ]);
});

test('parses lsof cwd with spaces', () => {
  const m = L.parseLsofCwd('p1\nfcwd\nn/Users/me/Trail Maps Repos/x\np2\nfcwd\nn/\n');
  assert.equal(m.get(1), '/Users/me/Trail Maps Repos/x');
  assert.equal(m.get(2), '/');
});

test('effective dir falls back to a script path in home', () => {
  assert.equal(L.effectiveDir('/', '/usr/local/bin/node /Users/me/recipes/tools/c.mjs', HOME), '/Users/me/recipes/tools');
  assert.equal(L.effectiveDir('/Users/me/a', 'node x', HOME), '/Users/me/a');
  assert.equal(L.effectiveDir('/', '/usr/libexec/rapportd', HOME), '/');
});

test('isUserProcess refuses apps, Library and outside home', () => {
  assert.equal(L.isUserProcess({ dir: '/Users/me/a', exe: '/usr/local/bin/node' }, HOME), true);
  assert.equal(L.isUserProcess({ dir: '/Users/me/a', exe: '/Applications/Unity.app/Contents/MacOS/Unity' }, HOME), false);
  assert.equal(L.isUserProcess({ dir: '/Users/me/Library/Containers/x', exe: 'x' }, HOME), false);
  assert.equal(L.isUserProcess({ dir: '/', exe: '/opt/homebrew/bin/caddy' }, HOME), false);
  assert.equal(L.isUserProcess({ dir: HOME, exe: 'node' }, HOME), false);
});

test('classifies process, docker and a foreign listener as other', () => {
  const entry = { port: 4100, path: '/Users/me/Bakery' };
  assert.equal(L.classify(entry, { dir: '/Users/me/Bakery', command: 'php' }, new Set()), 'process');
  assert.equal(L.classify(entry, { dir: '/Users/me/Bakery/sub', command: 'php' }, new Set()), 'process');
  assert.equal(L.classify(entry, { dir: '/Users/me/BakeryX', command: 'node' }, new Set()), 'other');
  assert.equal(L.classify(entry, { dir: '/', command: 'com.docker.backend' }, new Set()), 'docker');
  assert.equal(L.classify(entry, { dir: '/', command: 'x' }, new Set([4100])), 'docker');
});

test('parses docker ps json with compose folder and host ports', () => {
  const line = JSON.stringify({ Names: 'trailmaps-db-1', State: 'running', Status: 'Up', Ports: '127.0.0.1:5436->5432/tcp, [::]:5436->5432/tcp', Labels: 'a=b,com.docker.compose.project.working_dir=/Users/me/Trail Maps,com.docker.compose.service=db' });
  assert.deepEqual(L.parseDocker(`${line}\nnot json\n`), [{ name: 'trailmaps-db-1', state: 'running', status: 'Up', ports: [5436], folder: '/Users/me/Trail Maps' }]);
  const stopped = JSON.stringify({ Names: 'app-1', State: 'exited', Ports: '', Labels: 'desktop.docker.io/ports.scheme=v2,desktop.docker.io/ports/8000/tcp=127.0.0.1:8000' });
  assert.deepEqual(L.parseDocker(stopped)[0].ports, [8000]);
});

test('docker failure yields no containers', () => {
  const ps = L.buildPs({ registry: { projects: {} }, listeners: [], containers: L.parseDocker(''), home: HOME, dockerUp: false });
  assert.deepEqual(ps.projects, []);
  assert.equal(ps.docker, false);
});

test('buildPs groups entries by folder, keeps stopped containers only for registered folders', () => {
  const P = '/Users/me/Bakery';
  const registry = { projects: {
    bakery: { port: 4100, path: P }, 'bakery-vite': { port: 5186, path: P },
    'bakery-db': { port: 5436, path: P }, other: { port: 4101, path: '/Users/me/Other' },
  } };
  const listeners = [
    { pid: 1, port: 4100, command: 'php', commandLine: 'php artisan serve', dir: P, exe: '/opt/homebrew/bin/php' },
    { pid: 2, port: 5436, command: 'com.docker.backend', dir: '/', exe: '/Applications/Docker.app/Contents/MacOS/com.docker.backend' },
    { pid: 3, port: 4101, command: 'node', commandLine: 'node x', dir: '/Users/me/Elsewhere', exe: 'node' },
    { pid: 4, port: 5182, command: 'node', commandLine: 'node vite', dir: '/Users/me/recipes/web', exe: '/usr/local/bin/node' },
    { pid: 4, port: 5183, command: 'node', commandLine: 'node vite', dir: '/Users/me/recipes/web', exe: '/usr/local/bin/node' },
    { pid: 5, port: 56590, command: 'Unity', dir: '/Users/me/game', exe: '/Applications/Unity.app/Contents/MacOS/Unity' },
    { pid: 6, port: 60919, command: 'node', commandLine: 'node slack-mcp', dir: '/Users/me/recipes', exe: '/usr/local/bin/node' },
  ];
  const containers = [
    { name: 'bakery-postgres', state: 'running', status: 'Up', ports: [5436], folder: P },
    { name: 'bakery-old', state: 'exited', status: 'Exited', ports: [], folder: P },
    { name: 'shop-db', state: 'running', status: 'Up', ports: [5432], folder: '/Users/me/shop' },
    { name: 'dead', state: 'exited', status: 'Exited', ports: [], folder: '/Users/me/dead' },
  ];
  const ps = L.buildPs({ registry, listeners, containers, home: HOME, exists: (p) => p === '/Users/me/recipes/package.json', all: true });
  assert.deepEqual(ps.projects.map((g) => g.title), ['Bakery', 'shop', 'Other']);
  const bakery = ps.projects[0];
  assert.deepEqual(bakery.servers.map((s) => [s.name, s.up, s.listener?.kind ?? null]), [
    ['bakery', true, 'process'], ['bakery-vite', false, null], ['bakery-db', true, 'docker'],
  ]);
  assert.deepEqual(bakery.containers.map((c) => c.name), ['bakery-old'], 'bakery-postgres is claimed by bakery-db');
  assert.deepEqual(bakery.servers[2].container, { name: 'bakery-postgres', state: 'running', status: 'Up' });
  assert.equal(bakery.servers[0].container, null);
  assert.equal(ps.projects[2].servers[0].conflict, true);
  assert.equal(ps.upCount, 1);
  assert.equal(ps.conflicts, 1);
  assert.deepEqual(ps.unregistered, [{ pid: 4, ports: [5182, 5183], command: 'node vite', dir: '/Users/me/recipes/web', folder: '/Users/me/recipes' }]);
});

test('addresses end in .localhost unless the registry has a domain', () => {
  const url = (domain) => L.buildPs({ registry: { domain, projects: { web: { port: 4100, path: '/Users/me/web' } } }, listeners: [], containers: [], home: HOME }).projects[0].servers[0].url;
  assert.equal(url(undefined), 'http://web.localhost');
  assert.equal(url('inv'), 'http://web.inv');
});

test('buildPs without all lists only registered servers and their own containers', () => {
  const P = '/Users/me/Bakery';
  const ps = L.buildPs({
    registry: { projects: { bakery: { port: 4100, path: P }, 'bakery-db': { port: 5436, path: P } } },
    listeners: [{ pid: 4, port: 5182, command: 'node', commandLine: 'node vite', dir: '/Users/me/recipes', exe: '/usr/local/bin/node' }],
    containers: [
      { name: 'bakery-postgres', state: 'running', status: 'Up', ports: [5436], folder: P },
      { name: 'bakery-redis', state: 'running', status: 'Up', ports: [6379], folder: P },
      { name: 'shop-db', state: 'running', status: 'Up', ports: [5432], folder: '/Users/me/shop' },
    ],
    home: HOME,
  });
  assert.deepEqual(ps.projects.map((g) => g.title), ['Bakery']);
  assert.deepEqual(ps.projects[0].containers, []);
  assert.equal(ps.projects[0].servers[1].container.name, 'bakery-postgres');
  assert.deepEqual(ps.unregistered, []);
});

test('guessRun picks the package manager, artisan, then launch.json', () => {
  const files = new Map();
  const exists = (p) => files.has(p);
  const read = (p) => files.get(p);
  files.set('/p/package.json', '{"scripts":{"dev":"vite"}}');
  files.set('/p/pnpm-lock.yaml', '');
  assert.equal(L.guessRun('/p', exists, read), 'pnpm dev --port $PORT --strictPort');
  files.delete('/p/pnpm-lock.yaml');
  assert.equal(L.guessRun('/p', exists, read), 'npm run dev -- --port $PORT --strictPort');
  const npm = (scripts) => { files.set('/p/package.json', JSON.stringify({ scripts })); return L.guessRun('/p', exists, read); };
  assert.equal(npm({ dev: 'NODE_ENV=x vite dev' }), 'npm run dev -- --port $PORT --strictPort');
  assert.equal(npm({ dev: 'astro dev' }), 'npm run dev -- --port $PORT');
  assert.equal(npm({ start: 'ng serve' }), 'npm run start -- --port $PORT');
  for (const own of ['next dev', 'node server.js', 'vite --port 3000', 'vite & node api.js', 'vite build']) assert.equal(npm({ dev: own }), 'npm run dev', own);
  files.clear();
  files.set('/p/artisan', '');
  assert.equal(L.guessRun('/p', exists, read), 'php artisan serve --port=$PORT');
  files.clear();
  files.set('/p/.claude/launch.json', '{"configurations":[{"runtimeExecutable":"node","runtimeArgs":["server/main.ts","--data dir"]}]}');
  assert.equal(L.guessRun('/p', exists, read), "node server/main.ts '--data dir'");
  files.clear();
  assert.equal(L.guessRun('/p', exists, read), '');
});

test('commandOf quotes exact arguments, or each word of a ps line', () => {
  assert.equal(L.commandOf(['node', '-e', "listen(1)", '/a b/c.js']), `node -e 'listen(1)' '/a b/c.js'`);
  assert.equal(L.commandOf(null, "node -e require('x').listen(1)"), `node -e 'require('\\''x'\\'').listen(1)'`);
  assert.equal(L.commandOf([], 'pnpm dev'), 'pnpm dev');
});

test('rememberRun keeps the folder it ran from', () => {
  assert.equal(L.rememberRun('node vite', '/Users/me/recipes/web', '/Users/me/recipes'), "cd /Users/me/recipes/web && node vite");
  assert.equal(L.rememberRun('node vite', '/Users/me/A B', '/Users/me'), "cd '/Users/me/A B' && node vite");
  assert.equal(L.rememberRun('pnpm dev', '/Users/me/a', '/Users/me/a'), 'pnpm dev');
});

test('the network this Mac is on: its routers without VPNs, and its range', () => {
  const routes = 'default            link#24            UCSg                utun6\ndefault            192.168.1.1        UGScIg                en0\ndefault 10.8.0.1 UGSc utun4\n192.168.1/24 link#11 UCS en0\n';
  assert.deepEqual(L.parseRouters(routes), [{ router: '192.168.1.1', iface: 'en0' }]);
  assert.equal(L.subnetOf('192.168.1.20', '255.255.255.0'), '192.168.1.0/24');
  assert.equal(L.subnetOf('10.5.9.200', '255.255.252.0'), '10.5.8.0/22');
  assert.deepEqual(['10.0.0.1', '172.16.0.1', '172.31.9.9', '192.168.0.1'].map(L.isPrivate), [true, true, true, true]);
  assert.deepEqual(['8.8.8.8', '172.32.0.1', '100.64.0.1', '192.169.0.1'].map(L.isPrivate), [false, false, false, false]);
});

test('the address on the router\'s network wins over an extra one listed first', () => {
  const extra = { family: 'IPv4', address: '10.200.0.1', netmask: '255.255.255.255' };
  const own = { family: 'IPv4', address: '192.168.1.20', netmask: '255.255.255.0' };
  assert.equal(L.addressToward([{ family: 'IPv6', address: 'fe80::1', netmask: 'ffff::' }, extra, own], '192.168.1.1'), own);
  assert.equal(L.addressToward([extra], '192.168.1.1'), undefined);
});

test('a pairing code works once, for five minutes, and ten wrong tries end it', () => {
  const data = { devices: [] };
  const pair = (code, now, oldKey) => L.pairDevice(data, { code, name: 'iPhone', oldKey }, now);
  assert.equal(pair('', 0), null, 'no code was made');
  const { code } = L.newCode(data, 0);
  assert.match(code, /^[A-HJKMNP-Z2-9]{8}$/);
  assert.ok(!JSON.stringify(data).includes(code), 'only its hash is kept');
  assert.equal(pair(code, 5 * 60_000), null, 'expired');
  assert.equal(pair('WRONG', 1), null);
  const key = pair(` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`, 1);
  assert.equal(L.deviceOf(data, key).name, 'iPhone');
  assert.ok(!JSON.stringify(data).includes(key), 'only its hash is kept');
  assert.equal(pair(code, 2), null, 'used');
  for (const no of [undefined, '', 'x', L.deviceOf(data, key).hash]) assert.equal(L.deviceOf(data, no), undefined);

  const again = pair(L.newCode(data, 3).code, 4, key);
  assert.equal(data.devices.length, 1, 'pairing again replaces its old key');
  assert.equal(L.deviceOf(data, key), undefined);
  assert.ok(L.deviceOf(data, again));

  const guessed = L.newCode(data, 5).code;
  for (let i = 0; i < 10; i++) assert.equal(pair('GUESS', 6), null);
  assert.equal(pair(guessed, 6), null);
});

test('sitesOf lists what opens in a browser, and hides helpers and the page itself', () => {
  const s = (name, up, more = {}) => ({ name, up, run: '', container: null, ...more });
  const ps = { projects: [
    { title: 'Shop', servers: [s('shop', true, { run: 'x', listener: { kind: 'process' } }), s('shop-vite', true), s('shop-db', true, { container: {} })] },
    { title: 'Down', servers: [s('down', false, { run: 'x' }), s('down-vite', false), s('down-db', false, { container: {} })] },
    { title: 'Alone', servers: [s('alone', false)] },
    { title: 'Two', servers: [s('two', true, { listener: { kind: 'docker' } }), s('two-api', true)] },
    { title: 'Uprack', servers: [s('uprack', true, { run: 'x' })] },
  ] };
  const sites = L.sitesOf(ps, (x) => !/-(vite|db)$/.test(x.name), 'uprack');
  assert.deepEqual(sites.map((x) => [x.name, x.title, x.up]), [
    ['alone', 'Alone', false], ['down', 'Down', false], ['shop', 'Shop', true], ['two', 'Two · two', true], ['two-api', 'Two · two-api', true],
  ]);
  assert.deepEqual(sites.map((x) => [x.canStart, x.canStop]), [[false, false], [true, false], [false, true], [false, false], [false, false]],
    'start needs a command; stop needs a process of the project, not Docker');
});
