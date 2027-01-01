'use strict';
// The menu over a running stream: `pc-portal --menu`, started by main.js.
// gamescope only draws overlays that live on Steam's own display (:0), and Steam starts apps on another one,
// so this has to be a process of its own. It gets the state on stdin and answers with actions on stdout.
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const { execFileSync, spawn } = require('child_process');
const path = require('path');
const readline = require('readline');

app.disableHardwareAcceleration(); // the GPU belongs to the stream
app.setPath('userData', path.join(app.getPath('temp'), 'pc-portal-menu'));

const xprop = (...args) => execFileSync('xprop', args, { encoding: 'utf8', timeout: 3000 });
const say = (action, value) => process.stdout.write(JSON.stringify({ action, value }) + '\n');
const HINT_MS = 5000;
const OUT_MS = 150; // the menu's way out
const GATE_MS = 850; // the portal's way in or out, 12 ticks in scene.js
const FIRST_PICTURE_MS = 500; // from "connected" to the first frame of the game
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  if (!/= 0\s*$/.test(xprop('-root', 'GAMESCOPE_XWAYLAND_SERVER_ID'))) throw new Error('not in gaming mode');
  const { width, height } = screen.getPrimaryDisplay().size;
  const win = new BrowserWindow({
    x: 0, y: 0, width, height, frame: false, transparent: true, backgroundColor: '#00000000', show: false, focusable: false, skipTaskbar: true,
    title: 'PC Portal menu', webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  const id = String(win.getNativeWindowHandle().readUInt32LE(0));
  const mark = (name, value) => xprop('-id', id, '-f', name, '32c', '-set', name, value);
  mark('GAMESCOPE_NO_FOCUS', '1');
  mark('GAMESCOPE_EXTERNAL_OVERLAY', '1');
  await win.loadFile(path.join(__dirname, 'ui/menu.html'));
  win.webContents.setZoomFactor(height / 800);

  const pad = spawn('python3', ['-u', path.join(__dirname, 'pad.py'), process.env.PCP_COMBO || ''], { stdio: ['pipe', 'pipe', 'inherit'] });
  pad.on('exit', () => app.quit());
  let open = false;
  let hint;

  const show = (what) => {
    clearTimeout(hint);
    open = what === 'menu';
    // gamescope keeps drawing a hidden overlay's last picture until the mark is gone.
    mark('GAMESCOPE_EXTERNAL_OVERLAY', what ? '1' : '0');
    if (!what) { win.hide(); win.webContents.send('state', { gate: null }); return say('closed'); }
    win.webContents.send('state', { show: what });
    win.showInactive();
    if (open) say('opened');
    else hint = setTimeout(() => show(null), HINT_MS);
  };

  const leave = async () => {
    open = false;
    win.webContents.send('state', { leave: true });
    await sleep(OUT_MS);
  };

  // The wall of the connecting scene, over the stream. Its hole is transparent, so the PC behind it is the real one.
  let wall = false;
  const gate = async (way) => {
    clearTimeout(hint);
    if (way === 'off' || (way === 'in' && !wall)) { if (wall) show(null); wall = false; return; }
    if (way === 'show' && (wall || open)) return;
    if (way === 'in') await sleep(FIRST_PICTURE_MS);
    if (way === 'in' && !wall) return; // the stream ended meanwhile
    wall = true;
    win.webContents.send('state', { gate: way });
    if (way !== 'in') { mark('GAMESCOPE_EXTERNAL_OVERLAY', '1'); win.showInactive(); }
    if (way === 'show') return;
    await sleep(GATE_MS);
    if (way === 'in' && wall) { wall = false; if (!open) show(null); }
  };

  readline.createInterface({ input: pad.stdout }).on('line', (word) => {
    if (word === 'open') { wall = false; show('menu'); }
    else if (word === 'close') { pad.stdin.write('free\n'); leave().then(() => { if (!open) show(null); }); }
    else if (open) win.webContents.send('state', { press: word });
  });

  // [what the controller does, what the app is told]
  const actions = {
    resume: ['free'], stats: ['stats', 'stats'], mouse: ['mouse'],
    mode: ['quit', 'mode'], disconnect: ['quit', 'disconnect'], close: ['quit', 'close'],
  };
  ipcMain.handle('do', async (e, name, value) => {
    if (!open || !Object.hasOwn(actions, name)) return;
    const [press, tell] = actions[name];
    const quits = press === 'quit';
    if (!quits) pad.stdin.write(`${press}\n`); // the game has the controller back while the menu still moves
    await leave();
    if (quits) await gate('out'); // and the wall stays until PC Portal has drawn the same one
    if (tell) say(tell, value);
    if (quits) pad.stdin.write('quit\n');
    else if (!open) show(null);
  });

  readline.createInterface({ input: process.stdin })
    .on('line', (line) => {
      const m = JSON.parse(line);
      if (m.gate) return void gate(m.gate);
      if (m.hint) { if (!open && !wall) { win.webContents.send('state', { text: m.text || '' }); show('hint'); } } else win.webContents.send('state', { view: m });
    })
    .on('close', () => app.quit()); // PC Portal is gone, or the stream ended
  say('ready');
}).catch((e) => { console.error(e.message); app.exit(1); });
app.on('window-all-closed', () => app.quit());
