'use strict';
// A whole fake world: tailscale, streaming engine, gateway, PC (Sunshine) and NAS, all on 127.0.0.1.
// Nothing here can reach a real network: every address and the wake target are overridden.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { execFileSync } = require('child_process');
const dgram = require('dgram');

const ROUTER = '02:00:00:00:00:01';

const listen = (handler) => new Promise((resolve) => {
  const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(server));
});

async function world(opts = {}) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'pcp-'));
  const w = {
    dir, pcOn: true, nasUp: true, speedBytes: 4 << 20, wakes: 0, packets: 0, wakeTurnsPcOn: true,
    state: () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'state.json'))); } catch { return {}; } },
    set: (patch) => fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ ...w.state(), ...patch })),
    calls: (name) => {
      try {
        return fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n').map(JSON.parse).filter((c) => !name || c[0] === name).map((c) => c.slice(1));
      } catch { return []; }
    },
  };
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.chmodSync(path.join(__dirname, 'fake.py'), 0o755);
  for (const name of ['tailscale', 'pc-portal-engine']) fs.symlinkSync(path.join(__dirname, 'fake.py'), path.join(bin, name));
  process.env.FAKE_DIR = dir;
  w.set({ ts: 'Stopped', routes: false, paired: true, apps: [['Desktop', 1], ['Steam Big Picture', 2], ['Hollow Lantern', 3]] });

  w.network = ({ home = true, online = true, wifi = 58 } = {}) => {
    const net = path.join(dir, 'proc/net');
    fs.mkdirSync(net, { recursive: true });
    fs.writeFileSync(path.join(net, 'route'), 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\n'
      + (online ? 'wlan0\t00000000\t010200C0\t0003\t0\t0\t600\n' : ''));
    fs.writeFileSync(path.join(net, 'arp'), 'IP address HW type Flags HW address Mask Device\n'
      + `192.0.2.1 0x1 0x2 ${home ? ROUTER : '11:22:33:44:55:66'} * wlan0\n`);
    fs.writeFileSync(path.join(net, 'wireless'), `Inter-| sta\n face | tus\n wlan0: 0000 ${wifi}. -50. -256 0\n`);
  };
  w.network(opts);
  const bat = path.join(dir, 'sys/class/power_supply/BAT1');
  fs.mkdirSync(bat, { recursive: true });
  fs.writeFileSync(path.join(bat, 'capacity'), '76\n');
  fs.writeFileSync(path.join(bat, 'status'), 'Discharging\n');

  const pc = await listen((req, res) => {
    if (!w.pcOn) return req.socket.destroy();
    res.end(`<?xml version="1.0"?><root status_code="200"><hostname>PC</hostname>${w.tls ? `<HttpsPort>${w.tls.address().port}</HttpsPort>` : ''}<currentgame>${w.state().currentGame || 0}</currentgame></root>`);
  });
  if (opts.tls) { // Sunshine's second port, for paired devices
    const file = (n) => path.join(dir, n);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=t', '-keyout', file('k.pem'), '-out', file('c.pem')], { stdio: 'ignore' });
    const [key, cert] = ['k.pem', 'c.pem'].map((n) => fs.readFileSync(file(n), 'utf8'));
    fs.mkdirSync(file('identity/x'), { recursive: true });
    const line = (s) => `"@ByteArray(${s.replace(/\n/g, '\\n')})"`;
    fs.writeFileSync(file('identity/x/Moonlight.conf'), `[General]\ncertificate=${line(cert)}\nkey=${line(key)}\n`);
    w.cancels = 0;
    w.tls = await new Promise((resolve) => {
      const s = https.createServer({ key, cert }, (req, res) => {
        if (req.url.startsWith('/launch')) {
          (w.launched ||= []).push(new URL(req.url, 'https://x').searchParams.get('appid'));
          return res.end('<root status_code="200"><gamesession>1</gamesession></root>');
        }
        if (req.url.startsWith('/cancel')) {
          w.cancels++;
          if (!w.ignoresCancel) setTimeout(() => w.set({ currentGame: 0 }), 300); // the game takes a moment
        }
        const apps = w.state().apps.map(([name, id]) => `<App><AppTitle>${name}</AppTitle><ID>${id}</ID></App>`).join('');
        res.end(`<?xml version="1.0"?><root status_code="200">${req.url.startsWith('/applist') ? apps : `<currentgame>${w.state().currentGame || 0}</currentgame>`}</root>`);
      }).listen(0, '127.0.0.1', () => resolve(s));
    });
  }
  const nas = await listen((req, res) => {
    if (!w.nasUp) return req.socket.destroy();
    if (req.method === 'POST' && req.url === '/wake') {
      w.wakes++;
      if (w.wakeTurnsPcOn) w.pcOn = true;
      return res.end('sent');
    }
    if (req.url === '/ping') return res.end('pong');
    if (req.url === '/info') return res.end(JSON.stringify({ app: 'pc-portal', addresses: ['127.0.0.1', '100.64.0.5'] }));
    if (req.url === '/rescan' && req.method === 'POST') return res.end(String(w.scan ? 1000 : 0));
    if (req.url === '/library/rescan.json' && w.scan) return res.end(JSON.stringify(w.scan()));
    if (req.url.startsWith('/library/')) {
      const file = w.libraryDir && path.join(w.libraryDir, path.basename(req.url));
      if (!file || !fs.existsSync(file)) res.statusCode = 404;
      return res.end(res.statusCode === 404 ? '' : fs.readFileSync(file));
    }
    if (w.slowSpeed) { // trickles, as a bad link does
      const drip = setInterval(() => res.write(Buffer.alloc(50000, 7)), 50);
      return res.on('close', () => clearInterval(drip));
    }
    res.end(Buffer.alloc(w.speedBytes, 7));
  });
  const udp = dgram.createSocket('udp4');
  await new Promise((r) => udp.bind(0, '127.0.0.1', r));
  udp.on('message', (m) => {
    if (m.length !== 102) return;
    w.packets++;
    if (w.wakeTurnsPcOn) w.pcOn = true;
  });

  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config/settings.json'), JSON.stringify({ pcHost: '127.0.0.1', nasHome: '127.0.0.1', nasAway: '127.0.0.1', pcMac: '02:00:00:00:00:10', routerMac: ROUTER, location: 'auto' }));

  w.options = {
    awakePort: 0, // localhost always answers
    dir: path.join(dir, 'config'), engine: path.join(bin, 'pc-portal-engine'), tailscale: path.join(bin, 'tailscale'),
    moonlightConf: path.join(dir, 'identity/x/Moonlight.conf'), oldIdentity: path.join(dir, 'none'), proc: path.join(dir, 'proc'), sys: path.join(dir, 'sys'),
    pcPort: pc.address().port, nasPort: nas.address().port, wakeTargets: [['127.0.0.1', udp.address().port]],
    scanHosts: ['127.0.0.1'], tailscaleSetup: path.join(__dirname, 'fake_setup.py'),
    wakeTimeout: 1500, wakeResend: 300, pollMs: 100, shortStream: 200, speedWindow: 500,
    tsUpTimeout: 3000, tsLoginTimeout: 5000,
  };
  w.close = () => {
    for (const s of [pc, nas, w.tls].filter(Boolean)) { s.closeAllConnections(); s.close(); }
    udp.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return w;
}

module.exports = { world };
