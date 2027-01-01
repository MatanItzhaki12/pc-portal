'use strict';
// Smoke test of the built package: start it through pc-portal.sh against the fake world, away from home,
// then stop it like Steam does. Run after build.sh: node test/smoke.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { world } = require('./world');

(async () => {
  const root = path.join(__dirname, '..');
  for (const signal of ['SIGTERM', 'SIGKILL app']) {
    const w = await world({ home: false });
    const overrides = path.join(w.dir, 'test.json');
    fs.writeFileSync(overrides, JSON.stringify({ portal: w.options }));
    // The wrapper reads the marker from XDG_CONFIG_HOME/pc-portal, so the app must use the same folder.
    const xdg = path.join(w.dir, 'xdg');
    w.options.dir = path.join(xdg, 'pc-portal');
    fs.mkdirSync(w.options.dir, { recursive: true });
    fs.copyFileSync(path.join(w.dir, 'config/settings.json'), path.join(w.options.dir, 'settings.json'));
    fs.writeFileSync(overrides, JSON.stringify({ portal: w.options }));
    const child = spawn(path.join(root, 'build/pc-portal/pc-portal.sh'),
      ['--disable-gpu', '--ozone-platform=headless', '--ozone-override-screen-size=1280,800'], {
        env: {
          ...process.env, PCP_TEST: overrides, XDG_CONFIG_HOME: xdg, PCP_TAILSCALE: w.options.tailscale,
          LD_LIBRARY_PATH: '', PCP_APP: path.join(w.dir, 'app.sh'),
          PCP_UPDATE_REMOTE: `file://${w.dir}/none.git`, // else the updater swaps in the real release mid-test
        },
        stdio: 'ignore',
      });
    // The wrapper clears LD_LIBRARY_PATH; this machine lacks GTK, so put it back for the test only.
    fs.writeFileSync(path.join(w.dir, 'app.sh'), `#!/bin/bash\necho $$ > "${w.dir}/pid"\nLD_LIBRARY_PATH="${root}/dev/root/usr/lib/x86_64-linux-gnu" exec "${root}/build/pc-portal/pc-portal" "$@"\n`, { mode: 0o755 });
    const closed = new Promise((r) => child.on('close', r));
    for (let i = 0; i < 300 && !w.calls('pc-portal-engine').length; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(w.state().ts, 'Running', 'packaged app started and brought Tailscale up');
    assert.ok(w.calls('pc-portal-engine').length, 'packaged app asked Moonlight for the games');
    if (signal === 'SIGTERM') child.kill('SIGTERM');
    else process.kill(Number(fs.readFileSync(path.join(w.dir, 'pid'))), 'SIGKILL');
    await closed;
    assert.deepEqual([w.state().ts, w.state().routes], ['Stopped', false]);
    console.log('ok packaged app,', signal);
    w.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
