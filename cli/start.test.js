'use strict';
// Runs the real uprack against a temporary registry: start, stop and the refusals.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawnSync, spawn } = require('node:child_process');

const BIN = path.join(__dirname, 'uprack.js');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'uprack-')));
const env = { ...process.env, UPRACK_DIR: path.join(tmp, 'cfg'), UPRACK_CADDYFILE: path.join(tmp, 'missing') };
const dev = (...args) => spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', timeout: 40_000 });
const SERVER = `node -e "require('http').createServer((q,s)=>s.end('ok')).listen(process.env.PORT)"`;

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
const listening = (port) => spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).stdout.toString().trim() !== '';

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('start and stop a server in a folder with a space', async () => {
  const dir = path.join(tmp, 'a b');
  fs.mkdirSync(dir);
  const port = await freePort();
  assert.equal(dev('set', 'web', String(port), '--path', dir, '--run', SERVER).status, 0);
  const started = dev('start', 'web');
  assert.equal(started.status, 0, started.stderr);
  assert.equal(started.stdout.trim(), 'http://web.localhost');
  assert.ok(listening(port));
  const ps = JSON.parse(dev('ps', '--json').stdout);
  const s = ps.projects.flatMap((g) => g.servers).find((x) => x.name === 'web');
  assert.equal(s.up, true);
  assert.equal(s.startedByUprack, true);
  assert.equal(dev('start', 'web').status, 1, 'refuses a second start');
  const stopped = dev('stop', 'web');
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.equal(listening(port), false);
  assert.match(fs.readFileSync(path.join(tmp, 'cfg', 'logs', 'web.log'), 'utf8'), /uprack start .*port \d+/);
});

test('a command that dies at once fails start and is not left as running', async () => {
  const dir = path.join(tmp, 'dies');
  fs.mkdirSync(dir);
  const port = await freePort();
  dev('set', 'dies', String(port), '--path', dir, '--run', 'echo boom; exit 3');
  const r = dev('start', 'dies');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /boom/);
  const running = JSON.parse(fs.readFileSync(path.join(tmp, 'cfg', 'running.json'), 'utf8'));
  assert.equal(running.dies, undefined);
});

test('stop refuses a port held by a process from another folder', async () => {
  const mine = path.join(tmp, 'mine');
  const theirs = path.join(tmp, 'theirs');
  fs.mkdirSync(mine); fs.mkdirSync(theirs);
  const port = await freePort();
  dev('set', 'mine', String(port), '--path', mine, '--run', SERVER);
  const other = spawn(process.execPath, ['-e', `require('http').createServer().listen(${port})`], { cwd: theirs });
  try {
    for (let i = 0; i < 40 && !listening(port); i++) await new Promise((r) => setTimeout(r, 100));
    const r = dev('stop', 'mine');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not stopping it/);
    assert.ok(listening(port));
  } finally {
    other.kill();
  }
});

test('set --run "" clears the start command', async () => {
  const port = await freePort();
  dev('set', 'clear', String(port), '--path', tmp, '--run', 'x');
  assert.equal(dev('set', 'clear', '--run', '').status, 0);
  const reg = JSON.parse(fs.readFileSync(path.join(tmp, 'cfg', 'registry.json'), 'utf8'));
  assert.equal(reg.projects.clear.run, undefined);
});

test('--title names the folder in ps, on one entry, and "" goes back to the folder name', () => {
  const dir = path.join(tmp, 'website');
  fs.mkdirSync(dir);
  const title = () => JSON.parse(dev('ps', '--json').stdout).projects.find((g) => g.path === dir).title;
  dev('set', 'site', '4801', '--path', dir, '--note', 'n');
  dev('set', 'site-api', '4802', '--path', dir);
  assert.equal(title(), 'website');
  assert.equal(dev('set', 'site', '--title', 'My Site').status, 0);
  assert.equal(title(), 'My Site');
  assert.equal(dev('get', 'site-api', '--title', 'Other').status, 0);
  assert.equal(title(), 'Other');
  const { site } = JSON.parse(dev('ls', '--json').stdout);
  assert.deepEqual([site.port, site.path, site.note, site.title], [4801, dir, 'n', undefined]);
  dev('set', 'site-api', '--title', '');
  assert.equal(title(), 'website');
});

