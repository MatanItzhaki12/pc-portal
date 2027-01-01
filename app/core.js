'use strict';
// The app's behaviour. No Electron here, so it is tested with plain node.
const fs = require('fs');
const path = require('path');
const { randomInt } = require('crypto');
const { pathToFileURL, fileURLToPath } = require('url');
const sys = require('./system');
const { plan, MODES, OWN } = require('./plan');
const { Tailscale } = require('./tailscale');

// Empty until ~/.config/pc-portal/settings.json or the Settings page fills them in.
// Only the PC's address is needed. pcAway is its address in Tailscale; nasHome and nasAway are for the helper (nas/).
const DEFAULTS = { pcHost: '', pcMac: '', pcAway: '', nasHome: '', nasAway: '', routerMac: '', location: 'auto', tailscale: 'auto' };
const REQUIRED = ['pcHost'];
const SCREENS = ['Desktop', 'Steam Big Picture']; // the PC itself, not a game
// Sunshine entries that do something on the PC instead of being a game. Never shown, whatever a newer PC offers.
const TOOLS = 'PC Portal ';
const POWER_OFF = `${TOOLS}Shut Down`;
const CLOSE_GAMES = `${TOOLS}Close Games`;
const BUTTONS = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, start: 9 }; // as the browser counts them
const COMBOS = ['start+select', 'l3+r3', 'select+r1']; // the same names as in pad.py
// The engine's own names for its steps, in words that fit under the picture.
const STAGES = [['name resolution', 'Looking up your PC.'], ['rtsp', 'Agreeing on the picture.'], ['control', 'Connecting the controls.'], ['video', 'Opening the picture.'], ['audio', 'Opening the sound.'], ['input', 'Connecting the controls.']];
const INSTALL = path.resolve(__dirname, '../..'); // <install>/resources/app/core.js

const VALID = {
  pcHost: /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/,
  pcMac: /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/,
  nasHome: /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/,
  nasAway: /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/,
  routerMac: /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/,
  pcAway: /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/,
  location: /^(auto|home|away)$/,
  tailscale: /^(auto|off)$/,
};
const valid = (k, v) => VALID[k].test(v) || (v === '' && DEFAULTS[k] === '' && !REQUIRED.includes(k));
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/;

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2));
  fs.renameSync(file + '.tmp', file);
}

