'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Portal } = require('../app/core');
const { plan } = require('../app/plan');
const sys = require('../app/system');
const { world } = require('./world');

const until = async (fn, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sys.sleep(20)) if (fn()) return;
  throw new Error('condition never became true: ' + fn);
};

async function setup(opts, prepare) {
  const w = await world(opts);
  prepare?.(w);
  const views = [];
  let focus = 0;
  const p = new Portal({ ...w.options, onChange: (v) => views.push(v), onFocus: () => focus++ });
  return { w, p, views, focused: () => focus, done: async () => { await p.shutdown(); w.close(); } };
}

const marker = (w) => path.join(w.options.dir, 'tailscale-owned');

// ---- the pure choice ----

test('plan: home, fast link', () => {
  const link = { delayMs: 4, jitterMs: 1, mbps: 300 };
  assert.deepEqual(['quality', 'balanced', 'performance'].map((m) => plan(m, link).bitrate), [40000, 25000, 15000]);
  for (const m of ['quality', 'balanced', 'performance']) assert.equal(plan(m, link).words.startsWith(m === 'quality' ? '1680 x 1050, 60 fps' : '1280 x 800, 60 fps'), true);
  assert.equal(plan('quality', link).codec, 'auto');
  assert.equal(plan('balanced', link).codec, 'HEVC');
});

test('plan: slow link trades what the mode says, with a margin', () => {
  const link = { delayMs: 30, jitterMs: 3, mbps: 8 };
  const q = plan('quality', link, true);
  const perf = plan('performance', link, true);
  assert.deepEqual([q.width, q.fps], [1280, 30]);
  assert.equal(perf.fps, 60);
  // A stretched small picture looks pixelated, so no link and no mode may shrink it.
  for (const mbps of [0.5, 2, 6, 12, 50]) for (const m of ['quality', 'balanced', 'performance']) for (const away of [true, false]) {
    const x = plan(m, { delayMs: 200, jitterMs: 90, mbps }, away);
    assert.deepEqual([x.width, x.height], [1280, 800]);
  }
  for (const x of [q, perf, plan('balanced', link, true)]) assert.ok(x.bitrate < 8000 * 0.75, x.words);
});

test('plan: unsteady links get more headroom, measurement failure is safe, docked uses 1080p', () => {
  const steady = plan('balanced', { delayMs: 20, jitterMs: 2, mbps: 20 }, true);
  const shaky = plan('balanced', { delayMs: 90, jitterMs: 30, mbps: 20 }, true);
  assert.ok(shaky.bitrate < steady.bitrate);
  assert.ok(plan('balanced', null, true).bitrate < plan('balanced', null, false).bitrate);
  assert.equal(plan('balanced', null).codec, 'auto');
  assert.equal(plan('balanced', { mbps: NaN }).bitrate, plan('balanced', null).bitrate);
  assert.equal(plan('quality', { delayMs: 2, jitterMs: 0, mbps: 500 }, false, { width: 1920, height: 1080 }).width, 1920);
  assert.equal(plan('nonsense', null).mode, 'auto');
});

test('plan: auto takes the most the link can carry and never less than quality', () => {
  for (const mbps of [4, 10, 30, 60, 90, 400]) {
    const link = { delayMs: 4, jitterMs: 1, mbps };
    const auto = plan('auto', link).bitrate;
    assert.ok(auto >= plan('quality', link).bitrate, `${mbps}`);
    assert.ok(auto <= Math.max(2000, mbps * 1000 * 0.76), `${mbps}`);
  }
  assert.equal(plan('auto', { delayMs: 4, jitterMs: 1, mbps: 400 }).bitrate, 80000);
});

// ---- the game list ----

test('launchers of one game share a tile, which remembers the last one used', async () => {
  const { w, p, done } = await setup();
  try {
    p.lib.apps = [{ id: 1, name: 'Desktop', art: null }, { id: 5, name: 'Big Game (One)', art: 'a' }, { id: 6, name: 'Big Game (Two)', art: 'b' }];
    p.lib.meta = { 'Big Game (One)': { title: 'Big Game', variant: 'One' }, 'Big Game (Two)': { title: 'Big Game', variant: 'Two' } };
    const tile = () => p.view().games.find((g) => g.title === 'Big Game');
    assert.deepEqual([p.view().games.length, p.view().screens.map((g) => g.title)], [1, ['Desktop']]);
    assert.deepEqual(tile().launchers.map((l) => l.name), ['One', 'Two']);
    assert.equal(tile().launcherChosen, false);
    p.lib.launcher['Big Game'] = 'Big Game (Two)';
    assert.deepEqual([tile().id, tile().launcherChosen], [6, true]);
    p.state.runningId = 5;
    assert.deepEqual([p.view().games[0].title, tile().id, tile().running], ['Big Game', 5, true]);
    p.favourite('Big Game');
    assert.equal(tile().favourite, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(w.options.dir, 'library.json'))).favourites[0], 'Big Game');
  } finally { await done(); }
});

test('playing another game closes the running one only when asked to', async () => {
  const { w, p, done } = await setup();
  try {
    await p.start();
    w.set({ currentGame: 2 });
    await p.play(3, true);
    const verbs = w.calls('pc-portal-engine').map((c) => c.find((x) => ['quit', 'stream', 'list'].includes(x))).filter((v) => v && v !== 'list');
    assert.deepEqual(verbs.slice(0, 2), ['quit', 'stream']);
  } finally { await done(); }
});