test('domain changes every address, drops .localhost, and refuses an ending with no DNS', async () => {
  const cfg = path.join(tmp, 'domain');
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: { ...env, UPRACK_DIR: cfg }, encoding: 'utf8', timeout: 40_000 });
  const registry = path.join(cfg, 'registry.json');
  const port = await freePort();
  const printsHosts = SERVER.replace("s.end('ok')", 's.end(process.env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS)');
  run('set', 'web', String(port), '--path', tmp, '--run', printsHosts);
  assert.equal(run('domain').stdout.trim(), 'localhost');

  const refused = run('domain', 'nodns.invalid');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /nothing was changed/);
  assert.equal(run('domain', 'a b').status, 1);
  assert.equal(run('domain').stdout.trim(), 'localhost');

  fs.writeFileSync(registry, JSON.stringify({ ...JSON.parse(fs.readFileSync(registry, 'utf8')), domain: 'inv' }));
  assert.equal(JSON.parse(run('get', 'web', '--json').stdout).url, 'http://web.inv');
  run('caddy');
  const caddy = () => fs.readFileSync(path.join(cfg, 'Caddyfile'), 'utf8');
  assert.match(caddy(), /^http:\/\/web\.inv, https:\/\/web\.inv \{$/m);
  assert.doesNotMatch(caddy(), /web\.localhost/);
  const started = run('start', 'web');
  assert.equal(started.stdout.trim(), 'http://web.inv', started.stderr);
  assert.equal(await (await fetch(`http://localhost:${port}`)).text(), '.inv');
  run('stop', 'web');

  assert.equal(run('domain', 'localhost').status, 0);
  assert.equal(JSON.parse(fs.readFileSync(registry, 'utf8')).domain, undefined);
  assert.match(caddy(), /^http:\/\/web\.localhost, https:\/\/web\.localhost \{$/m);
});

test('share opens the addresses to a network; without it only this Mac is answered', () => {
  const cfg = path.join(tmp, 'share');
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: { ...env, UPRACK_DIR: cfg }, encoding: 'utf8', timeout: 40_000 });
  const caddy = () => fs.readFileSync(path.join(cfg, 'Caddyfile'), 'utf8');
  run('set', 'web', '4803', '--path', tmp);
  assert.equal(run('share').stdout.trim(), 'only this Mac');
  assert.match(caddy(), /@outside not remote_ip 127\.0\.0\.0\/8 ::1\n\tabort @outside\n\}/);
  assert.match(caddy(), /\{\n\ttls internal\n\timport uprack_guard\n/);
  assert.match(caddy(), /^\(uprack_guard\) \{\n\theader >Alt-Svc clear\n\tencode zstd gzip\n/m, 'no HTTP/3, which stalls through a VPN');
  assert.equal(run('share', '10.1.0.0/24', '--except', '10.1.0.5,10.1.0.6').status, 0);
  assert.match(caddy(), /::1 10\.1\.0\.0\/24\n\tabort @outside\n\t@except remote_ip 10\.1\.0\.5 10\.1\.0\.6\n\tabort @except/);
  for (const bad of ['everyone', '0.0.0.0/0', '10.1.0.0/33', '10.1.0.0/24/1']) assert.equal(run('share', bad).status, 1, bad);
  assert.equal(run('share').stdout.trim(), '10.1.0.0/24 except 10.1.0.5, 10.1.0.6');
  run('share', 'off');
  assert.equal(run('share').stdout.trim(), 'only this Mac');
});

test('a refused command does not leave the registry locked', () => {
  const cfg = path.join(tmp, 'lock');
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: { ...env, UPRACK_DIR: cfg }, encoding: 'utf8', timeout: 40_000 });
  assert.equal(run('rename', 'nobody', 'someone').status, 1);
  assert.equal(fs.existsSync(path.join(cfg, '.lock')), false);
});

test('changing who gets in fails loudly when Caddy does not take it', { skip: spawnSync('which', ['caddy']).status !== 0 && 'no caddy' }, () => {
  const broken = path.join(tmp, 'broken-Caddyfile');
  fs.writeFileSync(broken, 'not a { valid caddyfile\n'); // refused while reading it, so a running Caddy never sees it
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: { ...env, UPRACK_DIR: path.join(tmp, 'refused'), UPRACK_CADDYFILE: broken }, encoding: 'utf8', timeout: 40_000 });
  for (const args of [['share', 'off'], ['phones', 'off'], ['https', 'off']]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /OLD rules still apply/);
    assert.doesNotMatch(r.stderr, /only this Mac|no longer open|https is off/);
  }
});

