'use strict';
// Everything that touches the outside world. Commands always use argument lists, never a shell.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const net = require('net');
const dgram = require('dgram');
const { spawn } = require('child_process');
const { randomBytes } = require('crypto');

const OLD_MOONLIGHT = '.var/app/com.moonlight_stream.Moonlight/config'; // the separate app that older versions used
const IDENTITY = 'Moonlight Game Streaming Project/Moonlight.conf';
const NAS_PORT = 47900;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Steam injects its overlay and runtime libraries; system tools must not load them.
function cleanEnv() {
  const env = { ...process.env };
  delete env.LD_PRELOAD;
  delete env.LD_LIBRARY_PATH;
  return env;
}

// Start a command. Resolves {code, out, err}; code is -1 if it could not start, -2 on timeout.
function run(file, args, { timeout = 0, onText, onChild, env = {}, input } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(file, args, { env: { ...cleanEnv(), ...env }, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ code: -1, out, err: e.message });
    }
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    onChild?.(child);
    const timer = timeout ? setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout) : null;
    const keep = (s, d) => (s + d).slice(-200000);
    child.stdout.on('data', (d) => { out = keep(out, d); onText?.(String(d)); });
    child.stderr.on('data', (d) => { err = keep(err, d); onText?.(String(d), true); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: timedOut ? -2 : (code ?? -3), out, err }); });
  });
}

function request(url, { method = 'GET', timeout = 3000, tls, limit = 8e6 } = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    // Sunshine uses a self-signed certificate.
    const req = lib.request(url, { method, agent: false, ...(tls ? { ...tls, rejectUnauthorized: false } : {}) }, (res) => {
      const parts = [];
      let n = 0;
      res.on('data', (d) => { parts.push(d); n += d.length; if (n > limit) req.destroy(new Error('too large')); });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    const timer = setTimeout(() => req.destroy(new Error('timeout')), timeout);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end();
  });
}

// ---- network ----

// Default gateway from /proc, skipping tunnels. null when there is no network.
function defaultRoute(proc) {
  let best = null;
  for (const line of read(path.join(proc, 'net/route')).split('\n').slice(1)) {
    const [iface, dest, gw, flags, , , metric] = line.trim().split(/\s+/);
    if (dest !== '00000000' || !(parseInt(flags, 16) & 2) || /^(tailscale|tun|wg)/.test(iface)) continue;
    const ip = gw.match(/../g).reverse().map((h) => parseInt(h, 16)).join('.');
    if (!best || Number(metric) < best.metric) best = { iface, ip, metric: Number(metric) };
  }
  return best;
}

function arpMac(proc, ip) {
  for (const line of read(path.join(proc, 'net/arp')).split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f[0] === ip && f[3] !== '00:00:00:00:00:00') return f[3].toLowerCase();
  }
  return null;
}

// True if something at host answers: a connection or a refusal both count.
function answers(host, port, timeout = 1500) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeout, () => done(false));
    s.on('connect', () => done(true));
    s.on('error', (e) => done(e.code === 'ECONNREFUSED'));
  });
}

async function gatewayMac(proc, route) {
  let mac = arpMac(proc, route.ip);
  if (mac) return mac;
  await answers(route.ip, 53, 700); // any traffic fills the ARP table
  return arpMac(proc, route.ip);
}

// ---- link test against the NAS helper ----