test('only plain picture names are fetched', async () => {
  for (const bad of ['../x.png', 'a/b.jpg', 'x.svg', '']) assert.equal(await sys.picture('127.0.0.1', 1, bad, '/nonexistent/x'), false);
});

// ---- helpers ----

test('parsing: app list, stream arguments, magic packet, Moonlight identity', async () => {
  assert.deepEqual(sys.parseAppXml('<root status_code="200"><App><AppTitle>Tom &amp; &#39;J&#39;</AppTitle><ID>7</ID></App><App><AppTitle>B</AppTitle><ID>8</ID></App></root>'),
    [{ id: 7, name: "Tom & 'J'", art: null }, { id: 8, name: 'B', art: null }]);
  assert.equal(sys.parseAppXml('<root status_code="401" status_message="not authorized"/>'), null);
  const csv = 'Name, ID, HDR Support, App Collection Game, Hidden, Direct Launch, Boxart URL\n"A, ""B""",7,false,false,false,false,"file:///x/7.png"\n"Hidden",8,false,false,true,false,"qrc:/a"\n';
  assert.deepEqual(sys.parseAppList(csv), [{ id: 7, name: 'A, "B"', art: 'file:///x/7.png' }]);
  assert.equal(sys.parseAppList('garbage'), null);
  const args = sys.streamArgs('h', '--evil', plan('balanced', null));
  assert.deepEqual(args.slice(-3), ['--', 'h', '--evil']);
  assert.equal(sys.magicPacket('02:00:00:00:00:10').length, 102);
  const f = path.join(process.env.TMPDIR || '/tmp', `ml-${process.pid}.conf`);
  fs.writeFileSync(f, '[General]\ncertificate="@ByteArray(-----BEGIN-----\\nabc\\n-----END-----\\n)"\nkey=@ByteArray(k\\n)\n');
  assert.deepEqual(sys.identity(f), { cert: '-----BEGIN-----\nabc\n-----END-----\n', key: 'k\n' });
  fs.rmSync(f);
});

// ---- the app against the fake world ----

test('home: Tailscale untouched, games listed, link measured, stream and remember last played', async () => {
  const t = await setup({ home: true });
  await t.p.start();
  let v = t.p.view();
  assert.equal(v.away, false);
  assert.equal(v.pc, 'on');
  assert.deepEqual([v.games.map((g) => g.title), v.screens.map((g) => g.title)], [['Hollow Lantern'], ['Desktop', 'Steam Big Picture']]);
  assert.ok(v.link.mbps > 0);
  await t.p.play(3);
  const stream = t.w.calls('pc-portal-engine').find((c) => c[0] === 'stream');
  assert.deepEqual(stream.slice(-3), ['--', '127.0.0.1', 'Hollow Lantern']);
  assert.ok(stream.includes('--bitrate') && stream.includes('1680x1050'));
  v = t.p.view();
  assert.equal(v.error, null);
  assert.equal(v.games[0].id, 3);
  assert.equal(t.focused(), 1);
  assert.ok(!t.w.calls('tailscale').some((c) => c[0] === 'up'));
  assert.equal(t.w.packets + t.w.wakes, 0);
  await t.done();
});

test('away: Tailscale up at launch with routes, both undone on exit', async () => {
  const t = await setup({ home: false });
  await t.p.start();
  assert.equal(t.p.view().away, true);
  assert.equal(t.w.state().ts, 'Running');
  assert.equal(t.w.state().routes, true);
  assert.equal(t.p.view().pc, 'on');
  await t.p.shutdown();
  assert.equal(t.w.state().ts, 'Stopped');
  assert.equal(t.w.state().routes, false);
  assert.ok(!fs.existsSync(marker(t.w)));
  t.w.close();
});

test('Tailscale already on before launch stays on', async () => {
  const t = await setup({ home: false }, (w) => w.set({ ts: 'Running', routes: true }));
  await t.p.start();
  await t.p.shutdown();
  assert.equal(t.w.state().ts, 'Running');
  assert.ok(!t.w.calls('tailscale').some((c) => ['up', 'down', 'set'].includes(c[0])));
  t.w.close();
});

test('Tailscale already on without routes: only the route setting is put back', async () => {
  const t = await setup({ home: false }, (w) => w.set({ ts: 'Running' }));
  await t.p.start();
  await t.p.shutdown();
  assert.deepEqual([t.w.state().ts, t.w.state().routes], ['Running', false]);
  t.w.close();
});

test('Tailscale needs sign in: link shown, and it continues after signing in', async () => {
  const t = await setup({ home: false }, (w) => w.set({ ts: 'NeedsLogin' }));
  const done = t.p.start();
  await until(() => t.p.view().login?.url === 'https://login.tailscale.com/a/fake123');
  t.w.set({ ts: 'Stopped' }); // signed in on the phone
  await done;
  assert.equal(t.p.view().login, null);
  assert.equal(t.p.view().pc, 'on');
  await t.done();
});

test('Tailscale sign in skipped: no hang, marker cleaned on exit', async () => {
  const t = await setup({ home: false }, (w) => w.set({ ts: 'NeedsLogin' }));
  const done = t.p.start();
  await until(() => t.p.view().login);
  t.p.cancel();
  await done;
  assert.equal(t.p.view().login, null);
  await t.p.shutdown();
  assert.ok(!fs.existsSync(marker(t.w)));
  t.w.close();
});