test('web lists the sites that answer with a page, and starts and stops them for this Mac and paired phones only', async () => {
  const cfg = path.join(tmp, 'web');
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: { ...env, UPRACK_DIR: cfg }, encoding: 'utf8', timeout: 40_000 });
  const page = `node -e "require('http').createServer((q,s)=>{s.setHeader('content-type','text/html');s.end('hi')}).listen(process.env.PORT)"`;
  const names = { site: page, plain: SERVER, off: page };
  for (const [name, cmd] of Object.entries(names)) {
    fs.mkdirSync(path.join(tmp, `web-${name}`));
    run('set', name, String(await freePort()), '--path', path.join(tmp, `web-${name}`), '--run', cmd);
  }
  try {
    run('start', 'site'); run('start', 'plain');
    const on = run('web');
    assert.equal(on.stdout.trim(), 'http://uprack.localhost', on.stderr);
    const { port } = JSON.parse(run('ls', '--json').stdout).uprack;
    const get = (p, init) => fetch(`http://127.0.0.1:${port}${p}`, init);
    assert.match(await (await get('/')).text(), /<title>Uprack<\/title>/);
    const list = async (init) => { const r = await (await get('/sites.json', init)).json(); return [r.control, ...r.sites.map((s) => `${s.name} ${s.up}`)]; };
    assert.deepEqual(await list(), [true, 'off false', 'site true']);
    assert.equal((await (await get('/sites.json')).json()).ending, 'localhost', 'the page links with this ending');
    const other = { 'x-forwarded-for': '10.9.9.9' };
    assert.deepEqual(await list({ headers: other }), [false, 'off false', 'site true'], 'another device can look');

    const origin = `http://127.0.0.1:${port}`;
    const post = async (p, headers) => (await get(p, { method: 'POST', headers })).status;
    assert.equal(await post('/start/off', { origin, ...other }), 403, 'another device');
    assert.equal(await post('/start/off', { origin, 'x-forwarded-for': '127.0.0.1, 10.9.9.9' }), 403, 'a made-up address before the real one');
    assert.equal(await post('/start/off', { origin: 'http://evil.example' }), 403, 'another website');
    assert.equal(await post('/start/off', {}), 403, 'no origin');
    assert.equal(await post('/stop/uprack', { origin }), 404, 'not itself');
    assert.equal(await post('/release/off', { origin }), 404);
    assert.deepEqual(await list(), [true, 'off false', 'site true']);

    assert.equal(await post('/start/off', { origin }), 200);
    assert.equal(await post('/stop/site', { origin }), 200);
    assert.deepEqual(await list(), [true, 'off true', 'site false']);
    run('set', 'site', '--run', 'echo boom; exit 3');
    const failed = await get('/start/site', { method: 'POST', headers: { origin } });
    assert.equal(failed.status, 500);
    assert.match(await failed.text(), /boom/);
    assert.equal((await get('/../lib.js')).status, 404);

    assert.match(run('pair').stderr, /can't open the page yet/, 'no phone can reach it');
    assert.deepEqual(JSON.parse(run('phones', '--json').stdout), { on: false, away: false, ready: false });
    const registry = path.join(cfg, 'registry.json');
    const saved = fs.readFileSync(registry, 'utf8');
    fs.writeFileSync(registry, JSON.stringify({ ...JSON.parse(saved), domain: 'test', share: { allow: ['10.9.9.0/24'] } }));
    // A VPN can hand over its visitors from one of this Mac's own addresses. Shared by itself, that one is a visitor.
    const own = Object.values(os.networkInterfaces()).flat().find((a) => !a.internal && a.family === 'IPv4')?.address;
    if (own) {
      const shared = (allow) => fs.writeFileSync(registry, JSON.stringify({ ...JSON.parse(saved), domain: 'test', share: { allow } }));
      const from = { 'x-forwarded-for': own };
      shared([own.replace(/\d+$/, '0/24')]);
      assert.equal((await list({ headers: from }))[0], true, 'this Mac, on a shared network');
      for (const allow of [own, `${own}/32`]) {
        shared([allow]);
        assert.equal((await list({ headers: from }))[0], false, `visitors from ${allow}`);
        assert.equal(await post('/start/off', { origin, ...from }), 403);
      }
      shared(['10.9.9.0/24']);
    }
    let { url, code } = JSON.parse(run('pair', '--json').stdout);
    assert.equal(url, `http://uprack.test/pair#${code}`);
    const withPhones = { ...JSON.parse(saved), phones: { router: '0:0:0:0:0:0', allow: '10.9.9.0/24' } };
    fs.writeFileSync(registry, JSON.stringify(withPhones));
    assert.match(run('pair', '--json').stdout, /http:\/\/uprack\.local\/pair#/);
    fs.writeFileSync(registry, JSON.stringify({ ...withPhones, domain: 'test', share: { allow: ['10.9.9.0/24'] } }));
    assert.match(run('pair', '--json').stdout, /http:\/\/uprack\.test\/pair#/, 'their own ending comes first');
    fs.writeFileSync(registry, JSON.stringify({ ...JSON.parse(saved), domain: 'test', share: { allow: ['10.9.9.0/24'] } }));
    ({ code } = JSON.parse(run('pair', '--json').stdout));
    const pair = (body, headers) => get('/pair', { method: 'POST', body, headers: { ...other, 'user-agent': 'iPhone', ...headers } });
    assert.equal((await pair(code, { origin: 'http://evil.example' })).status, 403, 'another website');
    assert.equal((await pair('WRONG234', { origin })).status, 403);
    assert.equal((await pair('x'.repeat(5000), { origin })).status, 403);
    const paired = await pair(code, { origin });
    assert.equal(paired.status, 200);
    assert.match(paired.headers.get('set-cookie'), /; HttpOnly; SameSite=Strict$/);
    const phone = { ...other, cookie: `a=b; ${paired.headers.get('set-cookie').split(';')[0]}` };
    assert.equal((await pair(code, { origin })).status, 403, 'a code works once');
    assert.equal((await list({ headers: phone }))[0], true);
    assert.equal((await list({ headers: other }))[0], false, 'other phones still only look');
    assert.equal(await post('/stop/off', phone), 403, 'not from another website, paired or not');
    assert.equal(await post('/stop/off', { origin, ...phone }), 200);
    assert.equal(await post('/release/off', { origin, ...phone }), 404, 'start and stop are all it can do');
    assert.equal(fs.statSync(path.join(cfg, 'devices.json')).mode & 0o777, 0o600);
    const [{ id, name }] = JSON.parse(run('devices', '--json').stdout);
    assert.equal(name, 'iPhone');
    assert.equal(run('devices', 'remove', 'nope').status, 1);
    assert.equal(run('devices', 'remove', id).status, 0);
    assert.equal((await list({ headers: phone }))[0], false, 'removed');
    assert.equal(await post('/start/off', { origin, ...phone }), 403, 'removed');
    fs.writeFileSync(registry, saved);
    const manifest = await (await get('/manifest.webmanifest')).json();
    for (const { src } of manifest.icons) assert.equal((await get(src)).headers.get('content-type'), 'image/png');
    for (const p of ['/setup', '/pair', '/sw.js', '/icon-180.png']) assert.equal((await get(p)).status, 200, p);
    assert.equal(run('web').status, 0, 'turning it on again restarts it');
    assert.equal(JSON.parse(run('ls', '--json').stdout).uprack.port, port);
  } finally {
    for (const name of ['site', 'plain', 'off', 'uprack']) run('stop', name);
  }
});

test('phones opens <name>.local to one network, and closes it on any other', async () => {
  const cfg = path.join(tmp, 'phones');
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: { ...env, UPRACK_DIR: cfg }, encoding: 'utf8', timeout: 40_000 });
  const registry = path.join(cfg, 'registry.json');
  const caddy = () => fs.readFileSync(path.join(cfg, 'Caddyfile'), 'utf8');
  run('set', 'shop', String(await freePort()), '--path', tmp);
  assert.doesNotMatch(caddy(), /\.local\b/);
  assert.match(run('domain', 'local').stderr, /uprack phones on/);
  // As if it was turned on elsewhere: no router has this address, so nothing is announced here.
  fs.writeFileSync(registry, JSON.stringify({ ...JSON.parse(fs.readFileSync(registry, 'utf8')), phones: { router: '0:0:0:0:0:0', allow: '10.1.2.0/24' } }));
  run('caddy');
  assert.match(caddy(), /^http:\/\/shop\.localhost, https:\/\/shop\.localhost, http:\/\/shop\.local, https:\/\/shop\.local \{$/m);
  assert.match(caddy(), /@outside not remote_ip 127\.0\.0\.0\/8 ::1 10\.1\.2\.0\/24\n/);
  try {
    assert.equal(run('web').status, 0);
    for (let i = 0; i < 40 && /10\.1\.2/.test(caddy()); i++) await new Promise((r) => setTimeout(r, 250));
    assert.match(caddy(), /@outside not remote_ip 127\.0\.0\.0\/8 ::1\n/, 'another network is not let in');
    assert.deepEqual(JSON.parse(run('phones', '--json').stdout), { on: true, away: true, ready: false });
    assert.match(run('pair').stderr, /another network/);
    const { port } = JSON.parse(run('ls', '--json').stdout).uprack;
    const ending = (host) => new Promise((resolve) => require('node:http').get({ port, path: '/sites.json', headers: { host } }, async (res) => {
      let body = ''; for await (const c of res) body += c; resolve(JSON.parse(body).ending);
    }));
    assert.equal(await ending('uprack.local'), 'local', 'a phone gets addresses it can open');
    assert.equal(await ending('uprack.localhost'), 'localhost');
    assert.equal(run('phones', 'off').status, 0);
    assert.doesNotMatch(caddy(), /\.local\b/);
  } finally { run('stop', 'uprack'); }
});