async function ping(host, port = NAS_PORT) {
  try {
    const times = [];
    for (let i = 0; i < 8; i++) {
      const t = process.hrtime.bigint();
      const r = await request(`http://${host}:${port}/ping`, { timeout: 2000 });
      if (r.status !== 200) return null;
      times.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
    const sorted = [...times].sort((a, b) => a - b);
    return { delayMs: sorted[4], jitterMs: times.slice(1).reduce((s, t, i) => s + Math.abs(t - times[i]), 0) / (times.length - 1) };
  } catch {
    return null;
  }
}

async function measure(host, port = NAS_PORT, { windowMs = 2500, mb = 16, enough = 75, signal } = {}) {
  try {
    const delays = await ping(host, port);
    if (!delays) return null;
    // Wi-Fi dips for seconds at a time and never reads too high, so the best of a few tries is the truth.
    let mbps = 0;
    for (let i = 0; i < 3 && mbps < enough && !signal?.aborted; i++) mbps = Math.max(mbps, (await throughput(`http://${host}:${port}/speed?mb=${mb}`, windowMs, signal)) || 0);
    return mbps ? { ...delays, mbps } : null;
  } catch {
    return null;
  }
}

// Time the download, but stop after windowMs so a slow link does not stall the app.
function throughput(url, windowMs, signal) {
  return new Promise((resolve) => {
    let bytes = 0;
    let start = 0;
    let timer;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(guard);
      const s = start ? Number(process.hrtime.bigint() - start) / 1e9 : 0;
      req.destroy();
      resolve(bytes > 32768 && s > 0 ? (bytes * 8) / s / 1e6 : null);
    };
    const req = http.get(url, { agent: false }, (res) => {
      if (res.statusCode !== 200) return finish();
      res.on('data', (d) => {
        if (!start) { start = process.hrtime.bigint(); timer = setTimeout(finish, windowMs); return; }
        bytes += d.length;
      });
      res.on('end', finish);
      res.on('error', finish);
    });
    const guard = setTimeout(finish, windowMs + 3000);
    signal?.addEventListener('abort', finish, { once: true });
    req.on('error', finish);
  });
}

// ---- wake ----

function magicPacket(mac) {
  const m = Buffer.from(mac.replace(/[:-]/g, ''), 'hex');
  if (m.length !== 6) throw new Error('bad MAC address');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(m)]);
}

async function wakeLocal(mac, targets) {
  const packet = magicPacket(mac);
  const sock = dgram.createSocket('udp4');
  await new Promise((r) => sock.bind(0, r));
  sock.setBroadcast(true);
  let sent = 0;
  for (const [host, port] of targets) {
    await new Promise((r) => sock.send(packet, port, host, (e) => { if (!e) sent++; r(); }));
  }
  sock.close();
  if (!sent) throw new Error('could not send the wake signal');
}

// ---- the PC (Sunshine) ----

const tag = (xml, name) => (xml.match(new RegExp(`<${name}>([^<]*)</${name}>`)) || [])[1];

// Moonlight's own client identity, needed to read the running game and cover art.
function identity(confFile) {
  const text = read(confFile);
  const get = (key) => {
    const m = text.match(new RegExp(`^${key}="?@ByteArray\\((.*)\\)"?\\s*$`, 'm'));
    return m && m[1].replace(/\\n/g, '\n').replace(/\\r/g, '');
  };
  const cert = get('certificate');
  const key = get('key');
  return cert && key ? { cert, key } : null;
}

async function serverInfo(host, port, tls, timeout = 2000) {
  try {
    const q = '/serverinfo?uniqueid=0123456789ABCDEF';
    const r = await request(`http://${host}:${port}${q}`, { timeout });
    let xml = String(r.body);
    if (r.status !== 200 || !xml.includes('<root')) return null;
    const httpsPort = tag(xml, 'HttpsPort');
    if (tls && httpsPort) {
      try {
        const s = await request(`https://${host}:${httpsPort}${q}`, { timeout: 2000, tls });
        if (s.status === 200 && String(s.body).includes('<currentgame>')) xml = String(s.body);
      } catch { /* the plain answer is enough */ }
    }
    return { name: tag(xml, 'hostname') || '', httpsPort: Number(httpsPort) || null, currentGame: Number(tag(xml, 'currentgame')) || 0 };
  } catch {
    return null;
  }
}

const XML = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (_, d, h, n) =>
  (n ? XML[n.toLowerCase()] : String.fromCodePoint(d ? Number(d) : parseInt(h, 16))));

// The games as Sunshine lists them; null when it will not say (not paired, or another host program).
function parseAppXml(xml) {
  if (!/<root status_code="200"/.test(xml)) return null;
  const apps = (xml.match(/<App>[\s\S]*?<\/App>/g) || [])
    .map((a) => ({ id: Number(tag(a, 'ID')), name: unescapeXml(tag(a, 'AppTitle') || ''), art: null }))
    .filter((a) => a.id && a.name);
  return apps.length ? apps : null;
}