test('closing while Tailscale is still connecting leaves nothing behind', async () => {
  const t = await setup({ home: false }, (w) => w.set({ ts: 'NeedsLogin' }));
  t.p.start();
  await until(() => t.p.view().login);
  await t.p.shutdown();
  await t.p.queue;
  assert.ok(!fs.existsSync(marker(t.w)));
  assert.notEqual(t.w.state().ts, 'Running');
  t.w.close();
});

test('away with sign in skipped: Play explains instead of trying to wake', async () => {
  const t = await setup({ home: false }, (w) => w.set({ ts: 'NeedsLogin' }));
  const done = t.p.start();
  await until(() => t.p.view().login);
  t.p.cancel();
  await done;
  await t.p.play(0);
  assert.equal(t.p.view().error.title, 'Not connected to home');
  assert.equal(t.w.wakes + t.w.packets, 0);
  await t.done();
});

test('crash cleanup at the next start: home turns a leftover Tailscale off', async () => {
  const t = await setup({ home: true }, (w) => {
    w.set({ ts: 'Running', routes: true });
    fs.writeFileSync(marker(w), 'down\nroutes\n');
  });
  await t.p.start();
  assert.deepEqual([t.w.state().ts, t.w.state().routes], ['Stopped', false]);
  assert.ok(!fs.existsSync(marker(t.w)));
  await t.done();
});

test('a failing "down" keeps the marker for a retry', async () => {
  const t = await setup({ home: false });
  await t.p.start();
  t.w.set({ downFails: true });
  await t.p.shutdown();
  assert.ok(fs.existsSync(marker(t.w)));
  t.w.close();
});

test('moving home mid-session takes Tailscale down', async () => {
  const t = await setup({ home: false });
  await t.p.start();
  t.w.network({ home: true });
  await t.p.tick(); // seen once: could be a blink
  await t.p.tick();
  assert.equal(t.p.view().away, false);
  assert.equal(t.w.state().ts, 'Stopped');
  await t.done();
});

test('PC off at home: broadcast wake, wait, then stream', async () => {
  const t = await setup({ home: true }, (w) => { w.pcOn = false; });
  await t.p.start();
  assert.equal(t.p.view().pc, 'asleep');
  await t.p.play(0);
  assert.ok(t.w.packets >= 1);
  assert.equal(t.w.wakes, 0);
  assert.ok(t.views.some((v) => v.busy?.kind === 'waking'));
  assert.equal(t.w.calls('pc-portal-engine').find((c) => c[0] === 'stream').at(-1), 'Desktop');
  assert.equal(t.p.view().error, null);
  await t.done();
});

test('PC off while away: the NAS helper wakes it', async () => {
  const t = await setup({ home: false }, (w) => { w.pcOn = false; });
  await t.p.start();
  await t.p.play(0);
  assert.ok(t.w.wakes >= 1);
  assert.equal(t.w.packets, 0);
  assert.ok(t.w.calls('pc-portal-engine').some((c) => c[0] === 'stream'));
  await t.done();
});

test('PC never answers: clear error, no stream', async () => {
  const t = await setup({ home: true }, (w) => { w.pcOn = false; w.wakeTurnsPcOn = false; });
  await t.p.start();
  await t.p.play(0);
  const v = t.p.view();
  assert.equal(v.error.title, 'The PC did not wake up');
  assert.equal(v.busy, null);
  assert.ok(!t.w.calls('pc-portal-engine').some((c) => c[0] === 'stream'));
  await t.done();
});

test('waking can be cancelled', async () => {
  const t = await setup({ home: true }, (w) => { w.pcOn = false; w.wakeTurnsPcOn = false; });
  await t.p.start();
  const done = t.p.play(0);
  await until(() => t.p.view().busy?.kind === 'waking');
  t.p.cancel();
  await done;
  assert.deepEqual([t.p.view().busy, t.p.view().error], [null, null]);
  await t.done();
});

test('Moonlight failing: error with retry, last played unchanged', async () => {
  const t = await setup({ home: true }, (w) => w.set({ streamFails: true }));
  await t.p.start();
  await t.p.play(3);
  assert.equal(t.p.view().error.title, 'The stream did not start');
  assert.equal(t.p.view().external, false);
  assert.deepEqual(t.p.lib.lastPlayed, {});
  t.w.set({ streamFails: false });
  await t.p.tryAgain();
  await until(() => t.p.lib.lastPlayed['Hollow Lantern']);
  await t.done();
});

test('menu over the stream: new picture reconnects, close game ends it on the PC', async () => {
  const t = await setup({ home: true }, (w) => w.set({ streamSeconds: 30, stepSeconds: 0.3, currentGame: 3 }));
  const sent = [];
  let act;
  let stopped = 0;
  t.p.o.hintDelay = 0;
  t.p.o.leaveTimeout = 50; // nobody presses the quit combo here, so the fallback ends Moonlight
  t.p.o.menu = (onAction) => { act = onAction; return { send: (m) => sent.push(m), stop: () => stopped++ }; };
  await t.p.start();
  const streams = () => t.w.calls('pc-portal-engine').filter((c) => c[0] === 'stream');
  const playing = t.p.play(3);
  await until(() => act);
  act({ action: 'ready' });
  await until(() => sent.some((m) => m.hint));
  assert.deepEqual(sent.filter((m) => m.gate).map((m) => m.gate), ['show', 'in']); // the portal over the stream
  act({ action: 'opened' });
  await until(() => sent.some((m) => m.live));
  act({ action: 'closed' });
  act({ action: 'mode', value: 'performance' });
  await until(() => streams().length === 2);
  assert.ok(sent.some((m) => m.gate === 'off'));
  assert.notEqual(streams()[0].join(), streams()[1].join());
  assert.equal(stopped, 0);
  act({ action: 'close' });
  const from = t.views.length;
  await playing;
  await until(() => stopped === 1);
  const kinds = t.views.slice(from).map((v) => v.busy?.kind || '');
  assert.equal(kinds[kinds.indexOf('stopping') - 1] || 'streaming', 'streaming'); // no look at the games before it closes
  assert.equal(t.p.view().error, null);
  assert.ok(t.w.calls('pc-portal-engine').some((c) => c[0] === 'quit'));
  await t.done();
});

