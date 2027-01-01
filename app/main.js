'use strict';
if (process.argv.includes('--menu')) return void require('./menu'); // the second process, see there
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { Portal } = require('./core');
const platform = require('./platform');

let win;
let portal;
let quitting = false;
let again = false; // pc-portal.sh starts the app anew when it ends with 75

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start);

function start() {
  // PCP_TEST is a JSON file with overrides, used only by the tests in this repository.
  const test = process.env.PCP_TEST ? require(process.env.PCP_TEST) : {};
  win = new BrowserWindow({
    width: 1280, height: 800, useContentSize: true, show: true, frame: false, fullscreen: !process.env.PCP_TEST,
    backgroundColor: '#0c1016', title: 'PC Portal',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', ...test.webPreferences },
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  portal = new Portal({
    screen: () => {
      const d = screen.getPrimaryDisplay();
      return d.size.width >= 1920 && d.size.height >= 1080 ? { width: 1920, height: 1080 } : { width: 1280, height: 800 };
    },
    onChange: (view) => { if (!win.isDestroyed()) win.webContents.send('state', view); },
    onFocus: () => {
      if (win.isDestroyed()) return;
      win.show();
      win.moveTop();
      if (!process.env.PCP_TEST) win.setFullScreen(true);
      win.focus();
      win.webContents.focus();
    },
    menu: startMenu,
    ...test.portal,
  });

  const actions = {
    // The UI asks for this once it runs: pc-portal.sh takes it as proof that a new version works.
    ready: () => {
      try { fs.writeFileSync(portal.file('loaded'), ''); } catch { /* the trial then rolls back */ }
      return portal.view();
    },
    play: (a) => { portal.play(Number(a?.id), a?.replace === true); },
    favourite: (title) => portal.favourite(String(title)),
    option: (name) => portal.option(name),
    stopGame: () => { portal.stopGame(); },
    buttons: (change) => portal.button(change),
    combo: () => portal.nextCombo(),
    wake: () => { portal.turnOn(); },
    powerOffAndExit: async () => { await portal.powerOff(); if (!portal.state.error) app.quit(); },
    own: (change) => portal.setOwn(change),
    closeGames: () => { portal.closeGames(); },
    powerOff: () => { portal.powerOff(); },
    mode: (m) => portal.setMode(m?.mode ?? null, m?.title ? String(m.title) : undefined),
    finishSetup: () => portal.finishSetup(),
    newsRead: () => portal.newsRead(),
    forgetPc: () => { portal.forgetPc(); },
    report: () => portal.writeReport(),
    keyboard: (open) => { platform.keyboard(!!open); },
    findPc: () => { portal.findPc(); },
    tsSetup: (a) => portal.tsSetup(String(a?.what), String(a?.password ?? '')),
    tsSignIn: () => { portal.tsSignIn(); },
    tsSignOut: () => { portal.tsSignOut(); },
    rescan: () => { portal.rescan(); },
    hide: (title) => portal.hide(String(title)),
    launcher: (a) => portal.chooseLauncher(a || {}),
    retest: () => { portal.retest(); },
    reconnect: () => { portal.connect(); },
    pair: () => { portal.pair(); },
    cancel: () => portal.cancel(),
    cancelStream: () => { portal.cancelStream(); },
    dismiss: () => portal.dismiss(),
    tryAgain: () => { portal.tryAgain(); },
    save: (s) => portal.saveSettings(s || {}),
    update: (what) => { portal.update(what); },
    restart: () => { again = true; app.quit(); },
    exit: () => app.quit(),
  };
  ipcMain.handle('do', (e, name, arg) => (Object.hasOwn(actions, name) ? actions[name](arg) : null));

  win.loadFile(path.join(__dirname, 'ui/index.html'));
  win.webContents.once('did-finish-load', () => {
    portal.tick();
    portal.start();
    setInterval(() => portal.tick(), test.tickMs || 5000);
  });
}

function startMenu(onAction, combo) {
  const child = spawn(process.execPath, ['--menu', '--no-sandbox', '--ozone-platform=x11'], { env: { ...process.env, DISPLAY: ':0', PCP_COMBO: combo }, stdio: ['pipe', 'pipe', 'inherit'] });
  child.on('error', () => {}); // no menu, but the stream works
  child.stdin.on('error', () => {});
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    try { onAction(JSON.parse(line)); } catch { /* Electron's own chatter */ }
  });
  return { send: (m) => child.stdin.writable && child.stdin.write(JSON.stringify(m) + '\n'), stop: () => child.stdin.end() };
}

// Every way out ends here, so Tailscale is put back before the process goes away.
app.on('will-quit', (e) => {
  if (quitting || !portal) return;
  e.preventDefault();
  quitting = true;
  portal.shutdown().finally(() => app.exit(again ? 75 : 0));
});
app.on('window-all-closed', () => app.quit());
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => app.quit());
