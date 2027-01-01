'use strict';
// End to end: the real Electron app against the fake world, driven by a fake gamepad.
// Run: xvfb-run -a electron test/e2e.js   (screenshots land in ../shots)
const { app, BrowserWindow } = require('electron');
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { world } = require('./world');

const shots = path.join(__dirname, '../shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BUTTON = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, start: 9, up: 12, down: 13, left: 14, right: 15 };

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const w = await world({ home: true });
  // Plain generated gradients stand in for cover art.
  const art = path.join(__dirname, 'art');
  const names = ['Desktop', 'Steam Big Picture', 'Hollow Lantern', 'Night Courier', 'Tidewater', 'A Very Long Game Title: The Definitive Anniversary Edition'];
  w.libraryDir = path.join(w.dir, 'library');
  fs.mkdirSync(w.libraryDir);
  fs.writeFileSync(path.join(w.libraryDir, 'library.json'), JSON.stringify({ games: {
    'Hollow Lantern': { title: 'Hollow Lantern', pad: 'full', hero: '0123456789abcdef.jpg' },
    'Night Courier': { title: 'Night Courier', variant: 'First Launcher' }, Tidewater: { title: 'Night Courier', variant: 'Second Launcher' },
  } }));
  fs.copyFileSync(path.join(art, '2.png'), path.join(w.libraryDir, '0123456789abcdef.jpg'));
  w.set({ apps: names.map((n, i) => (fs.existsSync(path.join(art, `${i}.png`)) ? [n, i + 1, path.join(art, `${i}.png`)] : [n, i + 1])), streamSeconds: 1.5 });
  const overrides = path.join(w.dir, 'test.json');
  fs.writeFileSync(overrides, JSON.stringify({
    portal: { ...w.options, nextPackage: path.join(w.dir, 'next.json'), wakeTimeout: 6000, pollMs: 500, tsLoginTimeout: 60000 }, tickMs: 400,
    webPreferences: {},
  }));
  process.env.PCP_TEST = overrides;
  app.setPath('userData', path.join(w.dir, 'userData'));
  require('../app/main.js');

  await app.whenReady();
  while (!BrowserWindow.getAllWindows().length) await sleep(50);
  const win = BrowserWindow.getAllWindows()[0];
  const errors = [];
  win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
  if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once('did-finish-load', r));
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (code, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await js(code)) return;
    await shot('failure');
    throw new Error('never true: ' + code + '\n' + (await js('document.body.innerText')));
  };
  // A fake controller, read by the app's real polling loop.
  await js(`window.__pad = { buttons: Array.from({length: 17}, () => ({pressed: false})), axes: [0, 0, 0, 0] };
    navigator.getGamepads = () => [window.__pad]; true`);
  const press = async (name) => {
    await js(`__pad.buttons[${BUTTON[name]}].pressed = true`);
    await sleep(90);
    await js(`__pad.buttons[${BUTTON[name]}].pressed = false`);
    await sleep(150);
  };
  const focused = () => js(`document.querySelector('.focus')?.textContent.trim()`);
  const text = (s) => `document.body.innerText.includes(${JSON.stringify(s)})`;

  // Fails on anything cut off or too small to read.
  const check = async (name) => {
    const bad = await js(`(() => {
      const out = [];
      const scope = document.querySelector('#overlay').hidden ? document.body : document.querySelector('#dialog');
      for (const e of scope.querySelectorAll('h1,h2,p,button,span,strong,.stat,#sign,#version,#dialog')) {
        const r = e.getBoundingClientRect();
        if (!r.width || e.closest('#shelf, #grid, #rows, #boot')) continue;
        const what = (e.id || e.className || e.tagName) + ' "' + e.textContent.trim().slice(0, 30) + '"';
        const box = scope !== document.body && scope.getBoundingClientRect();
        if (box && (r.x < box.x - 1 || r.right > box.right + 1)) out.push('outside the dialog: ' + what);
        if (r.right > 1281 || r.bottom > 801 || r.x < -1 || r.y < -1) out.push('off screen: ' + what);
        if (e.id !== 'title' && !e.matches('.words h2') && (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline')) out.push('clipped: ' + what);
        if (parseFloat(getComputedStyle(e).fontSize) < 16) out.push('small: ' + what);
      }
      const d = document.querySelector('#dialog');
      if (scope === d && d.scrollHeight > d.clientHeight + 1) out.push('dialog overflows');
      const m = document.querySelector('main');
      if (m.scrollHeight > m.clientHeight + 1) out.push('main overflows');
      if (!document.querySelector('.focus') && scope.querySelector('[data-focus]')) out.push('nothing focused');
      return out;
    })()`);
    assert.deepEqual(bad, [], name);
  };
  async function shot(name) {
    await sleep(350);
    for (let i = 0; i < 40 && (await js(`document.getAnimations().some((a) => a instanceof CSSTransition)`)); i++) await sleep(50); // the portal still moves
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(shots, `${name}.png`), image.toPNG());
  }
  const snap = async (name) => { await shot(name); await check(name); console.log('ok', name); };

  // Home
  await until(text('Ready to play'));
  await until(text('ms delay'));
  await until(`state.games.some((g) => g.hero)`); // the background came from the NAS helper
  assert.equal(await focused(), 'Play');
  await snap('home');
  assert.equal(await js('innerWidth + "x" + innerHeight'), '1280x800');

  // Moving along the games changes the picture in the portal at once, without waiting for news from the app
  const seen = await js(`(() => {
    const real = Scene.show; const shown = []; const render0 = render;
    Scene.show = (s) => { shown.push(s.image || ''); real(s); };
    for (const g of state.games) select(g.title);
    Scene.show = real;
    return { shown, want: state.games.slice(1).map((g) => g.hero || g.art || '') };
  })()`);
  assert.deepEqual(seen.shown.slice(-seen.want.length), seen.want);
  await js(`select(state.games[0].title); focus(document.querySelector('#play')); true`);
  await press('down'); // game row
  assert.equal(await js('state.games.length'), 3); // two launchers of one game are one tile, and the PC's own screens are elsewhere
  for (let i = 0; i < 8 && !(await js(`selected.startsWith('A Very Long')`)); i++) await press('right');
  await until(text('A Very Long Game Title'));
  await snap('home-long-title');
  for (let i = 0; i < 8 && (await js(`selected !== 'Night Courier'`)); i++) await press(i < 5 ? 'left' : 'right');
  if (await js(`selected !== 'Night Courier'`)) for (let i = 0; i < 5 && (await js(`selected !== 'Night Courier'`)); i++) await press('right');

  // A game with two launchers asks once, then remembers
  await press('a');
  await until(`tab === 'game'`);
  assert.equal(await focused(), 'Play');
  await sleep(700);
  await snap('game-launchers');
  await press('a');
  await until(text('Which launcher?'));
  await snap('launcher');
  await press('down');
  await press('a');
  await until(text('together for the menu'));
  await until(`document.querySelector('#overlay').hidden`);
  assert.equal(w.calls('pc-portal-engine').filter((c) => c[0] === 'stream')[0].at(-1), 'Tidewater');
  await until(`state.games[0].title === 'Night Courier' && state.games[0].launcherChosen`);

  // A game's own page: picture mode, remove and bring back
  await js(`select('Hollow Lantern'); openGame(); true`);
  await sleep(700);
  await snap('game');
  // The same portal as on the home screen, with the button in its middle.
  assert.deepEqual(await js(`(() => { const r = document.querySelector('#portal').getBoundingClientRect(); return [Scene.kind(), r.x + r.width / 2, r.y + r.height / 2]; })()`), ['room', 1008, 304]);
  await press('left');
  assert.ok(await js(`!!focused.closest('#options')`));
  await js(`focus(document.querySelector('[data-row=picture]')); true`);
  await press('a');
  await until(`state.games.find((g) => g.title === 'Hollow Lantern').mode === 'auto'`);
  await press('a');
  await until(`state.games.find((g) => g.title === 'Hollow Lantern').mode === 'quality' && focused.dataset.row === 'picture'`);
  await snap('game-options');
  await js(`send('mode', { title: 'Hollow Lantern', mode: null }); focus(document.querySelector('[data-row=hide]')); true`);
  await press('a');
  await until(text('stays installed on your PC'));
  await snap('hide');
  await press('right');
  await press('a');
  await until(`tab === 'play' && !state.games.some((g) => g.title === 'Hollow Lantern')`);
  await js(`go('settings'); true`);
  await until(text('Bring back'));
  await js(`document.querySelector('[data-row="hidden-Hollow Lantern"]').click(); true`);
  await until(`state.games.some((g) => g.title === 'Hollow Lantern')`);
  await js(`go('play'); true`);

  // Library: up from a scrolled list goes through every row, then to the filters. No mouse tooltips.
  // In one go, so that no state from the app arrives in between.
  const up = await js(`(() => {
    try {
      const real = state;
      state = { ...real, games: Array.from({ length: 42 }, (_, i) => ({ ...real.games[0], id: 900 + i, title: 'Game ' + String(i).padStart(2, '0'), running: false, art: null, launchers: [{ id: 900 + i, name: '' }] })) };
      go('library');
      focus(document.querySelector('[data-title="Game 37"]'));
      const rows = [];
      for (let i = 0; i < 6; i++) { move(0, -1); rows.push(focused.dataset.title || 'filters'); }
      const tooltips = document.querySelectorAll('[title]').length;
      state = real;
      go('play');
      return { rows, tooltips };
    } catch (e) { return String(e.stack); }
  })()`);
  assert.deepEqual(up, { rows: ['Game 30', 'Game 23', 'Game 16', 'Game 09', 'Game 02', 'filters'], tooltips: 0 });

  // Library: filter, favourite, search
  await sleep(300); // the app has just come back to the front
  await press('rb');
  await until(`!document.querySelector('#page-library').hidden`);
  await press('down');
  await snap('library');
  await press('y');
  await until(`state.games.some((g) => g.favourite)`);
  assert.deepEqual(await js(`(() => { const first = []; for (let i = 0; i < 4; i++) { nextSort(); first.push(SORTS[sort] + ': ' + found()[0].title); } return first; })()`),
    ['Last played: Night Courier', 'Most played: A Very Long Game Title: The Definitive Anniversary Edition', 'Newest: A Very Long Game Title: The Definitive Anniversary Edition', 'A to Z: A Very Long Game Title: The Definitive Anniversary Edition']);
  const before = await js('selected');
  await js('surprise(); true');
  assert.deepEqual([await js('tab'), await focused(), (await js('selected')) !== before], ['game', 'Play', true]);
  await press('b');
  assert.equal(await js('tab'), 'library');
  await js(`go('library'); true`);
  await press('x');
  await until(text('Search your games'));
  await snap('search');
  await js(`query = 'zzz'; render(); true`);
  await press('b');
  await until(text('No game matches'));
  await press('b');
  await until(`query === ''`);

  // My PC
  await press('rb');
  await until(text('ms delay to home'));
  assert.deepEqual(await js(`[...document.querySelectorAll('#screens strong')].map((e) => e.textContent)`), ['Desktop', 'Big Picture', 'Shut down PC', 'Find games', 'Test connection']);
  await snap('my-pc');

  // Settings: give Back another button, use it, and put all back
  await press('rb');
  await until(text('Menu while playing'));
  await snap('settings');
  await js(`focus(document.querySelector('[data-row=button-b]')); true`);
  await press('a');
  await until(text('Press the button you want'));
  await snap('bind');
  await press('x');
  await until(`state.buttons.b === 2 && state.buttons.x === 1 && document.querySelector('#overlay').hidden`);
  await press('x');
  await until(`tab === 'play'`);
  await js(`window.portal.do('buttons', null); go('settings'); true`);
  await until(`state.buttons.b === 1`);
  await press('b');
  await until(`tab === 'play'`);
  for (let i = 0; i < 4 && (await focused()) !== 'Play'; i++) await press('up');
  assert.equal(await focused(), 'Play');

  // Play: the robot crosses while the engine connects, the pad is ignored, we come back
  w.set({ stepSeconds: 1 });
  await press('a');
  await until(text('Agreeing on the picture'));
  await js(`Scene.run(false); Scene.skip(20); true`);
  await shot('connecting');
  await press('b'); // changed my mind
  await until(`!state.busy && document.querySelector('#overlay').hidden`);
  await press('a');
  await until(text('together for the menu'));
  const kinds = await js(`(() => { window.__kinds = []; const real = Scene.show; Scene.show = (s) => { if (__kinds.at(-1) !== s.kind) __kinds.push(s.kind); real(s); }; return true; })()`);
  await press('b');
  await press('start');
  assert.equal(await js('tab'), 'play');
  await snap('streaming');
  await until(`document.querySelector('#overlay').hidden`);
  await until(`__kinds.at(-1) === 'room'`);
  assert.deepEqual((await js('__kinds')).slice(-2), ['leave', 'room']); // out the way it came in
  w.set({ stepSeconds: 0 });
  assert.equal(w.calls('pc-portal-engine').filter((c) => c[0] === 'stream').length, 3);

  // Running session
  w.set({ currentGame: 3 });
  await until(text('Resume'));
  await snap('resume');
  await press('x');
  await until(text('not saved in the game'));
  await snap('stop');
  await press('b');
  // Another game while one runs: ask first
  await press('down');
  await press('down');
  await press('right');
  await press('a');
  await until(`tab === 'game'`);
  await press('a');
  await until(text('It is still running on your PC'));
  await snap('switch');
  await press('b');
  await press('b');
  await js(`focus(document.querySelector('#play')); true`);
  w.set({ currentGame: 0 });

  // An address on the keypad
  await press('start');
  await until(text('Helper at home'));

  // A new Deck: the walk through from the first page to the last
  const settings = await js('JSON.stringify(state.settings)');
  w.set({ paired: false, ts: 'Stopped' });
  await js(`send('forgetPc'); step = 'welcome'; true`);
  await until(text('Welcome to PC Portal'));
  await snap('setup-welcome');
  await press('a');
  await until(text('Which one is your PC'));
  await snap('setup-pc');
  await press('a');
  await until(text('Say hello to your PC'));
  await snap('setup-pair');
  await press('a');
  await until(`!!document.querySelector('.pin') || step === 'games'`);
  w.set({ paired: true });
  await until(`step === 'games' && !state.scan?.busy`);
  await sleep(400);
  await snap('setup-games');
  await press('a');
  await until(text('Ready to play anywhere'));
  await snap('setup-away');
  await press('a');
  for (let i = 0; i < 4; i++) { await until(`local?.type === 'ts-guide' && (local.page || 0) === ${i}`); await snap(`guide-${i}`); await press('a'); }
  await until(text('Try it'));
  await press('a');
  await until(text('Ready to play anywhere'));
  await press('b');
  await until(`step === 'games'`);
  await press('a');
  await until(text('Ready to play anywhere'));
  await press('right');
  await press('a');
  await until(text('All set'));
  await snap('setup-done');
  await press('a');
  await until(`!state.setup && tab === 'play' && document.querySelector('#overlay').hidden`);
  await js(`send('save', { ...${settings}, pcAway: '' }); go('settings'); true`);
  await until(`state.pc === 'on' && !state.measuring`);

  // Tailscale as an extension: explanation, password on the keys, QR code; then finding the PC
  w.set({ ts: 'NeedsLogin', qr: true });
  await js(`state.ts = { kind: null }; render(); focus(document.querySelector('[data-row=ts-setup]')); true`);
  await snap('ts-setup');
  await js(`state.ts = { kind: null }; render(); document.querySelector('[data-row=ts-setup]').click(); true`); // in one go: news from the app would undo it
  await until(text('Play away from home'));
  await snap('ts-intro');
  await press('a');
  await until(text('Your root password'));
  const tap = (label) => js(`[...document.querySelectorAll('#dialog button')].find((b) => b.textContent === ${JSON.stringify(label)}).click(); true`);
  const type = (t) => js(`for (const key of ${JSON.stringify(t)}) dispatchEvent(new KeyboardEvent('keydown', { key })); true`);
  await type('right');
  await snap('ts-password');
  await tap('Log in');
  await until(text('not the right password'));
  await type('Right 1');
  await tap('Log in');
  await until(`!!document.querySelector('.qr')`);
  await snap('ts-qr');
  w.set({ ts: 'Stopped', qr: false });
  await until(text('Signed in'));
  await js(`focus(document.querySelector('[data-row=ts-auto]')); true`);
  await snap('ts-ready');
  await js(`focus(document.querySelector('[data-row=find]')); true`);
  await press('a');
  await until(text('Which one is your PC'));
  await snap('find');
  await press('b');
  await js(`focus(document.querySelector('[data-row=pcHost]')); true`);
  await snap('settings-end');
  await press('a');
  await until(`!!document.querySelector('#dialog.typing')`);
  await snap('keypad');
  await press('x');
  await press('b');
  await until(`document.querySelector('#overlay').hidden`);
  fs.writeFileSync(path.join(w.dir, 'next.json'), '{"version":"1.0.999"}');
  await until(text('1.0.999 ready'));
  await js(`focus(document.querySelector('[data-row=update]')); true`);
  await snap('settings-update');
  await press('b');

  // Exit dialog
  await press('b');
  await until(text('Close PC Portal?'));
  await snap('exit');
  await press('b');

  // Errors
  w.set({ streamFails: true });
  await press('a');
  await until(text('The stream did not start'));
  await snap('error');
  w.set({ streamFails: false });
  await press('right');
  await press('a');
  await until(`document.querySelector('#overlay').hidden`);

  // Away, Tailscale sign in
  w.set({ ts: 'NeedsLogin' });
  w.network({ home: false, wifi: 30 });
  await until(text('Sign in to Tailscale'));
  await until(text('login.tailscale.com'));
  await snap('login');
  w.set({ ts: 'Stopped' });
  await until(`document.querySelector('#overlay').hidden && ${text('Away')} && ${text('Ready to play')}`);
  await until(`state.link && !state.measuring`); // a busy test machine can read as an unsteady link
  await snap('away');

  // Waking
  w.wakeTurnsPcOn = false;
  w.pcOn = false;
  await until(text('PC off'));
  await snap('asleep');
  await press('a');
  await until(text('Waking your PC'));
  await sleep(1200);
  await snap('waking');
  await until(text('The PC did not wake up'));
  await snap('error-wake');
  await press('right');
  await press('a');

  // Pairing on a fresh PC
  w.pcOn = true;
  w.set({ paired: false, pairSeconds: 2.5 });
  await until(text('PC on'));
  await press('y');
  await until(text('This only happens once'));
  await snap('unpaired');
  await press('a');
  await until(`!!document.querySelector('.pin')`);
  await snap('pairing');
  await until(`document.querySelector('#overlay').hidden`);

  // The menu over the stream: its page, driven by the words pad.py prints
  const menu = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, frame: false, backgroundColor: '#35513a', webPreferences: { preload: path.join(__dirname, '../app/preload.js') } });
  const did = [];
  require('electron').ipcMain.removeHandler('do');
  require('electron').ipcMain.handle('do', (e, name, value) => { did.push([name, value]); });
  menu.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
  await menu.loadFile(path.join(__dirname, '../app/ui/menu.html'));
  const tell = (m) => menu.webContents.send('state', m);
  const look = async (name) => {
    await sleep(400);
    fs.writeFileSync(path.join(shots, `${name}.png`), (await menu.webContents.capturePage()).toPNG());
    const bad = await menu.webContents.executeJavaScript(`(() => {
      const out = [];
      for (const e of document.querySelectorAll('#menu *')) {
        const r = e.getBoundingClientRect();
        if (r.right > 1281 || r.bottom > 801 || r.y < 0) out.push('off screen: ' + e.textContent.trim());
        if (e.id !== 'game' && getComputedStyle(e).display !== 'inline' && e.scrollWidth > e.clientWidth + 1) out.push('clipped: ' + e.textContent.trim());
        if (parseFloat(getComputedStyle(e).fontSize) < 16) out.push('small: ' + e.textContent.trim());
      }
      const kids = [...document.querySelector('#menu').children].map((e) => e.getBoundingClientRect());
      kids.forEach((r, i) => { if (i && r.top < kids[i - 1].bottom - 1) out.push('overlap at ' + i); });
      return out;
    })()`);
    assert.deepEqual(bad, [], name);
    console.log('ok', name);
  };
  const steer = async (...words) => { for (const word of words) { tell({ press: word }); await sleep(40); } };
  tell({ view: { title: names[5], combo: 'start+select', mode: 'balanced', words: '1280 x 800, 60 fps, 25 Mbps', stats: false, battery: { percent: 100, charging: true }, band: '5', live: { delayMs: 12, jitterMs: 21 } } });
  // The portal over the stream: the hole is clear (the page's background shows), the wall is not
  const pixel = async (x, y) => [...(await menu.webContents.capturePage({ x, y, width: 1, height: 1 })).toBitmap()].slice(0, 3).join();
  tell({ gate: 'show' });
  await sleep(300);
  await look('gate');
  assert.equal(await pixel(640, 300), '58,81,53');
  assert.notEqual(await pixel(60, 300), '58,81,53');
  tell({ gate: 'in' });
  await sleep(1200);
  assert.equal(await pixel(60, 300), '58,81,53');
  tell({ gate: 'out' });
  await sleep(1200);
  assert.notEqual(await pixel(60, 300), '58,81,53');
  tell({ gate: null });
  tell({ show: 'menu' });
  await sleep(600);
  await look('menu');
  await steer('down', 'right');
  await look('menu-mode');
  await steer('a');
  await steer('down', 'a', 'down', 'down', 'down', 'a');
  await look('menu-close');
  await steer('a', 'b');
  tell({ text: '' });
  tell({ show: 'hint' });
  await look('menu-hint');
  tell({ text: 'Battery at 14%' });
  await look('menu-battery');
  assert.deepEqual(did, [['mode', 'performance'], ['stats', undefined], ['close', undefined], ['resume', undefined]]);
  menu.destroy();

  assert.deepEqual(errors, []);
  console.log('E2E PASSED');
  // Quit like Steam does, and check Tailscale is put back.
  assert.equal(w.state().ts, 'Running');
  app.on('quit', () => {
    const s = w.state();
    console.log(s.ts === 'Stopped' && s.routes === false ? 'ok SIGTERM cleanup' : 'FAIL cleanup ' + JSON.stringify(s));
    w.close();
  });
  process.kill(process.pid, 'SIGTERM');
})().catch((e) => {
  console.error('E2E FAILED', e);
  process.exit(1);
});