test('Moonlight not installed', async () => {
  const t = await setup({ home: true });
  t.p.o.engine = '/nonexistent/engine';
  await t.p.start();
  assert.equal(t.p.view().error.title, 'The streaming part is missing');
  await t.done();
});

test('first run: not paired, PIN shown and passed to Moonlight, then games appear', async () => {
  const t = await setup({ home: true }, (w) => w.set({ paired: false }));
  await t.p.start();
  assert.equal(t.p.view().paired, false);
  await t.p.pair();
  const call = t.w.calls('pc-portal-engine').find((c) => c[0] === 'pair');
  const pin = t.views.find((v) => v.pairing).pairing.pin;
  assert.match(pin, /^\d{4}$/);
  assert.deepEqual(call.slice(-2), ['--pin', pin]);
  assert.equal(t.p.view().paired, true);
  assert.equal(t.p.view().games.length, 1);
  await t.done();
});

test('running session: resume first, stop game quits it', async () => {
  const t = await setup({ home: true }, (w) => w.set({ currentGame: 3 }));
  await t.p.start();
  assert.deepEqual([t.p.view().games[0].id, t.p.view().games[0].running], [3, true]);
  await t.p.stopGame();
  assert.equal(t.p.view().runningId, 0);
  await t.done();
});

test('offline: nothing is changed', async () => {
  const t = await setup({ online: false });
  await t.p.start();
  assert.equal(t.p.view().pc, 'unreachable');
  assert.deepEqual(t.w.calls('tailscale'), []);
  await t.done();
});

test('settings are validated; mode is remembered', async () => {
  const t = await setup({ home: true });
  assert.equal(t.p.saveSettings({ pcHost: '-oops' }).ok, false);
  assert.equal(t.p.saveSettings({ pcMac: 'zz' }).ok, false);
  t.p.setMode('quality');
  assert.equal(new Portal(t.w.options).view().mode, 'quality');
  await t.done();
});

test('nothing set up: no errors, nothing contacted, and saving keeps routerMac', async () => {
  const t = await setup({ home: true }, (w) => fs.writeFileSync(path.join(w.dir, 'config/settings.json'), '{"routerMac":"02-00-00-00-00-01"}'));
  await t.p.start();
  await t.p.tick();
  await t.p.play(0);
  await t.p.pair();
  const v = t.p.view();
  assert.deepEqual([v.missing, v.pc, v.error, v.settings.pcHost], [true, 'setup', null, '']);
  assert.deepEqual([t.w.calls('pc-portal-engine'), t.w.calls('tailscale'), t.w.wakes + t.w.packets], [[], [], 0]);
  t.p.saveSettings({ pcHost: '127.0.0.1' });
  t.p.saveSettings({ pcMac: '02:00:00:00:00:10', nasHome: '127.0.0.1', nasAway: '127.0.0.1' });
  await t.p.queue;
  assert.deepEqual([t.p.view().missing, t.p.view().away, t.p.view().pc], [false, false, 'on']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(t.w.dir, 'config/settings.json'))).routerMac, '02-00-00-00-00-01');
  await t.done();
});

test('at home, a silent NAS or a blinking network does not turn Tailscale on', async () => {
  const t = await setup({ home: true });
  t.w.nasUp = false;
  await t.p.start();
  assert.equal(t.p.view().away, false);
  let connects = 0;
  t.p.connect = async () => { connects++; t.p.netKey = t.p.networkKey(); };
  const real = t.p.networkKey.bind(t.p);
  const other = () => 'wlan0 192.0.2.1 02:00:00:00:00:77';
  for (const blink of [1, 2]) { // twice, because the second must not count as "still there"
    t.p.networkKey = other;
    await t.p.tick();
    t.p.networkKey = real;
    await t.p.tick();
    assert.equal(connects, 0, `blink ${blink}`);
  }
  t.p.networkKey = other;
  await t.p.tick();
  await t.p.tick();
  assert.equal(connects, 1);
  assert.ok(!t.w.calls('tailscale').some((c) => c[0] === 'up'));
  await t.done();
});

test('PC on but Sunshine not yet: starting, not asleep', async () => {
  const t = await setup({ home: true }, (w) => { w.pcOn = false; });
  t.p.o.awakePort = t.p.o.nasPort; // something that answers at the PC's address
  await t.p.start();
  assert.equal(t.p.view().pc, 'starting');
  await t.done();
});