async function appList(host, httpsPort, tls) {
  try {
    const r = await request(`https://${host}:${httpsPort}/applist?uniqueid=0123456789ABCDEF`, { timeout: 5000, tls });
    return parseAppXml(String(r.body));
  } catch {
    return null;
  }
}

async function boxArt(host, httpsPort, tls, appId, file) {
  try {
    const url = `https://${host}:${httpsPort}/appasset?uniqueid=0123456789ABCDEF&appid=${appId}&AssetType=2&AssetIdx=0`;
    const r = await request(url, { timeout: 5000, tls });
    const isImage = r.body.length > 100 && (r.body.readUInt32BE(0) === 0x89504e47 || r.body.readUInt16BE(0) === 0xffd8);
    if (r.status !== 200 || !isImage) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, r.body);
    return true;
  } catch {
    return false;
  }
}

// Start an app on the PC without watching it: Sunshine runs its command as soon as a paired device asks.
async function launch(host, httpsPort, tls, appId) {
  const q = new URLSearchParams({
    uniqueid: '0123456789ABCDEF', appid: appId, mode: '1280x800x60', additionalStates: 1, sops: 0,
    rikey: randomBytes(16).toString('hex'), rikeyid: 1, localAudioPlayMode: 1, surroundAudioInfo: 196610,
  });
  try {
    const r = await request(`https://${host}:${httpsPort}/launch?${q}`, { timeout: 15000, tls });
    return /<root[^>]*status_code="200"/.test(String(r.body));
  } catch {
    return false;
  }
}

// Ask Sunshine to close what runs. Moonlight's own "quit" never returns here: it stops looking at the PC once it has
// found it, so it does not see the game end. Whether it worked is read from serverInfo.
async function closeApp(host, httpsPort, tls) {
  try {
    await request(`https://${host}:${httpsPort}/cancel?uniqueid=0123456789ABCDEF`, { timeout: 15000, tls });
  } catch { /* serverInfo tells */ }
}

// fn for every item, a few at a time.
async function each(items, fn, atOnce = 4) {
  const rest = [...items];
  await Promise.all(Array.from({ length: atOnce }, async () => { while (rest.length) await fn(rest.shift()); }));
}

// Every PC with Sunshine in this network: [{host, name}].
// And the helper, which knows its own address in Tailscale: {home, away}.
async function findPcs(port, proc, hosts, nasPort) {
  const found = [];
  let helper = null;
  if (!hosts) {
    const own = (os.networkInterfaces()[defaultRoute(proc)?.iface] || []).find((a) => a.family === 'IPv4')?.address;
    hosts = own ? Array.from({ length: 254 }, (_, i) => own.replace(/\d+$/, i + 1)) : [];
  }
  await each(hosts, async (host) => {
    const [info, about] = await Promise.all([serverInfo(host, port, null, 1000),
      request(`http://${host}:${nasPort}/info`, { timeout: 1000, limit: 2000 }).then((r) => JSON.parse(String(r.body)), () => null)]);
    if (info) found.push({ host, name: info.name || host });
    if (about?.app === 'pc-portal') helper ||= { home: host, away: (about.addresses || []).map(String).find((a) => a !== host) || '' };
  }, 64);
  return { list: found, helper };
}

// ---- Moonlight ----

