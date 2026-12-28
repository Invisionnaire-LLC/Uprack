'use strict';
// On its own, as `start` waits its full 20 seconds here and test files run side by side.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('a server that ignores $PORT is stopped, and start says what to change', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'uprack-port-')));
  const env = { ...process.env, UPRACK_DIR: path.join(tmp, 'cfg'), UPRACK_CADDYFILE: path.join(tmp, 'missing') };
  const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'uprack.js'), ...args], { env, encoding: 'utf8', timeout: 60_000 });
  try {
    run('set', 'stubborn', '4997', '--path', tmp, '--run', `node -e "require('http').createServer(()=>{}).listen(0,function(){console.log('port',this.address().port)})"`);
    const r = run('start', 'stubborn');
    assert.equal(r.status, 1);
    const port = fs.readFileSync(path.join(tmp, 'cfg', 'logs', 'stubborn.log'), 'utf8').match(/^port (\d+)$/m)[1];
    assert.match(r.stderr, new RegExp(`listens on port ${port} instead of \\d+.*--port \\$PORT`));
    assert.equal(spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).stdout.toString(), '');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