test('https moves pages opened on this Mac, not scripts, .localhost or other devices', () => {
  const cfg = path.join(tmp, 'https');
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: { ...env, UPRACK_DIR: cfg }, encoding: 'utf8', timeout: 40_000 });
  const caddy = () => fs.readFileSync(path.join(cfg, 'Caddyfile'), 'utf8');
  const registry = path.join(cfg, 'registry.json');
  run('set', 'not-served-anywhere', '4804', '--path', tmp);
  assert.equal(run('https').stdout.trim(), 'off');
  assert.doesNotMatch(caddy(), /redir/);
  fs.writeFileSync(registry, JSON.stringify({ ...JSON.parse(fs.readFileSync(registry, 'utf8')), https: true }));
  run('caddy');
  assert.match(caddy(), /not host \*\.localhost\n\t\theader Upgrade-Insecure-Requests 1\n\t\tremote_ip 127\.0\.0\.0\/8 ::1 .*\n\t\}\n\tredir @page https:\/\/\{host\}\{uri\} 302\n\}/);
  assert.equal(run('https', 'off').status, 0);
  assert.doesNotMatch(caddy(), /redir/);
});

test('a folder given through a symlink is still the server\'s own', async () => {
  fs.mkdirSync(path.join(tmp, 'real'));
  fs.symlinkSync(path.join(tmp, 'real'), path.join(tmp, 'link'));
  dev('set', 'linked', String(await freePort()), '--path', path.join(tmp, 'link'), '--run', SERVER);
  assert.equal(dev('start', 'linked').status, 0);
  const s = JSON.parse(dev('ps', '--json').stdout).projects.flatMap((g) => g.servers).find((x) => x.name === 'linked');
  assert.deepEqual([s.up, s.conflict], [true, false]);
  assert.equal(dev('stop', 'linked').status, 0);
});