test('no routerMac: the NAS helper alone says we are home', async () => {
  const t = await setup({ home: true }, (w) => {
    const file = path.join(w.dir, 'config/settings.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), routerMac: '' }));
  });
  await t.p.start();
  assert.equal(t.p.view().away, false);
  t.w.nasUp = false;
  await t.p.connect();
  assert.equal(t.p.view().away, true);
  await t.done();
});

test('a staged update is reported', async () => {
  const t = await setup({ home: true });
  const next = path.join(t.w.dir, 'next.json');
  t.p.o.nextPackage = next;
  fs.writeFileSync(next, '{"version":"1.0.9"}');
  await t.p.tick();
  assert.equal(t.p.view().update, '1.0.9');
  await t.done();
});

// ---- the wrapper script ----

async function wrapper(w, script, signal) {
  const fakeApp = path.join(w.dir, 'app.sh');
  fs.writeFileSync(fakeApp, `#!/bin/bash\n${script}\n`, { mode: 0o755 });
  const env = { ...process.env, XDG_CONFIG_HOME: path.join(w.dir, 'xdg'), PCP_TAILSCALE: w.options.tailscale, PCP_APP: fakeApp };
  const child = spawn(path.join(__dirname, '../app/pc-portal.sh'), [], { env, stdio: 'ignore' });
  const closed = new Promise((r) => child.on('close', (code) => r(code)));
  if (signal) { await until(() => fs.existsSync(path.join(w.dir, 'ready'))); child.kill(signal); }
  return closed;
}

const leaveOn = (w) => `mkdir -p "$XDG_CONFIG_HOME/pc-portal"; printf 'down\\nroutes\\n' > "$XDG_CONFIG_HOME/pc-portal/tailscale-owned"; touch "${w.dir}/ready"`;

test('wrapper: a crashed app still gets Tailscale turned off', async () => {
  const w = await world();
  w.set({ ts: 'Running', routes: true });
  const code = await wrapper(w, `${leaveOn(w)}; kill -KILL $$`);
  assert.equal(code, 137);
  assert.deepEqual([w.state().ts, w.state().routes], ['Stopped', false]);
  assert.ok(!fs.existsSync(path.join(w.dir, 'xdg/pc-portal/tailscale-owned')));
  w.close();
});

test('wrapper: SIGTERM reaches the app, then cleans up', async () => {
  const w = await world();
  w.set({ ts: 'Running' });
  await wrapper(w, `trap 'sleep 0.3; touch "${w.dir}/stopped"; exit 0' TERM; ${leaveOn(w)}; while true; do sleep 0.05; done`, 'SIGTERM');
  assert.ok(fs.existsSync(path.join(w.dir, 'stopped')));
  assert.equal(w.state().ts, 'Stopped');
  w.close();
});

test('wrapper: no marker, Tailscale left alone', async () => {
  const w = await world();
  w.set({ ts: 'Running' });
  await wrapper(w, 'exit 0');
  assert.equal(w.state().ts, 'Running');
  assert.deepEqual(w.calls('tailscale'), []);
  w.close();
});

test('the pairing of the separate Moonlight app is taken over once', async () => {
  const t = await setup({ home: true });
  const old = path.join(t.w.dir, 'old.conf');
  const text = '[General]\ncertificate="@ByteArray(C\\n)"\nkey=@ByteArray(K\\n)\n';
  fs.writeFileSync(old, text);
  const conf = path.join(t.w.dir, 'new/a/Moonlight.conf');
  const make = () => new Portal({ ...t.w.options, oldIdentity: old, moonlightConf: conf });
  make();
  assert.equal(fs.readFileSync(conf, 'utf8'), text);
  assert.equal(fs.statSync(conf).mode & 0o777, 0o600);
  fs.writeFileSync(conf, 'mine');
  make();
  assert.equal(fs.readFileSync(conf, 'utf8'), 'mine');
  await t.done();
});

test('the engine steps move the picture forward, never back, and end connected', async () => {
  const t = await setup({ home: true });
  await t.p.start();
  await t.p.play(3);
  const steps = t.views.filter((v) => v.busy?.kind === 'streaming').map((v) => v.busy);
  const progress = steps.map((b) => b.progress);
  assert.deepEqual(progress, [...progress].sort((a, b) => a - b));
  assert.ok(steps.some((b) => b.step === 'Agreeing on the picture.'));
  assert.deepEqual([steps.at(-1).progress, steps.at(-1).connected], [1, true]);
  await t.done();
});

test('buttons: two actions trade places, nonsense is ignored, null puts all back', async () => {
  const { p, done } = await setup();
  p.button({ action: 'a', index: 1 });
  assert.deepEqual([p.view().buttons.a, p.view().buttons.b], [1, 0]);
  for (const bad of [{ action: 'up', index: 2 }, { action: 'a', index: 12 }, { action: 'a', index: 'x' }, { action: '__proto__', index: 2 }]) p.button(bad);
  assert.deepEqual([p.view().buttons.a, p.view().buttons.b], [1, 0]);
  assert.equal(new Set(Object.values(p.view().buttons)).size, 9);
  p.button(null);
  assert.deepEqual([p.view().buttons.a, p.view().buttons.b], [0, 1]);
  await done();
});

test('wrapper: 75 starts the app again, anything else ends it', async () => {
  const w = await world({ home: true });
  const code = await wrapper(w, `echo x >> "${w.dir}/starts"; [ "$(wc -l < "${w.dir}/starts")" = 1 ] && exit 75; exit 0`);
  assert.equal(fs.readFileSync(path.join(w.dir, 'starts'), 'utf8'), 'x\nx\n');
  assert.equal(code, 0);
  w.close();
});

test('a low battery is said once per stream, and not while charging', async () => {
  const { p, done } = await setup();
  const sent = [];
  p.menu = { send: (m) => m.hint && sent.push(m.text), stop() {} };
  for (const battery of [{ percent: 40, charging: false }, { percent: 15, charging: true }, { percent: 15, charging: false }, { percent: 14, charging: false }, { percent: 5, charging: false }, { percent: 4, charging: false }]) {
    p.state.battery = battery;
    p.warnBattery();
  }
  assert.deepEqual(sent, ['Battery at 15%', 'Battery at 5%']);
  p.menu = null;
  await done();
});

test('cancel while connecting: no error, and it does not count as played', async () => {
  const t = await setup({ home: true }, (w) => w.set({ stepSeconds: 0.5 }));
  await t.p.start();
  const playing = t.p.play(3);
  await until(() => t.p.state.busy?.kind === 'streaming' && t.p.moonlight);
  t.p.cancelStream();
  await playing;
  assert.deepEqual([t.p.view().error, t.p.view().busy, t.p.lib.lastPlayed['Hollow Lantern']], [null, null, undefined]);
  await t.done();
});

test('closing a game asks Sunshine, not the engine, and ends as soon as the PC says so', async () => {
  const t = await setup({ home: true, tls: true }, (w) => w.set({ currentGame: 3 }));
  await t.p.start();
  assert.equal(t.p.view().runningId, 3);
  const began = Date.now();
  await t.p.stopGame();
  assert.ok(Date.now() - began < 3000);
  assert.deepEqual([t.w.cancels, t.p.view().runningId, t.p.view().error, t.p.view().busy], [1, 0, null, null]);
  assert.equal(t.w.calls('pc-portal-engine').some((c) => c[0] === 'quit'), false);
  // closed on the PC in the meantime: no message, nothing asked
  t.p.state.runningId = 3;
  await t.p.stopGame();
  assert.deepEqual([t.w.cancels, t.p.view().error], [1, null]);
  // a game that does not go away is said so
  t.w.ignoresCancel = true;
  t.w.set({ currentGame: 3 });
  t.p.o.closeTimeout = 300;
  await t.p.refresh();
  await t.p.stopGame();
  assert.equal(t.p.view().error.title, 'Could not stop the game');
  await t.done();
});

test('a game can be hidden and brought back, has its own picture mode, and keeps its launcher', async () => {
  const t = await setup({ home: true });
  await t.p.start();
  t.p.hide('Hollow Lantern');
  const titles = (v) => v.games.map((g) => g.title);
  assert.deepEqual([titles(new Portal(t.w.options).view()).includes('Hollow Lantern'), t.p.view().hidden], [false, ['Hollow Lantern']]);
  t.p.hide('Hollow Lantern');
  assert.deepEqual([titles(t.p.view()).includes('Hollow Lantern'), t.p.view().hidden], [true, []]);
  t.p.setMode('performance', 'Hollow Lantern');
  await t.p.play(3);
  const rate = (c) => Number(c[c.indexOf('--bitrate') + 1]);
  const last = () => t.w.calls('pc-portal-engine').filter((c) => c[0] === 'stream').at(-1);
  assert.ok(rate(last()) <= 15000);
  assert.equal(t.p.view().mode, 'auto');
  t.p.setMode(null, 'Hollow Lantern');
  assert.equal(t.p.view().games.find((g) => g.title === 'Hollow Lantern').mode, null);
  t.p.chooseLauncher({ title: 'Hollow Lantern', app: 'nonsense' });
  assert.notEqual(t.p.lib.launcher['Hollow Lantern'], 'nonsense');
  await t.done();
});

test('Play does not wait for the speed test when this network is known', async () => {
  const t = await setup({ home: true });
  await t.p.start();
  const again = new Portal({ ...t.w.options, speedWindow: 4000 });
  t.w.slowSpeed = true;
  const starting = again.start();
  await until(() => again.state.measuring && again.state.pc === 'on' && again.state.link);
  const began = Date.now();
  await again.play(3);
  assert.ok(Date.now() - began < 3000, `${Date.now() - began} ms`);
  await starting;
  assert.equal(again.view().error, null);
  await again.shutdown();
  await t.done();
});

test('pictures of games that are gone are deleted, and an unchanged state is not sent again', async () => {
  const t = await setup({ home: true });
  await t.p.start();
  const art = path.join(t.w.options.dir, 'art');
  fs.mkdirSync(art, { recursive: true });
  for (const f of ['3.img', '99.img', 'aaaaaaaaaaaaaaaa.jpg', 'note.txt']) fs.writeFileSync(path.join(art, f), 'x');
  t.p.tidy([]);
  assert.deepEqual(fs.readdirSync(art).sort(), ['3.img', 'note.txt']);
  const n = t.views.length;
  t.p.set({});
  t.p.set({});
  assert.ok(t.views.length <= n + 1);
  await t.done();
});

test('rescan: waits for the new list, says what changed, and an old or silent NAS is no dead end', async () => {
  const t = await setup({ home: true });
  await t.p.start();
  await t.p.rescan();
  assert.equal(t.p.view().scan.text, 'The helper at home did not answer');
  let looks = 0;
  t.w.scan = () => {
    looks++;
    if (looks === 1) return { asked: 5, done: true, added: ['from last time'], removed: [] };
    if (looks === 2) return { asked: 1000, note: 'Getting the art' };
    t.w.set({ apps: [['Desktop', 1], ['New Game', 9]] });
    return { asked: 1000, done: true, added: ['New Game'], removed: ['Hollow Lantern'] };
  };
  await t.p.rescan();
  assert.ok(t.views.some((v) => v.scan?.text === 'Getting the art'));
  assert.equal(t.p.view().scan.text, '1 new: New Game, 1 removed: Hollow Lantern');
  assert.deepEqual(t.p.view().games.map((g) => g.title), ['New Game']);
  t.w.scan = () => ({ asked: 1000, done: true, added: [], removed: [] });
  await t.p.rescan();
  assert.equal(t.p.view().scan.text, 'Nothing new');
  await t.done();
});

const only = (t, settings) => { fs.writeFileSync(path.join(t.dir, 'config/settings.json'), JSON.stringify(settings)); };

test('only a PC address: it plays, and learns the router and the MAC by itself', async () => {
  const t = await setup({ home: true }, (w) => only(w, { pcHost: '127.0.0.1' }));
  fs.appendFileSync(path.join(t.w.options.proc, 'net/arp'), '127.0.0.1 0x1 0x2 02:00:00:00:00:10 * wlan0\n');
  await t.p.start();
  await until(() => t.p.lib.homeRouter);
  const v = t.p.view();
  assert.deepEqual([v.missing, v.away, v.pc, v.helper, v.error], [false, false, 'on', false, null]);
  assert.equal(v.settings.pcMac, '02:00:00:00:00:10');
  await t.p.play(3);
  assert.equal(t.p.view().error, null);
  await t.p.rescan();
  assert.equal(t.p.view().scan.text, 'Read again from Sunshine');
  // another network: now it knows that this is not home
  t.w.network({ home: false });
  await t.p.connect();
  assert.deepEqual([t.p.view().away, t.w.state().ts], [true, 'Running']);
  // off, at home, without a helper: waking is offered
  t.w.network({ home: true });
  t.w.pcOn = false;
  await t.p.connect();
  assert.equal(t.p.view().pc, 'asleep');
  await t.done();
});

test('away without Tailscale: says where to set it up; with an address in Tailscale that one is used', async () => {
  const t = await setup({ home: false }, (w) => { w.pcOn = false; });
  t.p.o.tailscale = null;
  Object.defineProperty(t.p.ts, 'bin', { get: () => null });
  await t.p.start();
  assert.equal(t.p.view().error.title, 'You are away from home');
  assert.match(t.p.view().error.text, /set up Tailscale/);
  await until(() => t.p.view().ts.kind === null);
  t.p.settings.pcAway = '100.64.0.9';
  assert.equal(t.p.pcHost(), '100.64.0.9');
  t.p.state.away = false;
  assert.equal(t.p.pcHost(), '127.0.0.1');
  await t.done();
});

test('Tailscale set to never stays off when away', async () => {
  const t = await setup({ home: false });
  t.p.saveSettings({ tailscale: 'off' });
  await t.p.queue;
  assert.ok(!t.w.calls('tailscale').some((c) => c[0] === 'up'));
  await t.p.play(3);
  assert.equal(t.p.view().error, null);
  await t.done();
});

test('Tailscale setup: wrong password, then sign in with a QR code at home, and it is off again after', async () => {
  const t = await setup({ home: true }, (w) => w.set({ ts: 'NeedsLogin', qr: true }));
  await t.p.start();
  assert.deepEqual(await t.p.tsSetup('install', 'wrong'), { ok: false, error: 'password' });
  assert.equal((await t.p.tsSetup('install; rm', 'Right 1')).ok, false);
  assert.equal((await t.p.tsSetup('install', 'Right 1')).ok, true);
  assert.ok(t.views.some((v) => v.tsStep === 'Downloading Tailscale'));
  await until(() => t.p.view().login?.qr);
  assert.equal(t.p.view().login.qr.split('\n').length, 21);
  t.w.set({ ts: 'Stopped' });
  await until(() => t.p.view().ts.signedIn && !t.p.view().login);
  assert.equal(t.w.state().ts, 'Stopped');
  assert.ok(!fs.existsSync(marker(t.w)));
  for (const f of fs.readdirSync(t.w.options.dir, { recursive: true })) {
    const file = path.join(t.w.options.dir, f);
    if (fs.statSync(file).isFile()) assert.ok(!fs.readFileSync(file, 'utf8').includes('Right 1'), f);
  }
  assert.ok(!JSON.stringify(t.views).includes('Right 1'));
  await t.p.tsSignOut();
  assert.equal(t.p.view().ts.signedIn, false);
  await t.done();
});

test('finding a PC, and optional addresses can be emptied', async () => {
  const t = await setup({ home: true });
  await t.p.findPc();
  assert.deepEqual(t.p.view().found, { list: [{ host: '127.0.0.1', name: 'PC' }] });
  assert.equal(t.p.saveSettings({ nasHome: '' }).ok, true);
  assert.equal(t.p.saveSettings({ pcHost: '' }).ok, false);
  await t.done();
});

test('first start: setup until it is finished, the helper is found with both addresses, and another PC starts it again', async () => {
  const t = await setup({ home: true }, (w) => only(w, {}));
  await t.p.start();
  assert.deepEqual([t.p.view().setup, t.p.view().news], [true, null]);
  await t.p.findPc();
  assert.deepEqual([t.p.view().settings.nasHome, t.p.view().settings.nasAway], ['127.0.0.1', '100.64.0.5']);
  t.p.saveSettings({ pcHost: '127.0.0.1' });
  await t.p.queue;
  assert.deepEqual([t.p.view().pc, t.p.view().paired, t.p.view().setup, t.p.view().pcName], ['on', true, true, 'PC']);
  t.p.finishSetup();
  assert.equal(new Portal(t.w.options).view().setup, false);
  await t.p.forgetPc();
  assert.deepEqual([t.p.view().setup, t.p.view().missing, t.p.view().pc, t.p.view().settings.nasHome], [true, true, 'setup', '127.0.0.1']);
  await t.done();
});

test('an existing install gets no setup, sees the news once, and only later games are new', async () => {
  const t = await setup({ home: true }, (w) => fs.writeFileSync(path.join(w.dir, 'config/library.json'), '{}'));
  assert.equal(t.p.view().setup, false);
  assert.ok(t.p.view().news.length);
  t.p.newsRead();
  assert.equal(new Portal(t.w.options).view().news, null);
  await t.p.start();
  assert.ok(t.p.view().games.every((g) => g.added === 0));
  t.w.set({ apps: [...t.w.state().apps, ['Fresh Game', 9]] });
  t.p.appsStale = true;
  await t.p.refresh();
  assert.deepEqual(t.p.view().games.filter((g) => g.added).map((g) => g.title), ['Fresh Game']);
  await t.done();
});

test('the PC wakes by itself on opening when that is on, and the report has no addresses', async () => {
  const t = await setup({ home: true }, (w) => { w.pcOn = false; });
  t.p.o.reportDir = t.w.dir;
  t.p.option('warm');
  await t.p.start();
  await until(() => t.p.view().pc === 'on' && !t.p.view().busy);
  assert.ok(t.w.packets > 0);
  t.p.said = 'no route to 192.0.2.7 02:00:00:00:00:10';
  t.p.writeReport();
  const text = fs.readFileSync(path.join(t.w.dir, 'pc-portal-report.txt'), 'utf8');
  assert.ok(text.includes('no route to (address) (address)') && !/192\.0|127\.0|Hollow/.test(text));
  await t.done();
});

test('battery: time left while it runs down', () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bat-'));
  const bat = path.join(dir, 'class/power_supply/BAT1');
  fs.mkdirSync(bat, { recursive: true });
  const put = (o) => Object.entries(o).forEach(([k, v]) => fs.writeFileSync(path.join(bat, k), `${v}\n`));
  put({ capacity: 50, status: 'Discharging', charge_now: 2600000, current_now: 1300000 });
  assert.deepEqual(sys.battery(dir), { percent: 50, charging: false, minutes: 120 });
  put({ status: 'Charging' });
  assert.equal(sys.battery(dir).minutes, null);
  put({ status: 'Discharging', current_now: 0 });
  assert.equal(sys.battery(dir).minutes, null);
  fs.rmSync(dir, { recursive: true });
});