class Portal {
  constructor(opts) {
    const home = process.env.HOME || '';
    this.o = {
      dir: path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'pc-portal'),
      engine: null, // the streaming part, built from Moonlight; see engine/
      tailscale: null, // found by itself, see tailscale.js
      tailscaleSetup: path.join(__dirname, 'tailscale_setup.py'),
      scanHosts: null,
      oldIdentity: path.join(home, sys.OLD_MOONLIGHT, sys.IDENTITY),
      proc: '/proc', sys: '/sys',
      version: require('./package.json').version,
      nextPackage: path.join(`${INSTALL}.next`, 'resources/app/package.json'), // staged by updater.py
      updater: path.join(__dirname, 'updater.py'),
      pcPort: 47989, nasPort: sys.NAS_PORT,
      wakeTargets: null,
      wakeTimeout: 180000, wakeResend: 15000, pollMs: 2000, shortStream: 10000, speedWindow: 2500,
      tsUpTimeout: 30000, tsLoginTimeout: 180000,
      screen: () => ({ width: 1280, height: 800 }),
      onChange: () => {}, onFocus: () => {},
      menu: null, // (onAction) => ({ send, stop }): the menu over the stream, see menu.js
      leaveTimeout: 6000, settleMs: 700, hintDelay: 2500, powerOffTimeout: 90000, closeTimeout: 35000, askAgain: 4000, listAge: 5 * 60000, testAge: 10 * 60000,
      awakePort: 135,
      ...opts,
    };
    this.o.engine ||= this.file('engine/pc-portal-engine');
    this.o.moonlightConf ||= this.file(path.join('identity', sys.IDENTITY));
    this.adoptIdentity();
    const saved = readJson(this.file('settings.json'));
    this.settings = { ...DEFAULTS };
    for (const k of Object.keys(DEFAULTS)) if (typeof saved[k] === 'string' && valid(k, saved[k])) this.settings[k] = saved[k];
    this.lib = { apps: [], lastPlayed: {}, minutes: {}, favourites: [], launcher: {}, modes: {}, hidden: [], own: {}, links: {}, meta: {}, seen: {}, warm: false, homeRouter: '', menuHints: 0, sounds: true, stats: false, calm: false, swap: false, combo: COMBOS[0], buttons: {}, mode: 'auto', ...readJson(this.file('library.json')) };
    this.changes = readJson(path.join(__dirname, 'changes.json'));
    if (this.lib.setupDone === undefined) this.lib.setupDone = !!this.settings.pcHost; // the walk through is for new ones
    if (!fs.existsSync(this.file('library.json'))) this.lib.changesSeen = this.changes.id;
    if (!this.lib.autoSeen) Object.assign(this.lib, { autoSeen: true, mode: 'auto' }); // once, when auto is new to this device
    this.ts = new Tailscale({
      bin: this.o.tailscale, marker: this.file('tailscale-owned'),
      upTimeout: this.o.tsUpTimeout, loginTimeout: this.o.tsLoginTimeout,
    });
    this.state = {
      away: null, online: true, pc: 'checking', runningId: 0, paired: null, pairing: null, busy: null, error: null,
      login: null, left: false, scan: null, found: null, ts: { kind: null }, pcName: '', report: null, measuring: false, link: null, external: false, battery: null, wifi: null, band: null,
      version: this.o.version, update: this.stagedVersion(), engine: this.engineVersion(), updates: {},
    };
    try { this.pictures = new Set(fs.readdirSync(this.file('art'))); } catch { this.pictures = new Set(); }
    this.netKey = null;
    this.queue = Promise.resolve();
    this.cancelled = false;
    this.moonlight = null;
    this.closed = false;
  }

  // Whoever paired with the separate Moonlight app stays paired.
  adoptIdentity() {
    const to = this.o.moonlightConf;
    if (fs.existsSync(to) || !sys.identity(this.o.oldIdentity)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    fs.copyFileSync(this.o.oldIdentity, to);
    fs.chmodSync(to, 0o600);
  }

  file(name) { return path.join(this.o.dir, name); }

  stagedVersion() { return readJson(this.o.nextPackage).version || null; }

  get missing() { return REQUIRED.some((k) => !this.settings[k]); }

  view() {
    const s = this.state;
    const tiles = this.tiles();
    const all = tiles.filter((t) => !SCREENS.includes(t.launchers[0].app));
    const shown = (t) => t.running || !this.lib.hidden.includes(t.title);
    const games = all.filter(shown);
    const away = !!s.away;
    return {
      ...s, games: games.length ? games : tiles.some(shown) ? tiles.filter(shown) : tiles, screens: games.length ? tiles.filter((t) => !all.includes(t)) : [],
      hidden: all.filter((t) => this.lib.hidden.includes(t.title)).map((t) => t.title),
      combo: COMBOS.includes(this.lib.combo) ? this.lib.combo : COMBOS[0], buttons: { ...BUTTONS, ...this.lib.buttons },
      helper: !!this.nas(), setup: !this.lib.setupDone, warm: this.lib.warm, news: this.lib.changesSeen === this.changes.id ? null : this.changes.text,
      played: Object.values(this.lib.minutes).reduce((a, b) => a + b, 0), pinPage: this.settings.pcHost && `https://${this.settings.pcHost}:47990/pin`, canPowerOff: s.pc === 'on' && !!this.powerApp, canCloseGames: s.pc === 'on' && !!this.closeApp, canWake: !s.away || !!this.settings.nasAway, sounds: this.lib.sounds, stats: this.lib.stats, calm: this.lib.calm, swap: this.lib.swap, mode: this.lib.mode, own: this.lib.own, settings: this.settings, missing: this.missing,
      plan: plan(this.lib.mode, s.link, away, this.o.screen(), this.lib.own),
      words: Object.fromEntries(MODES.map((m) => [m, plan(m, s.link, away, this.o.screen(), this.lib.own).words])),
    };
  }

  // One tile per game: apps with the same title and different launchers share one.
  tiles() {
    const known = this.lib.apps.filter((a) => !a.name.startsWith(TOOLS));
    const apps = known.length ? known : [{ id: 0, name: 'Desktop', art: null }];
    const tiles = new Map();
    for (const app of apps) {
      const m = this.lib.meta[app.name] || {};
      const title = m.title || app.name;
      const t = tiles.get(title) || {
        title, art: null, hero: null, logo: null, genre: m.genre || '', pad: m.pad || '', launchers: [], mode: this.lib.modes[title] || null,
        last: 0, minutes: 0, added: 0, running: false, favourite: this.lib.favourites.includes(title),
      };
      t.launchers.push({ id: app.id, app: app.name, name: m.variant || '' });
      t.art ||= app.art;
      t.hero ||= this.cached(m.hero);
      t.logo ||= this.cached(m.logo);
      t.last = Math.max(t.last, this.lib.lastPlayed[app.name] || 0);
      t.minutes += this.lib.minutes[app.name] || 0;
      t.added = Math.max(t.added, this.lib.seen[app.name] || 0);
      if (app.id && app.id === this.state.runningId) { t.running = true; t.runningId = app.id; }
      tiles.set(title, t);
    }
    for (const t of tiles.values()) {
      const usual = t.launchers.find((l) => l.id === t.runningId) || t.launchers.find((l) => l.app === this.lib.launcher[t.title]);
      t.id = (usual || t.launchers[0]).id;
      t.launcherChosen = !!usual || t.launchers.length === 1;
    }
    return [...tiles.values()].sort((a, b) => b.running - a.running || b.last - a.last || a.title.localeCompare(b.title));
  }

  get closeApp() { return this.lib.apps.find((a) => a.name === CLOSE_GAMES); }

  get powerApp() { return this.lib.apps.find((a) => a.name === POWER_OFF); }

  cached(name) {
    if (!name || !this.pictures?.has(name)) return null;
    return pathToFileURL(path.join(this.o.dir, 'art', name)).href;
  }

  saveLib() { writeJson(this.file('library.json'), this.lib); }

  favourite(title) {
    const f = this.lib.favourites;
    this.lib.favourites = f.includes(title) ? f.filter((t) => t !== title) : [...f, title];
    this.saveLib();
    this.set({});
  }

  // Look for new and deleted games now, instead of waiting for the next look by itself.
  async rescan() {
    if (this.scanning || this.state.busy || this.state.external || this.missing) return;
    if (this.state.pc !== 'on') return this.set({ scan: { text: 'Turn your PC on first' } });
    if (!this.nas()) { // then Sunshine's own list is all there is
      this.appsStale = true;
      await this.serial(() => this.refresh());
      return this.set({ scan: { text: 'Read again from Sunshine' } });
    }
    this.scanning = true;
    this.set({ scan: { busy: true, text: 'Looking through your PC' } });
    const r = await sys.rescan(this.nas(), this.o.nasPort, { pollMs: this.o.pollMs, onState: (s) => this.set({ scan: { busy: true, text: s.note || 'Looking through your PC' } }) });
    const names = (list, word) => (!list?.length ? '' : `${list.length} ${word}${list.length < 3 ? `: ${list.join(', ')}` : ''}`);
    const text = !r ? 'The helper at home did not answer' : r.note || [names(r.added, 'new'), names(r.removed, 'removed')].filter(Boolean).join(', ') || 'Nothing new';
    if (r && (r.added?.length || r.removed?.length)) {
      // Sunshine starts again with the new list, which takes about half a minute.
      this.set({ scan: { busy: true, text: 'Adding them on your PC' } });
      const wanted = (apps) => r.added.every((n) => apps.some((a) => a.name === n)) && !r.removed.some((n) => apps.some((a) => a.name === n));
      for (const end = Date.now() + 90000; Date.now() < end && !this.closed && !this.state.busy; await sys.sleep(this.o.pollMs)) {
        this.appsStale = true;
        await this.serial(() => this.refresh());
        if (wanted(this.lib.apps)) break;
      }
    }
    this.scanning = false;
    const scan = { text };
    this.set({ scan });
    setTimeout(() => { if (this.state.scan === scan && !this.closed) this.set({ scan: null }); }, 20000).unref(); // old news
  }

  // Out of the list, or back in it. Nothing happens to the game on the PC.
  hide(title) {
    const h = this.lib.hidden;
    this.lib.hidden = h.includes(title) ? h.filter((t) => t !== title) : [...h, title];
    this.saveLib();
    this.set({});
  }

  chooseLauncher({ title, app } = {}) {
    if (!this.tiles().find((t) => t.title === title)?.launchers.some((l) => l.app === app)) return;
    this.lib.launcher[title] = app;
    this.saveLib();
    this.set({});
  }

  titleOf(name) { return this.lib.meta[name]?.title || name; }

  modeOf(name) { return this.lib.modes[this.titleOf(name)] || this.lib.mode; }

  // Settings, Updates. One at a time, and never next to a stream: a download would fight it for the network.
  async update(what) {
    if (!['app', 'engine'].includes(what) || this.updating || this.state.external) return;
    this.updating = true;
    const tell = (text) => this.set({ updates: { ...this.state.updates, [what]: text }, engine: this.engineVersion() });
    tell(what === 'engine' ? 'Getting the newest' : 'Looking');
    const r = await sys.run('python3', [this.o.updater, ...(what === 'engine' ? ['engine'] : [])], { timeout: 20 * 60000, onText: (t, log) => { const m = !log && t.match(/Downloading, \d+%/g); if (m) tell(m.at(-1)); } });
    this.updating = false;
    this.state.update = this.stagedVersion();
    tell(what === 'engine' ? r.out.trim().split('\n').pop() || 'Could not update' : /skipped/.test(r.out) ? 'Could not update' : 'Up to date');
  }

  engineVersion() {
    const build = sys.read(path.join(path.dirname(this.o.engine), 'build.txt')).trim();
    return build.split('-')[0] || null;
  }

  // Give an action another button. The action that had it gets the old one, so none is ever lost. null puts all back.
  button(change) {
    if (!change) this.lib.buttons = {};
    else {
      const now = { ...BUTTONS, ...this.lib.buttons };
      const { action, index } = change;
      if (!Object.hasOwn(now, action) || !Number.isInteger(index) || index < 0 || index > 11) return;
      const other = Object.keys(now).find((a) => now[a] === index);
      if (other) now[other] = now[action];
      now[action] = index;
      this.lib.buttons = now;
    }
    this.saveLib();
    this.set({});
  }

  nextCombo() {
    this.lib.combo = COMBOS[(COMBOS.indexOf(this.lib.combo) + 1) % COMBOS.length];
    this.saveLib();
    this.set({});
  }

  option(name) {
    if (!['sounds', 'stats', 'calm', 'swap', 'warm'].includes(name)) return;
    this.lib[name] = !this.lib[name];
    this.saveLib();
    this.set({});
  }

  set(patch) {
    Object.assign(this.state, patch);
    const view = this.view();
    const key = JSON.stringify(view);
    if (key === this.sent) return; // most looks at the PC find nothing new, and a redraw costs battery
    this.sent = key;
    this.o.onChange(view);
    this.menu?.send(this.menuView());
  }

  // ---- the menu over the stream ----

  menuView() {
    const v = this.view();
    const name = this.state.busy?.name || '';
    const mode = this.modeOf(name);
    return { title: this.titleOf(name), mode, words: v.words[mode], stats: v.stats, battery: v.battery, band: v.band, live: this.live || null, combo: v.combo };
  }

  fromMenu({ action, value }) {
    if (action === 'ready') {
      this.menuUp = true;
      this.menu?.send(this.menuView());
      this.showHint();
    } else if (action === 'opened') this.watchLink();
    else if (action === 'closed') this.menuOpen = false;
    else if (action === 'stats') this.option('stats'); // the menu has already switched it in Moonlight
    else if (action === 'mode' && MODES.includes(value)) { this.setMode(value, this.titleOf(this.state.busy?.name || '')); this.leave('again'); }
    else if (action === 'disconnect' || action === 'close') this.leave(action);
  }

  // How to open the menu, the first few times: once the game is there and nothing moves over it any more.
  showHint() {
    if (!this.menuUp || !this.state.busy?.connected || this.hinted || this.lib.menuHints >= 3) return;
    this.hinted = true;
    setTimeout(() => {
      if (!this.menu || !this.state.busy?.connected) return;
      this.lib.menuHints++;
      this.saveLib();
      this.menu.send({ hint: true });
    }, this.o.hintDelay);
  }

  // The menu's window can also draw the portal over the live stream: show it, go in, or take it away.
  gate(what) { if (this.menuUp) this.menu?.send({ gate: what }); }

  // The menu has pressed Moonlight's quit combo. This says what follows, and helps if Moonlight ignores it.
  leave(then) {
    this.after = then;
    clearTimeout(this.leaving);
    this.leaving = setTimeout(() => { this.endStream(); }, this.o.leaveTimeout);
  }

  async watchLink() {
    if (this.menuOpen) return;
    this.menuOpen = true;
    while (this.menuOpen && this.menu && !this.closed) {
      this.live = await sys.ping(this.nas(), this.o.nasPort);
      this.menu?.send(this.menuView());
      await sys.sleep(1500);
    }
    this.menuOpen = false;
  }

  fail(title, text, retry) {
    this.retry = retry || null;
    this.set({ busy: null, external: false, error: { title, text, canRetry: !!retry } });
  }

  // Network decisions run one at a time.
  serial(fn) {
    const next = this.queue.then(() => (this.closed ? undefined : fn()));
    this.queue = next.catch((e) => this.fail('Something went wrong', e.message));
    return this.queue;
  }

  // ---- where are we ----

  networkKey() {
    const r = sys.defaultRoute(this.o.proc);
    return r ? `${r.iface} ${r.ip} ${sys.read(path.join(this.o.proc, 'net/arp')).split('\n').find((l) => l.startsWith(r.ip + ' '))?.split(/\s+/)[3] || ''}` : '';
  }

  async detect() {
    const route = sys.defaultRoute(this.o.proc);
    if (!route) return { online: false, away: null };
    if (this.settings.location !== 'auto') return { online: true, away: this.settings.location === 'away' };
    // Our own router is enough to be home. Its address can be unknown for a moment after the network changed, and
    // "away" is expensive: it sends everything through Tailscale. So ask a few times before believing that.
    // Without routerMac only our own helper counts, so another network's device at that address does not.
    // With neither, it is the router behind which the PC answered last time; before that, this must be home.
    const { routerMac, nasHome } = this.settings;
    const router = (routerMac || (nasHome ? '' : this.lib.homeRouter)).toLowerCase().replace(/-/g, ':');
    if (!router && !nasHome) return { online: true, away: false };
    let mac = null;
    for (let i = 0; router && !mac && i < 5; i++) {
      if (i) await sys.sleep(this.o.pollMs);
      mac = await sys.gatewayMac(this.o.proc, sys.defaultRoute(this.o.proc) || route);
    }
    const helper = () => sys.request(`http://${this.settings.nasHome}:${this.o.nasPort}/ping`, { timeout: 2500 })
      .then((r) => String(r.body) === 'pong', () => false);
    const home = router ? mac === router : (await helper()) || (await helper());
    return { online: true, away: !home };
  }

  // What a working connection at home tells us, so nobody has to type it: the router, and the PC's MAC to wake it.
  async learn() {
    const { pcHost, pcMac, routerMac, nasHome } = this.settings;
    if (this.state.away !== false || this.state.paired !== true || !PRIVATE.test(pcHost)) return;
    const mac = pcMac ? null : sys.arpMac(this.o.proc, pcHost);
    if (mac) {
      this.settings.pcMac = mac;
      writeJson(this.file('settings.json'), { ...readJson(this.file('settings.json')), pcMac: mac });
      this.set({});
    }
    if (routerMac || nasHome) return;
    const route = sys.defaultRoute(this.o.proc);
    const router = route && (await sys.gatewayMac(this.o.proc, route));
    if (!router || router === this.lib.homeRouter || (this.ts.bin && (await this.ts.status()).state === 'Running')) return;
    this.lib.homeRouter = router;
    this.saveLib();
  }

  pcHost() { return (this.state.away && this.settings.pcAway) || this.settings.pcHost; }

  async findPc() {
    if (this.state.found?.busy) return;
    this.set({ found: { busy: true, list: [] } });
    const { list, helper } = await sys.findPcs(this.o.pcPort, this.o.proc, this.o.scanHosts, this.o.nasPort);
    if (helper && !this.settings.nasHome && valid('nasHome', helper.home) && valid('nasAway', helper.away)) {
      const found = { nasHome: helper.home, nasAway: this.settings.nasAway || helper.away };
      Object.assign(this.settings, found);
      writeJson(this.file('settings.json'), { ...readJson(this.file('settings.json')), ...found });
    }
    this.set({ found: { list } });
  }

  finishSetup() { this.lib.setupDone = true; this.lib.changesSeen = this.changes.id; this.saveLib(); this.set({}); }

  newsRead() { this.lib.changesSeen = this.changes.id; this.saveLib(); this.set({}); }

  // Start over with another PC. Games, play times and the helper stay as they are.
  async forgetPc() {
    if (this.state.busy || this.state.external) return;
    Object.assign(this.settings, { pcHost: '', pcMac: '', pcAway: '' });
    writeJson(this.file('settings.json'), { ...readJson(this.file('settings.json')), pcHost: '', pcMac: '', pcAway: '' });
    Object.assign(this.lib, { apps: [], setupDone: false });
    this.saveLib();
    Object.assign(this.state, { paired: null, found: null, runningId: 0, pcName: '', error: null });
    await this.connect();
  }

  // For a bug report: what the app knows, without addresses or names of games.
  writeReport() {
    const s = this.state;
    const facts = { version: this.o.version, engine: this.engineVersion(), pc: s.pc, paired: s.paired, away: s.away, online: s.online, band: s.band, link: s.link, games: this.lib.apps.length,
      mode: this.lib.mode, tailscale: s.ts, helper: !!this.nas(), error: s.error, lastEngineMessage: this.said || null, screen: this.o.screen(), updateLog: sys.read(this.file('update.log')).slice(-2000) };
    const text = JSON.stringify(facts, null, 2).replace(/\b(\d{1,3}\.){3}\d{1,3}\b/g, '(address)').replace(/\b([0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, '(address)');
    const file = path.join(this.o.reportDir || process.env.HOME || this.o.dir, 'pc-portal-report.txt');
    try { fs.writeFileSync(file, text + '\n'); this.set({ report: `Saved as ${path.basename(file)} in your home folder` }); } catch (e) { this.set({ report: `Could not save it: ${e.code}` }); }
  }

  // ---- Tailscale, an extension the user can add ----

  async tsInfo() {
    const { state } = await this.ts.status();
    const kind = !this.ts.bin ? null : this.ts.ours ? 'ours' : 'other';
    const password = (await sys.run('passwd', ['-S'], { timeout: 3000 })).out.split(' ')[1]; // NP: none was ever set
    const ip = kind && state !== 'NeedsLogin' ? (await sys.run(this.ts.bin, ['ip', '-4'], { timeout: 5000 })).out.trim().split('\n')[0] : '';
    this.set({ ts: { kind, ip: /^[\d.]+$/.test(ip) ? ip : '', noPassword: password === 'NP', signedIn: ['Running', 'Stopped', 'Starting'].includes(state), broken: !!kind && state === 'Unavailable', version: kind ? await this.ts.version() : null } });
  }

  // install also updates and repairs. The password goes to sudo and is kept nowhere. Resolves {ok, error}.
  async tsSetup(what, password) {
    if (!['install', 'remove'].includes(what) || this.settingUp || this.state.busy || this.state.external) return { ok: false, error: 'Not now. Try again in a moment.' };
    if (this.ts.bin && !this.ts.ours && !this.ts.given) return { ok: false, error: 'This Tailscale was not added by PC Portal.' };
    this.settingUp = true;
    this.ts.cancel();
    let last = {};
    await this.serial(async () => {
      if (what === 'remove') await this.ts.release();
      let rest = '';
      await sys.run('python3', [this.o.tailscaleSetup, what], {
        input: `${password}\n`, timeout: 15 * 60000,
        onText: (text, log) => {
          if (log) return;
          const lines = (rest + text).split('\n');
          rest = lines.pop();
          for (const line of lines) { try { last = JSON.parse(line); } catch { continue; } if (last.step) this.set({ tsStep: last.step }); }
        },
      });
    });
    this.settingUp = false;
    this.set({ tsStep: null });
    await this.tsInfo();
    if (last.ok && what === 'install' && !this.state.ts.signedIn) this.tsSignIn();
    return { ok: !!last.ok, error: last.error || 'It stopped halfway. Try again.' };
  }

  // Once, from Settings. At home it is turned off again right after.
  tsSignIn() {
    this.ts.cancel();
    return this.serial(async () => {
      this.loginSkipped = false;
      const r = await this.ts.up((url, qr) => this.set({ login: { url, qr, asked: true } }));
      if (this.closed) return;
      if (!this.state.away) await this.ts.release();
      await this.tsInfo();
      if (this.loginSkipped || r.ok) this.set({ login: null });
      else if (r.needsLogin) this.set({ login: { ...this.state.login, url: r.url || this.state.login?.url || null, asked: true } });
      else { this.set({ login: null }); this.fail('Could not sign in', r.error, () => this.tsSignIn()); }
    });
  }

  async tsSignOut() {
    await this.serial(async () => { await this.ts.logout(); await this.ts.release(); });
    await this.tsInfo();
  }

  async start() {
    this.tsInfo();
    // The first start after an install: the engine is a separate download.
    if (!fs.existsSync(this.o.engine)) this.engineTried = Date.now();
    if (!fs.existsSync(this.o.engine)) this.update('engine').then(() => { if (fs.existsSync(this.o.engine)) this.connect(); });
    await this.connect();
    if (this.lib.warm && this.state.pc === 'asleep' && !this.state.error && this.lib.setupDone) this.turnOn();
  }

  connect() {
    this.ts.cancel(); // a sign-in still waiting from last time would hold the queue
    this.abort?.abort();
    let arrived = false;
    const turn = this.turn = (this.turn || 0) + 1;
    return this.serial(async () => {
      if (turn !== this.turn) return; // a newer one is waiting behind it
      await this.testing;
      this.loginSkipped = false;
      this.set({ pc: 'checking', link: null, login: null, error: null });
      if (this.missing) {
        await this.ts.release();
        return this.set({ pc: 'setup', away: null });
      }
      const where = await this.detect();
      this.netKey = this.networkKey();
      this.set(where);
      if (!where.online) return this.set({ pc: 'unreachable' });
      const through = where.away && this.useTs;
      if (through) {
        const r = await this.ts.up((url, qr) => this.set({ login: { url, qr } }));
        if (this.closed) return;
        if (!r.ok) {
          if (this.loginSkipped) return this.set({ pc: 'unreachable', login: null });
          this.set({ pc: 'unreachable', login: r.needsLogin ? { ...this.state.login, url: r.url || this.state.login?.url || null } : null });
          if (!r.needsLogin) this.fail('Cannot connect from here', r.error, () => this.connect());
          return;
        }
        this.set({ login: null });
      } else {
        await this.ts.release();
      }
      // What this network could carry last time is good enough to start with; the test runs behind it.
      const known = this.lib.links[this.netKey];
      if (known) { this.measuredAt = known.at; this.set({ link: known }); }
      await this.refresh();
      if (where.away && !through && this.state.pc !== 'on') {
        this.fail('You are away from home', this.ts.bin ? 'Tailscale is set to never turn on. Change it in Settings, Away from home.' : 'To reach your PC from here, set up Tailscale in Settings, Away from home.', () => this.connect());
      }
      arrived = true;
    }).then(() => (arrived ? this.measure() : undefined));
  }

  get useTs() { return !!this.ts.bin && this.settings.tailscale === 'auto'; }

  // Called on a timer by the shell.
  async tick() {
    this.set({ battery: sys.battery(this.o.sys), wifi: sys.wifiBars(this.o.proc), update: this.stagedVersion() });
    this.warnBattery();
    // The engine could not be fetched at the first start: again, now and then, until it is there.
    if (!this.updating && !this.state.external && !fs.existsSync(this.o.engine) && Date.now() - (this.engineTried || 0) > 60000) { this.engineTried = Date.now(); this.update('engine'); }
    if (this.missing || this.state.busy || this.state.external || this.state.measuring || this.state.login || this.ticking) return;
    this.ticking = true;
    try {
      const key = this.networkKey();
      if (key !== this.netKey && key !== this.newKey) {
        this.newKey = key; // a cable or Wi-Fi that blinks is back by the next look
      } else if (key !== this.netKey) {
        await this.connect();
      } else if (this.state.online) {
        this.newKey = null;
        await this.serial(() => this.refresh());
        // At home only: away, a test can cost money on a phone's connection.
        if (!this.state.away && Date.now() - this.measuredAt > this.o.testAge) await this.measure();
      }
    } finally {
      this.ticking = false;
    }
  }

  async pcOffState() {
    // Windows answers but Sunshine does not: it is still starting. Port 135 is open on every Windows PC at home.
    const [starting, nas] = await Promise.all([
      !this.state.away && this.o.awakePort && sys.answers(this.settings.pcHost, this.o.awakePort), !!this.nas() && sys.answers(this.nas(), this.o.nasPort)]);
    // Without a helper nobody can tell "off" from "not there", but at home a wake signal is worth a try.
    return starting ? 'starting' : nas || (!this.nas() && !this.state.away && this.settings.pcMac) ? 'asleep' : 'unreachable';
  }

  async info() {
    const info = await sys.serverInfo(this.pcHost(), this.o.pcPort, sys.identity(this.o.moonlightConf));
    if (info?.httpsPort) this.httpsPort = info.httpsPort;
    return info;
  }

  async refresh() {
    let info = await this.info();
    if (!info && this.state.pc === 'on') { // one lost answer is not a sleeping PC
      await sys.sleep(this.o.pollMs);
      info = await this.info();
    }
    if (this.state.busy) return;
    if (!info) {
      this.appsStale = true;
      return this.set({ pc: await this.pcOffState(), runningId: 0 });
    }
    const wasOn = this.state.pc === 'on';
    this.set({ pc: 'on', runningId: info.currentGame, pcName: info.name });
    if (!wasOn || this.appsStale || this.state.paired === null || Date.now() - this.appsAt > this.o.listAge) { await this.loadApps(info); await this.learn(); }
  }

  async endStream() {
    const child = this.moonlight;
    if (!child) return;
    const gone = new Promise((r) => child.once('close', r));
    child.kill('SIGTERM');
    await Promise.race([gone, sys.sleep(1500)]);
    if (this.moonlight === child) child.kill('SIGKILL');
  }

  // Changed your mind while it still connects.
  cancelStream() {
    if (this.state.busy?.kind !== 'streaming' || this.state.busy.connected || !this.moonlight) return;
    this.after = 'cancel';
    this.endStream();
  }

  // Once per stream, over the game, while there is time to find a charger.
  warnBattery() {
    const b = this.state.battery;
    const level = !b || b.charging || b.percent > 15 ? 0 : b.percent > 5 ? 1 : 2; // once at 15% and once more at 5%
    if (!this.menu || level <= (this.warned || 0)) return;
    this.warned = level;
    this.menu.send({ hint: true, text: `Battery at ${b.percent}%` });
  }

  // The engine prints one JSON line per step. Each moves the picture forward; the last one means the game is on screen.
  follow(name) {
    let rest = '';
    let stages = 0;
    const title = this.lib.meta[name]?.title || name;
    const step = (progress, text, connected = false) => {
      if (this.state.busy?.kind === 'streaming') this.set({ busy: { ...this.state.busy, title, progress: Math.max(progress, this.state.busy.progress || 0), step: text, connected } });
    };
    return (text, log) => {
      if (log) return; // only stdout carries the steps
      const lines = (rest + text).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.event === 'searching') step(0.3, 'Found the way to your PC.');
        else if (m.event === 'app') step(0.4, 'Your PC answered.');
        else if (m.event === 'session') step(0.5, 'Starting it on your PC.');
        else if (m.event === 'stage') {
          if (/establishment/i.test(m.name)) this.gate('show'); // the game's window opens right after these
          step(Math.min(0.95, 0.5 + ++stages * 0.05), STAGES.find(([word]) => m.name?.toLowerCase().includes(word))?.[1] || 'Linking your PC to this Deck.');
        }
        else if (m.event === 'connected') {
          step(1, '', true);
          this.gate('in');
          this.showHint();
        }
        else if (['failed', 'error'].includes(m.event)) this.said = m.text;
        else if (m.event === 'stageFailed') this.said = `It stopped at: ${m.name}.`;
      }
    };
  }

  async moonlightRun(args, opts) {
    const env = { XDG_CONFIG_HOME: path.resolve(this.o.moonlightConf, '../..') };
    return sys.run(this.o.engine, args, { ...opts, env });
  }

  async loadApps(info) {
    const tls = sys.identity(this.o.moonlightConf);
    // Asking Sunshine takes milliseconds. Moonlight's own list can hang, so it is only the fallback.
    let apps = tls && info?.httpsPort ? await sys.appList(this.pcHost(), info.httpsPort, tls) : null;
    if (!apps) {
      const r = await this.moonlightRun(['list', '--csv', this.pcHost()], { timeout: 45000 });
      apps = sys.parseAppList(r.out);
      if (!apps) {
        if (/not been paired/i.test(r.err + r.out)) return this.set({ paired: false });
        this.appsStale = true;
        if (r.code === -1 || /not installed/i.test(r.err)) this.fail('The streaming part is missing', 'Get it in Settings, under Updates.', () => this.connect());
        return;
      }
    }
    this.appsStale = false;
    this.appsAt = Date.now();
    await sys.each(apps, async (app) => {
      if (app.art && fs.existsSync(fileURLToPath(app.art))) return;
      const file = path.join(this.o.dir, 'art', `${app.id}.img`);
      const have = fs.existsSync(file) || (tls && info?.httpsPort && (await sys.boxArt(this.pcHost(), info.httpsPort, tls, app.id, file)));
      app.art = have ? pathToFileURL(file).href : null;
    });
    this.lib.apps = apps;
    const first = !Object.keys(this.lib.seen).length; // then nothing is new, or everything would be
    for (const a of apps) this.lib.seen[a.name] ??= first ? 0 : Date.now();
    this.saveLib();
    this.set({ paired: true, pairing: null });
    this.loadPictures(); // not awaited: the games are usable without them
  }

  nas() { return this.state.away ? this.settings.nasAway : this.settings.nasHome; }

  async loadPictures() {
    if (!this.nas()) return;
    const meta = await sys.library(this.nas(), this.o.nasPort);
    if (!Object.keys(meta).length) return;
    this.lib.meta = meta;
    this.saveLib();
    this.set({});
    const names = Object.values(meta).flatMap((m) => [m.logo, m.hero]).filter(Boolean);
    await sys.each(names.filter((n) => !this.pictures.has(n)), async (name) => {
      if (this.closed || this.state.external) return; // never compete with a stream; the rest comes next time
      if (!(await sys.picture(this.nas(), this.o.nasPort, name, path.join(this.o.dir, 'art', name)))) return;
      this.pictures.add(name);
      this.set({});
    });
    this.tidy(names);
  }

  // Pictures of games that are gone, or that got a new cover.
  tidy(names) {
    const keep = new Set([...names, ...this.lib.apps.map((a) => `${a.id}.img`)]);
    for (const name of fs.existsSync(this.file('art')) ? fs.readdirSync(this.file('art')) : []) {
      if (keep.has(name) || !/\.(img|jpg|png)$/.test(name)) continue;
      fs.rmSync(path.join(this.o.dir, 'art', name), { force: true });
      this.pictures.delete(name);
    }
  }

  measure() {
    if (this.state.external || !this.state.online || this.missing || this.closed || !this.nas()) return undefined;
    return (this.testing ||= this.test().finally(() => { this.testing = null; }));
  }

  async test() {
    const key = this.netKey;
    const { signal } = this.abort = new AbortController();
    this.set({ measuring: true });
    const [link, band] = await Promise.all([sys.measure(this.nas(), this.o.nasPort, { windowMs: this.o.speedWindow, signal }), sys.wifiBand(this.o.proc)]);
    if (signal.aborted) return this.set({ measuring: false, band });
    this.measuredAt = Date.now();
    if (link) {
      const links = Object.entries({ ...this.lib.links, [key]: { ...link, at: this.measuredAt } });
      this.lib.links = Object.fromEntries(links.sort((a, b) => b[1].at - a[1].at).slice(0, 6));
      this.saveLib();
    }
    return this.set({ link, measuring: false, band });
  }

  async retest() {
    if (this.state.busy || this.missing) return;
    await this.serial(async () => { this.appsStale = true; await this.refresh(); });
    await this.measure();
  }

  // For one game, or without a title for all others. null: this game goes with the others again.
  setMode(mode, title) {
    if (title && mode === null) delete this.lib.modes[title];
    else if (!MODES.includes(mode)) return;
    else if (title) this.lib.modes[title] = mode;
    else this.lib.mode = mode;
    writeJson(this.file('library.json'), this.lib);
    this.set({});
  }

  saveSettings(next) {
    for (const k of Object.keys(DEFAULTS)) {
      if (next[k] === undefined) continue;
      if (!valid(k, String(next[k]))) return { ok: false, key: k };
    }
    const changedPc = next.pcHost && next.pcHost !== this.settings.pcHost;
    for (const k of Object.keys(DEFAULTS)) if (next[k] !== undefined) this.settings[k] = next[k];
    // Merged into the file, so values the page does not show (routerMac) are never dropped.
    const changed = Object.fromEntries(Object.keys(DEFAULTS).filter((k) => next[k] !== undefined).map((k) => [k, next[k]]));
    writeJson(this.file('settings.json'), { ...readJson(this.file('settings.json')), ...changed });
    if (changedPc) {
      this.lib.apps = [];
      writeJson(this.file('library.json'), this.lib);
      this.state.paired = null;
    }
    this.appsStale = true;
    clearTimeout(this.soon);
    if (Object.keys(changed).join() === 'location') {
      this.set({ pc: 'checking' });
      this.soon = setTimeout(() => this.connect(), this.o.settleMs);
    } else this.connect();
    return { ok: true };
  }

  // ---- pairing ----

  async pair() {
    if (this.state.external || this.missing) return;
    const pin = String(randomInt(0, 10000)).padStart(4, '0');
    this.set({ pairing: { pin }, external: true, error: null });
    const r = await this.moonlightRun(['pair', this.pcHost(), '--pin', pin], { timeout: 180000, onChild: (c) => { this.moonlight = c; } });
    this.moonlight = null;
    this.set({ external: false });
    this.o.onFocus();
    await this.serial(async () => this.loadApps(await this.info()));
    if (this.state.paired !== true && !this.closed) {
      this.set({ pairing: null });
      this.fail('Pairing did not finish', r.code === -2 ? 'No PIN was entered on the PC in time.' : 'Check that the PC is on and that you typed the PIN in Sunshine.', () => this.pair());
    }
  }

  // ---- play ----

  // replace: the user agreed to close the game that is running.
  async play(appId, replace = false) {
    if (this.missing || this.state.busy || this.state.external || this.state.login) return;
    const app = this.lib.apps.find((g) => g.id === appId) || this.lib.apps[0] || { id: 0, name: 'Desktop' };
    this.cancelled = false;
    this.set({ error: null, busy: { kind: 'preparing', name: app.name } });
    await this.queue; // let a running network check finish
    if (this.cancelled) return this.set({ busy: null });
    if (!this.state.online) return this.fail('No network', 'Connect to Wi-Fi and try again.', () => this.play(appId));

    if (this.state.away && this.useTs && (await this.ts.status()).state !== 'Running') {
      return this.fail('Not connected to home', 'Tailscale is off. Try again to connect.', () => this.connect());
    }
    let info = await this.info();
    if (!info) {
      info = await this.wake(app, appId);
      if (!info) return;
    }
    this.set({ pc: 'on', busy: { kind: 'preparing', name: app.name } });
    if (this.state.paired !== true) await this.loadApps(info);
    if (this.state.paired === false) return this.set({ busy: null });
    if (this.state.paired !== true) return this.fail('Could not read your games', 'Your PC did not send the list. Check it and try again.', () => this.play(appId));
    // At home the last result is fresh enough, and the test must not take bandwidth from the game.
    if (!this.state.link || (this.state.away && Date.now() - this.measuredAt > this.o.testAge)) await this.measure();
    else this.abort?.abort();
    if (this.cancelled) return this.set({ busy: null });

    // "Desktop" tile with id 0 is the placeholder shown before the list was ever loaded.
    const real = appId ? app : this.lib.apps.find((g) => g.name === 'Desktop') || this.lib.apps[0];
    if (replace && info.currentGame && info.currentGame !== real.id) {
      this.set({ busy: { kind: 'stopping', name: real.name }, external: true });
      if (!(await this.closeRunning())) return this.fail('Could not close the other game', 'Close it on the PC and try again.', () => this.play(appId, true));
      if (this.cancelled) return this.set({ busy: null, external: false });
    }
    const title = this.lib.meta[real.name]?.title;
    if (title) this.lib.launcher[title] = real.name; // names, because Sunshine changes an id when the cover changes
    this.set({ busy: { kind: 'streaming', name: real.name, title, progress: 0.25 }, external: true });
    this.said = null;
    this.warned = false;
    const started = Date.now();
    const mode = () => plan(this.modeOf(real.name), this.state.link, !!this.state.away, this.o.screen(), this.lib.own);
    this.hinted = false;
    this.menuUp = false;
    this.menu = this.o.menu?.((a) => this.fromMenu(a), this.view().combo) || null;
    this.state.left = false;
    let r;
    do { // again with other picture settings when the menu asked for that
      this.after = null;
      r = await this.moonlightRun(sys.streamArgs(this.pcHost(), real.name, mode(), this.lib.stats, this.lib.swap, this.lib.own), { onText: this.follow(real.name), onChild: (c) => { this.moonlight = c; } });
      clearTimeout(this.leaving);
      this.moonlight = null;
      if (this.after === 'again' && !this.closed) {
        this.set({ left: true, busy: { kind: 'streaming', name: real.name, title, progress: 0.25 } });
        await sys.sleep(150); // the app has drawn the same portal by now
        this.gate('off');
      }
    } while (this.after === 'again' && !this.closed);
    const asked = this.after;
    const menu = this.menu;
    this.menu = null;
    setTimeout(() => menu?.stop(), this.closed ? 0 : 250); // not before the app has drawn what is under it
    if (this.closed) return;
    this.o.onFocus();
    const quick = Date.now() - started < this.o.shortStream;
    // The menu's own ways out end with the portal on the screen; every other end is drawn by the app.
    const closing = asked === 'close';
    Object.assign(this.state, { left: closing || asked === 'disconnect', busy: null, external: false });
    if (!closing) this.set({});
    if (!asked && (r.code !== 0 || quick)) {
      this.fail('The stream did not start', r.code === -1 ? 'The streaming part is missing. Get it in Settings, under Updates.'
        : this.said || 'It closed right away. Check that the PC is awake and paired.', () => this.play(appId));
    } else if (asked !== 'cancel') {
      this.lib.lastPlayed[real.name] = Date.now();
      this.lib.minutes[real.name] = (this.lib.minutes[real.name] || 0) + Math.round((Date.now() - started) / 60000);
      this.saveLib();
    }
    this.appsStale = true; // a game may have been installed or removed meanwhile
    if (closing) { // straight on to closing, without showing the games in between
      this.state.runningId ||= real.id;
      return this.stopGame();
    }
    await this.serial(() => this.refresh());
  }

  // The PC page: only turn it on, start nothing.
  async turnOn() {
    if (this.missing || this.state.busy || this.state.external || this.state.login) return;
    this.cancelled = false;
    this.set({ error: null, busy: { kind: 'waking', name: '', seconds: 0 } });
    await this.queue;
    if (!(await this.wake({ name: '' }, null))) return;
    this.set({ busy: null, pc: 'on' });
    this.appsStale = true;
    await this.serial(() => this.refresh());
  }

  async wake(app, appId) {
    const again = () => (appId === null ? this.turnOn() : this.play(appId));
    const total = this.o.wakeTimeout;
    const started = Date.now();
    let sentAt = 0;
    let sentOnce = false;
    while (!this.cancelled && !this.closed) {
      if (Date.now() - sentAt >= this.o.wakeResend || !sentAt) {
        sentAt = Date.now();
        try {
          await this.sendWake();
          sentOnce = true;
        } catch {
          if (!sentOnce) {
            this.fail('Could not wake the PC', !this.state.away ? 'The wake signal could not be sent. Is its MAC address in Settings?' : this.nas() ? 'The helper at home did not answer.' : 'Only a helper at home can wake it from here. See the README on GitHub.', again);
            return null;
          }
        }
      }
      const elapsed = Date.now() - started;
      this.set({ pc: 'waking', busy: { kind: 'waking', name: app.name, seconds: Math.floor(elapsed / 1000), total: Math.round(total / 1000) } });
      const info = await this.info();
      if (info) return info;
      if (elapsed >= total) {
        const off = await this.pcOffState();
        this.set({ pc: off });
        this.fail('The PC did not wake up', 'It did not answer in time. Check that it has power and that Wake on LAN is on.', again);
        return null;
      }
      await sys.sleep(Math.min(1000, this.o.pollMs));
    }
    this.set({ busy: null, pc: await this.pcOffState() });
    return null;
  }

  async sendWake() {
    if (!this.state.away) {
      const host = this.settings.pcHost;
      const subnet = /^(\d+\.){3}\d+$/.test(host) ? [[host.replace(/\d+$/, '255'), 9]] : [];
      return sys.wakeLocal(this.settings.pcMac, this.o.wakeTargets || [['255.255.255.255', 9], ...subnet]);
    }
    if (!this.settings.nasAway) throw new Error('no helper');
    const r = await sys.request(`http://${this.settings.nasAway}:${this.o.nasPort}/wake`, { method: 'POST', timeout: 5000 });
    if (r.status !== 200 && r.status !== 429) throw new Error('helper refused');
  }

  // True once nothing runs on the PC, also when the game was closed there already.
  // Right after a stream the PC may be too busy with its screens to answer, so asking goes on until the game is gone.
  async closeRunning() {
    const tls = sys.identity(this.o.moonlightConf);
    let asked = 0;
    for (const end = Date.now() + this.o.closeTimeout; !this.closed; await sys.sleep(Math.min(500, this.o.pollMs))) {
      const info = await this.info();
      if (info && !info.currentGame) { this.state.runningId = 0; return true; }
      if (Date.now() > end) break;
      if (Date.now() - asked < this.o.askAgain) continue;
      if (tls && this.httpsPort) await sys.closeApp(this.pcHost(), this.httpsPort, tls);
      else if (info) await this.moonlightRun(['quit', this.pcHost()], { timeout: 8000 });
      asked = Date.now();
    }
    return false;
  }

  async stopGame() {
    if (this.state.busy || this.state.external || !this.state.runningId) return;
    this.set({ busy: { kind: 'stopping' }, external: true });
    const closed = await this.closeRunning();
    this.set({ busy: null, external: false });
    this.o.onFocus();
    if (!closed) this.fail('Could not stop the game', this.closeApp ? 'Try again closes every game that is still open there.' : 'Try again, or close it on the PC.', () => (this.closeApp ? this.closeGames() : this.stopGame()));
    await this.serial(() => this.refresh());
  }

  // Windows still asks about unsaved work: the command on the PC does not force anything.
  // Advanced settings. null puts all of them back.
  setOwn(change) {
    if (!change) this.lib.own = {};
    else for (const [k, v] of Object.entries(change)) if (Object.hasOwn(OWN, k) && OWN[k].includes(v)) this.lib.own[k] = v;
    this.saveLib();
    this.set({});
  }

  // Everything that still runs from a game's folder, also what Sunshine lost sight of.
  async closeGames() {
    if (this.state.busy || this.state.external || !this.closeApp) return;
    this.set({ busy: { kind: 'stopping', all: true }, external: true, error: null });
    await this.closeRunning();
    const info = await this.info();
    const tls = sys.identity(this.o.moonlightConf);
    const ok = !!info && !!tls && (await sys.launch(this.pcHost(), info.httpsPort, tls, this.closeApp.id)) && (await this.closeRunning());
    this.set({ busy: null, external: false });
    this.o.onFocus();
    if (!ok) this.fail('Could not close the games', 'Try again, or close them through Desktop.', () => this.closeGames());
    await this.serial(() => this.refresh());
  }

  async powerOff() {
    if (this.state.busy || this.state.external || !this.powerApp) return;
    this.set({ busy: { kind: 'poweroff' }, external: true, error: null });
    const done = (title, text) => {
      this.set({ busy: null, external: false });
      this.o.onFocus();
      if (title) this.fail(title, text, () => this.powerOff());
    };
    let info = await this.info();
    const tls = sys.identity(this.o.moonlightConf);
    if (info?.currentGame) { // Sunshine runs one thing at a time
      await this.closeRunning();
      info = await this.info();
    }
    if (!info || !tls || !(await sys.launch(this.pcHost(), info.httpsPort, tls, this.powerApp.id))) {
      return done('Could not shut down the PC', 'Sunshine did not accept it. Try again in a moment.');
    }
    const until = Date.now() + this.o.powerOffTimeout;
    while (Date.now() < until && !this.closed) {
      await sys.sleep(this.o.pollMs);
      if (await this.info()) continue;
      await sys.sleep(this.o.pollMs);
      if (await this.info()) continue; // one lost answer is not a PC that is off
      this.set({ pc: 'asleep', runningId: 0 });
      return done();
    }
    done('The PC is still on', 'A program may be asking to save something. Look at it through Desktop.');
  }

  cancel() {
    this.cancelled = true;
    if (this.state.login) {
      this.loginSkipped = true;
      this.ts.cancel();
      this.set({ login: null });
    }
  }

  dismiss() { this.set({ error: null }); }

  tryAgain() {
    const retry = this.retry;
    this.set({ error: null });
    return retry?.();
  }

  async shutdown() {
    if (this.closed) return;
    this.closed = true;
    this.cancelled = true;
    this.abort?.abort();
    this.ts.stopped = true;
    this.ts.cancel();
    this.menu?.stop();
    if (this.moonlight) await this.endStream();
    await this.ts.release();
  }
}

module.exports = { Portal, DEFAULTS };