test('one server started twice at once runs once, and neither start fails', async () => {
  const dir = path.join(tmp, 'twice');
  fs.mkdirSync(dir);
  const port = await freePort();
  dev('set', 'twice', String(port), '--path', dir, '--run', SERVER);
  const start = () => new Promise((resolve) => {
    const c = spawn(process.execPath, [BIN, 'start', 'twice'], { env });
    let out = ''; c.stdout.on('data', (d) => { out += d; });
    let bad = ''; c.stderr.on('data', (d) => { bad += d; });
    c.on('close', (code) => resolve({ code, out: out.trim(), bad }));
  });
  for (const r of await Promise.all([start(), start()])) {
    assert.ok(r.out === 'http://twice.localhost' || /already in use/.test(r.bad), r.bad);
  }
  assert.equal(dev('stop', 'twice').status, 0);
  assert.equal(listening(port), false);
});

test('servers started at the same moment are all remembered, and stop with their whole group', async () => {
  const cfg = path.join(tmp, 'same');
  const e = { ...env, UPRACK_DIR: cfg };
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: e, encoding: 'utf8', timeout: 40_000 });
  const runAll = (action, names) => Promise.all(names.map((n) => new Promise((r) => spawn(process.execPath, [BIN, action, n], { env: e }).on('exit', r))));
  const names = ['a1', 'a2', 'a3', 'a4'];
  const ports = [];
  for (const n of names) {
    fs.mkdirSync(path.join(tmp, n));
    ports.push(await freePort());
    run('set', n, String(ports.at(-1)), '--path', path.join(tmp, n), '--run', SERVER);
  }
  assert.deepEqual(await runAll('start', names), [0, 0, 0, 0]);
  const running = () => Object.keys(JSON.parse(fs.readFileSync(path.join(cfg, 'running.json'), 'utf8'))).sort();
  assert.deepEqual(running(), names);
  assert.deepEqual(await runAll('stop', names), [0, 0, 0, 0]);
  assert.deepEqual(running(), []);
  assert.ok(!ports.some(listening));
});
