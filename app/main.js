'use strict';
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { Portal } = require('./core');

let win;
let portal;
let quitting = false;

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
    mode: (m) => portal.setMode(m),
    retest: () => { portal.retest(); },
    reconnect: () => { portal.connect(); },
    pair: () => { portal.pair(); },
    cancel: () => portal.cancel(),
    dismiss: () => portal.dismiss(),
    tryAgain: () => { portal.tryAgain(); },
    save: (s) => portal.saveSettings(s || {}),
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

// Every way out ends here, so Tailscale is put back before the process goes away.
app.on('will-quit', (e) => {
  if (quitting || !portal) return;
  e.preventDefault();
  quitting = true;
  portal.shutdown().finally(() => app.exit(0));
});
app.on('window-all-closed', () => app.quit());
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => app.quit());