function csvRow(line) {
  const out = [];
  const re = /("(?:[^"]|"")*"|[^,]*)(,|$)/g;
  let m;
  while ((m = re.exec(line))) {
    const v = m[1];
    out.push(v.startsWith('"') ? v.slice(1, -1).replace(/""|\\"/g, '"') : v);
    if (!m[2]) break;
  }
  return out;
}

function parseAppList(out) {
  const lines = out.split('\n').map((l) => l.trimEnd());
  const at = lines.findIndex((l) => l.startsWith('Name, ID,'));
  if (at < 0) return null;
  return lines.slice(at + 1).filter(Boolean).map(csvRow)
    .filter((f) => f.length >= 7 && Number(f[1]) && f[4] !== 'true')
    .map((f) => ({ id: Number(f[1]), name: f[0], art: f[6].startsWith('file:') ? f[6] : null }));
}

function streamArgs(host, app, p, stats = false, swap = false, own = {}) {
  return ['stream', '--resolution', `${p.width}x${p.height}`, '--fps', String(p.fps), '--bitrate', String(p.bitrate),
    '--video-codec', p.codec, '--display-mode', 'fullscreen', '--no-hdr',
    own.pacing ? '--frame-pacing' : '--no-frame-pacing', own.sound ? '--audio-on-host' : '--no-audio-on-host',
    stats ? '--performance-overlay' : '--no-performance-overlay', swap ? '--swap-gamepad-buttons' : '--no-swap-gamepad-buttons', '--', host, app];
}

// ---- Deck status ----

function read(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function battery(sys) {
  const dir = path.join(sys, 'class/power_supply');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  const bat = names.find((n) => /^BAT/.test(n));
  if (!bat) return null;
  const percent = parseInt(read(path.join(dir, bat, 'capacity')), 10);
  const number = (...names) => names.map((n) => parseInt(read(path.join(dir, bat, n)), 10)).find((n) => n > 0) || 0;
  const charging = /^(Charging|Full)/.test(read(path.join(dir, bat, 'status')));
  const hours = charging ? 0 : number('charge_now', 'energy_now') / (number('current_now', 'power_now') || Infinity);
  return Number.isFinite(percent) ? { percent, charging, minutes: Math.round((hours * 60) / 10) * 10 || null } : null;
}

// 0 to 4 bars, or null when not on Wi-Fi.
function wifiBars(proc) {
  const line = read(path.join(proc, 'net/wireless')).split('\n').slice(2).find((l) => l.includes(':'));
  if (!line) return null;
  const quality = parseFloat(line.trim().split(/\s+/)[2]);
  return Number.isFinite(quality) ? Math.max(0, Math.min(4, Math.ceil((quality / 70) * 4))) : null;
}

// '2.4', '5' or '6' (GHz), 'cable', or null when unknown.
async function wifiBand(proc) {
  const route = defaultRoute(proc);
  if (route && !/^wl/.test(route.iface)) return 'cable';
  const r = await run('iw', ['dev', 'wlan0', 'link'], { timeout: 3000 });
  const mhz = Number((r.out.match(/freq: (\d+)/) || [])[1]);
  return !mhz ? null : mhz < 3000 ? '2.4' : mhz < 5930 ? '5' : '6';
}

// What the NAS helper knows about the games: title, launcher, background, logo, input. {} when it has nothing.
async function library(host, port) {
  try {
    const r = await request(`http://${host}:${port}/library/library.json`, { timeout: 5000 });
    return (r.status === 200 && JSON.parse(String(r.body)).games) || {};
  } catch {
    return {};
  }
}

// Ask the NAS to look for new and deleted games on the PC. Resolves its report {added, removed, note}, or null.
async function rescan(host, port, { timeout = 180000, pollMs = 2000, onState } = {}) {
  const ask = (method, file) => request(`http://${host}:${port}${file}`, { method, timeout: 5000 });
  try {
    const r = await ask('POST', '/rescan');
    const at = Number(String(r.body));
    if (r.status !== 200 || !at) return null;
    for (const end = Date.now() + timeout; Date.now() < end; await sleep(pollMs)) {
      const s = await ask('GET', '/library/rescan.json').then((x) => (x.status === 200 ? JSON.parse(String(x.body)) : null), () => null);
      if (!s || s.asked < at) continue;
      if (s.done) return s;
      onState?.(s);
    }
  } catch { /* no helper, or an old one */ }
  return null;
}

const PICTURE = /^[0-9a-f]{16}\.jpg$|^\d{1,10}\.png$/;
async function picture(host, port, name, file) {
  if (!PICTURE.test(name)) return false;
  try {
    const r = await request(`http://${host}:${port}/library/${name}`, { timeout: 15000 });
    if (r.status !== 200 || !r.body.length) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', r.body);
    fs.renameSync(file + '.tmp', file);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  wifiBand, library, picture, rescan, closeApp, each,
  OLD_MOONLIGHT, IDENTITY, NAS_PORT, sleep, run, request, defaultRoute, gatewayMac, arpMac, findPcs, answers, ping, measure, magicPacket, wakeLocal,
  identity, serverInfo, appList, launch, parseAppXml, boxArt, parseAppList, streamArgs, battery, wifiBars, read,
};