test('where am I: shown at once, and quick presses connect once', async () => {
  const t = await setup({ home: true });
  await t.p.start();
  t.p.o.settleMs = 100;
  let made = 0;
  const real = t.p.detect.bind(t.p);
  t.p.detect = () => { made++; return real(); };
  for (const location of ['home', 'away', 'home']) {
    t.p.saveSettings({ location });
    assert.deepEqual([t.p.view().settings.location, t.p.view().pc], [location, 'checking']);
  }
  await until(() => made && t.p.view().pc === 'on');
  assert.equal(made, 1);
  await t.done();
});

test('close all games: what runs is closed, then the PC clears the rest; its tools are never listed as games', async () => {
  const t = await setup({ home: true, tls: true }, (w) => w.set({ currentGame: 3, apps: [...w.state().apps, ['PC Portal Close Games', 77], ['PC Portal Something New', 78]] }));
  await t.p.start();
  assert.equal(t.p.view().canCloseGames, true);
  assert.ok(![...t.p.view().games, ...t.p.view().screens].some((g) => g.title.startsWith('PC Portal')));
  await t.p.closeGames();
  assert.deepEqual([t.w.launched, t.p.view().error, t.p.view().busy, t.p.view().runningId], [['77'], null, null, 0]);
  await t.done();
});

test('advanced settings: only known values, used for the stream, and all put back at once', async () => {
  const link = { mbps: 300, delayMs: 3, jitterMs: 1 };
  const own = (o) => plan('auto', link, false, undefined, o);
  assert.deepEqual([own({}).width, own({ finer: 'off' }).width, own({ limit: 20 }).bitrate, own({ fps: 30 }).fps, own({ codec: 'AV1' }).codec], [1680, 1280, 20000, 30, 'AV1']);
  const t = await setup({ home: true });
  await t.p.start();
  t.p.setOwn({ limit: 20, pacing: 'on', codec: 'nonsense', __proto__x: 1 });
  assert.deepEqual(t.p.view().own, { limit: 20, pacing: 'on' });
  await t.p.play(3);
  const args = t.w.calls('pc-portal-engine').filter((c) => c[0] === 'stream').at(-1);
  assert.ok(args.includes('--frame-pacing') && args[args.indexOf('--bitrate') + 1] <= 20000);
  t.p.setOwn(null);
  assert.deepEqual(new Portal(t.w.options).view().own, {});
  await t.done();
});

test('close game: a PC that does not answer at first is still asked to close it, and asked again when it did not', async () => {
  const t = await setup({ home: true, tls: true }, (w) => w.set({ currentGame: 3 }));
  await t.p.start();
  t.p.o.askAgain = 50;
  const sys = require('../app/system');
  const [info, closeApp] = [t.p.info.bind(t.p), sys.closeApp];
  let silent = 2;
  let lost = 2;
  let asked = 0;
  t.p.info = async () => (silent-- > 0 ? null : info());
  sys.closeApp = async (...a) => { asked++; if (lost-- <= 0) await closeApp(...a); };
  try { await t.p.stopGame(); } finally { sys.closeApp = closeApp; }
  assert.ok(asked >= 3); // the fake PC takes a moment too
  assert.deepEqual([t.p.view().runningId, t.p.view().error], [0, null]);
  await t.done();
});
