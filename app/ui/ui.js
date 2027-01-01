'use strict';
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const send = (name, arg) => window.portal.do(name, arg);

let state = null;
let tab = 'play';
let selected = null; // title of the game the portal shows
let picked = false; // the user chose it, so a list that loads later must not move it
let filter = localStorage.getItem('filter') || 'all';
let query = '';
let local = null; // overlay owned by the UI: {type: 'exit' | 'keypad' | 'search' | 'launcher' | 'switch' | 'stop' | 'hide'}
let overlayKey = '';
let focused = null;
let lastRunning = 0;
const place = {}; // tab -> what had the focus there

const TABS = ['play', 'library', 'pc', 'settings'];
let advanced = false; // shown until the app closes
let cameFrom = 'play'; // the tab behind a game's page
const RECENT = 12;
const FIELDS = [
  ['pcHost', 'PC address', 'Not set'], ['pcMac', 'PC MAC address, to wake it', 'Found by itself'],
];
const HELPER = [['nasHome', 'Its address at home', 'None'], ['nasAway', 'Its address in Tailscale', 'None']]; // optional, see nas/
const MODES = { auto: 'Auto', quality: 'Quality', balanced: 'Balanced', performance: 'Fast' };
// What a button can do here, and how each button is called on the Deck.
const ACTIONS = [['a', 'Select'], ['b', 'Back'], ['x', 'Search, close game'], ['y', 'Favourite, test again'], ['lb', 'Tab to the left'], ['rb', 'Tab to the right'],
  ['lt', 'Skip back'], ['rt', 'Skip ahead'], ['start', 'Open Settings']];
const BUTTONS = { 0: 'A', 1: 'B', 2: 'X', 3: 'Y', 4: 'L1', 5: 'R1', 6: 'L2', 7: 'R2', 8: 'View', 9: 'Menu', 10: 'L3', 11: 'R3' };
const COMBOS = { 'start+select': 'View and Menu', 'l3+r3': 'L3 and R3', 'select+r1': 'View and R1' };
const keyName = (action) => BUTTONS[state?.buttons?.[action]] || '?';
const LOCATION = { auto: 'Automatic', home: 'Always home', away: 'Always away' };
const FILTERS = [
  ['all', 'All', () => true], ['fav', 'Favourites', (g) => g.favourite],
  ['pad', 'Controller', (g) => g.pad === 'full'], ['mouse', 'Mouse', (g) => g.pad === 'mouse'],
];
const STAR = '<svg viewBox="0 0 24 24"><path d="M12 2.6l2.9 6 6.5.9-4.7 4.6 1.1 6.5L12 17.5l-5.8 3.1 1.1-6.5L2.6 9.5l6.5-.9z"/></svg>';

// ---- focus ----

const root = () => ($('#overlay').hidden ? document.body : $('#dialog'));
const focusables = () => [...root().querySelectorAll('[data-focus]')].filter((e) => !e.hidden && e.offsetParent);

function focus(e, quiet) {
  document.querySelectorAll('.focus').forEach((f) => f.classList.remove('focus'));
  if (e && focused && e !== focused && !quiet) sound('move');
  focused = e || null;
  if (!e) return;
  e.classList.add('focus');
  if ($('#overlay').hidden) place[tab] = e.id ? `#${e.id}` : e.dataset.title ? `[data-title="${CSS.escape(e.dataset.title)}"]` : e.dataset.row ? `[data-row="${e.dataset.row}"]` : null;
  if (e.classList.contains('capsule')) select(e.dataset.title);
  if (e.closest('#shelf, #grid, #rows')) e.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  if (e.dataset.top) $('#rows').scrollTop = 0; // show the first heading too
  if (tab === 'game') drawScene(); // the portal notices
}

function ensureFocus() {
  const list = focusables();
  if (focused && list.includes(focused)) return focused.classList.add('focus');
  focus((place[tab] && list.find((e) => e.matches(place[tab]))) || list.find((e) => e.dataset.first) || list[0], true);
}

// Move to the closest control in that direction.
function move(dx, dy) {
  ensureFocus();
  if (!focused) return;
  const centre = (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r]; };
  const [x, y, from] = centre(focused);
  let best = null;
  let bestScore = Infinity;
  // In a scrolled list the next row is out of sight, and the buttons above the list look closer. The list goes first.
  const list = dy ? focused.closest('#grid, #rows') : null;
  const all = focusables();
  const beyond = (e) => { const to = centre(e)[2]; return dy > 0 ? to.top >= from.bottom - 4 : to.bottom <= from.top + 4; };
  const inList = list ? all.filter((e) => list.contains(e) && beyond(e)) : [];
  for (const e of inList.length ? inList : all) {
    if (e === focused) continue;
    const [ex, ey, to] = centre(e);
    // Must lie fully beyond the current control's edge in the wanted direction.
    const ahead = dx > 0 ? to.left >= from.right - 4 : dx < 0 ? to.right <= from.left + 4 : dy > 0 ? to.top >= from.bottom - 4 : to.bottom <= from.top + 4;
    if (!ahead) continue;
    const score = dx ? Math.abs(ex - x) + Math.abs(ey - y) * 4 : Math.abs(ey - y) * 4 + Math.abs(ex - x);
    if (score < bestScore) { best = e; bestScore = score; }
  }
  if (tab === 'play' && $('#overlay').hidden) {
    if (dy < 0 && focused.closest('#shelf')) best = $('#play');
    if (dy > 0 && focused.closest('.actions')) best = $('#shelf .selected') || $('#shelf .capsule');
  }
  if (best) focus(best);
}

// ---- drawing ----

function hue(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
const blank = (name) => `linear-gradient(165deg, hsl(${hue(name)} 26% 38%), hsl(${hue(name)} 30% 13%))`;

const current = () => state.games.find((g) => g.title === selected) || state.games[0];

function select(title) {
  picked = true;
  if (selected === title) return;
  selected = title;
  drawPlay();
  if (tab === 'game') drawGame();
  drawScene();
  drawHints();
}

const hours = (m) => (m < 1 ? '' : m < 60 ? `${m} min played` : `${Math.round(m / 6) / 10} h played`);

function statusLine(g) {
  if (g.running) return 'Running on your PC now';
  const waiting = {
    checking: 'Looking for your PC', asleep: 'Your PC is off. Play wakes it.', starting: 'Your PC is on. Sunshine is still starting.', setup: 'Finish the setup in Settings',
    waking: 'Waking your PC', unreachable: state.online ? 'Cannot reach home right now' : 'This device is offline',
  }[state.pc];
  if (waiting) return waiting;
  return ['Ready to play', { full: '', partial: 'some controller support', mouse: 'use the trackpad as mouse' }[g.pad], hours(g.minutes)].filter(Boolean).join(', ');
}

function drawPlay() {
  const g = current();
  // The portal turns orange once a game lives on the PC side, and closes when the PC cannot be reached.
  document.body.classList.toggle('pcside', g.running);
  $('#title').textContent = g.title;
  $('#title').classList.toggle('long', g.title.length > 34);
  $('#status').textContent = statusLine(g);
  $('#play').textContent = verb(g);
  $('#stop').hidden = !g.running;
  document.querySelectorAll('#shelf .capsule').forEach((c) => c.classList.toggle('selected', c.dataset.title === g.title));
}

const verb = (g) => (state.paired === false ? 'Pair with PC' : g.running ? 'Resume' : state.pc === 'asleep' ? 'Wake + play' : 'Play');

function day(time) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 864e5);
  return days < 1 ? 'today' : days === 1 ? 'yesterday' : days < 7 ? `${days} days ago` : new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function openGame() {
  cameFrom = TABS.includes(tab) ? tab : cameFrom;
  delete place.game;
  go('game');
}

// A list of rows with a label and a value, rebuilt without losing the place.
function rows(box, children) {
  const at = focused && box.contains(focused) ? focused.dataset.row : null;
  const scroll = box.scrollTop;
  box.replaceChildren(...children);
  box.scrollTop = scroll;
  if (at && $('#overlay').hidden) focus(box.querySelector(`[data-row="${at}"]`), true);
}
function rowItem([id, label, value, run], i) {
  const b = el('button', { className: 'row-item', onclick: run }, el('span', { textContent: label }), el('strong', { textContent: value }));
  b.dataset.focus = '1';
  b.dataset.row = id;
  b.style.setProperty('--i', Math.min(i, 9));
  return b;
}

// The page of one game: its picture, what you can set for it, and a portal to press.
function drawGame() {
  const g = current();
  const key = g.logo || g.title;
  if ($('#logo').dataset.key !== key) {
    $('#logo').dataset.key = key;
    $('#logo').replaceChildren(g.logo ? el('img', { src: g.logo, alt: g.title }) : el('h1', { textContent: g.title, className: g.title.length > 24 ? 'long' : '' }));
  }
  $('#facts').textContent = [g.last ? `Played ${day(g.last)}` : 'Not played here yet', hours(g.minutes), g.genre, { full: 'controller', partial: 'some controller support', mouse: 'needs the mouse' }[g.pad]].filter(Boolean).join(', ');
  const ask = (type) => () => { local = { type }; render(); };
  const order = [null, ...Object.keys(MODES)];
  rows($('#options'), [
    ...(g.running ? [['stop', 'Close game', 'Running', ask('stop')]] : []),
    ...(g.launchers.length > 1 && !g.running ? [['launcher', 'Launcher', g.launcherChosen ? g.launchers.find((l) => l.id === g.id).name : 'Choose', () => { local = { type: 'launcher', only: true }; render(); }]] : []),
    ['picture', 'Picture', g.mode ? MODES[g.mode] : `Usual (${MODES[state.mode]})`, () => send('mode', { title: g.title, mode: order[(order.indexOf(g.mode) + 1) % order.length] })],
    ['favourite', 'Favourite', g.favourite ? 'Yes' : 'No', () => send('favourite', g.title)],
    ['hide', 'Remove from this list', '', ask('hide')],
  ].map(rowItem));
  $('#portal span').textContent = verb(g);
  $('#ready').textContent = g.running || state.pc !== 'on' ? statusLine(g) : state.words[g.mode || state.mode];
}

function capsule(g, i) {
  const b = el('button', { className: 'capsule art', ariaLabel: g.title });
  b.dataset.focus = '1';
  b.dataset.title = g.title;
  b.style.backgroundImage = g.art ? `url("${g.art}")` : blank(g.title);
  if (!g.art) b.append(el('span', { className: 'name', textContent: g.title }));
  if (g.running) b.append(el('i', { className: 'tag', textContent: 'Running' }));
  else if (!g.last && Date.now() - g.added < 7 * 864e5) b.append(el('i', { className: 'tag', textContent: 'New' }));
  if (g.favourite) b.append(el('span', { className: 'star', innerHTML: STAR }));
  b.style.setProperty('--i', Math.min(i, 14));
  b.onclick = () => { focus(b, true); sound('enter'); openGame(); };
  return b;
}

// Rebuild a list of covers only when it changed, and keep the focus on the same game.
function fill(box, games, extra = []) {
  const key = JSON.stringify([games.map((g) => [g.title, g.art, g.running, g.favourite]), extra.length]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  const had = box.contains(focused) ? focused.dataset.title : null;
  box.replaceChildren(...games.map(capsule), ...extra);
  if (had) focus([...box.querySelectorAll('.capsule')].find((c) => c.dataset.title === had) || box.querySelector('.capsule'), true);
}

function drawShelf() {
  const more = el('button', { className: 'more', textContent: `All ${state.games.length} games`, onclick: () => go('library') });
  more.dataset.focus = '1';
  fill($('#shelf'), state.games.slice(0, RECENT), state.games.length > RECENT ? [more] : []);
}

const found = () => [...state.games]
  .filter((FILTERS.find((f) => f[0] === filter) || FILTERS[0])[2])
  .filter((g) => g.title.toLowerCase().includes(query.toLowerCase()))
  .sort((a, b) => (sort === 'last' ? b.last - a.last : sort === 'most' ? b.minutes - a.minutes : sort === 'added' ? b.added - a.added : 0) || a.title.localeCompare(b.title));

const SORTS = { name: 'A to Z', last: 'Last played', most: 'Most played', added: 'Newest' };
let sort = localStorage.getItem('sort') || 'name';

function nextSort() {
  const all = Object.keys(SORTS);
  sort = all[(all.indexOf(sort) + 1) % all.length];
  localStorage.setItem('sort', sort);
  render();
}

// A game you have not had in front of you just now, ready to start.
function surprise() {
  const games = found().filter((g) => g.title !== selected);
  if (!games.length) return;
  const g = games[Math.floor(Math.random() * games.length)];
  select(g.title);
  sound('enter');
  openGame();
}

function drawLibrary() {
  // Left: which games, as tabs. Right: things to do, as buttons with a picture.
  const bar = () => [...document.querySelectorAll('#filters button')];
  const at = bar().indexOf(focused);
  const key = (name) => el('span', { className: 'key', textContent: keyName(name) });
  const tool = (icon, label, run) => {
    const b = button(label, run);
    const c = el('canvas', { width: 11, height: 11 });
    Scene.icon(c, icon);
    b.prepend(c);
    return b;
  };
  const search = tool('search', query || 'Search', openSearch);
  search.classList.toggle('on', !!query);
  $('#filters').replaceChildren(
    el('div', { className: 'kinds' }, key('lt'), ...FILTERS.map(([id, label, test]) => {
      const b = button(label, () => { filter = id; localStorage.setItem('filter', id); render(); });
      b.append(el('small', { textContent: state.games.filter(test).length }));
      b.classList.toggle('on', id === filter);
      return b;
    }), key('rt')),
    el('div', { className: 'tools' }, search, tool('sort', SORTS[sort] || SORTS.name, nextSort), tool('dice', 'Surprise me', surprise), tool('again', state.scan?.busy ? 'Looking' : 'Rescan', () => send('rescan'))));
  if (at >= 0) focus(bar()[at], true);
  $('#scan').textContent = state.scan?.text || '';
  const games = found();
  fill($('#grid'), games, games.length ? [] : [el('p', { className: 'none', textContent: query ? `No game matches "${query}".` : filter === 'fav' ? 'No favourites yet. Press Y on a game to add it.' : 'Nothing here.' })]);
}

function drawPc() {
  const { plan, link } = state;
  const delay = link ? Math.max(1, Math.round(link.delayMs)) : null;
  // Full bar at 100 Mbps, more than the best picture needs.
  const lit = link ? Math.max(1, Math.min(12, Math.round((link.mbps / 100) * 12))) : 0;
  const tile = (big, small, warn) => el('div', { className: warn ? 'warn' : '' }, el('strong', { textContent: big }), el('span', { textContent: small }));
  $('#sign').className = state.measuring ? 'testing' : '';
  $('#sign').replaceChildren(
    el('div', { className: 'big', textContent: state.measuring ? '...' : delay ?? '--' }),
    el('div', { className: 'unit', textContent: state.measuring ? 'Testing the connection' : 'ms delay to home' }),
    el('div', { className: 'ticks' }, ...Array.from({ length: 12 }, (_, i) => { const b = el('b', { className: i < lit ? 'on' : '' }); b.style.setProperty('--i', i); return b; })),
    el('p', { textContent: link ? `${Math.round(link.mbps)} Mbps measured. ${link.mbps < 25 && state.band !== 'cable' ? (state.band === '2.4' ? 'This is slow 2.4 GHz Wi-Fi. Choose the 5 GHz one for a sharper picture.' : 'Move closer to the router for a sharper picture.') : plan.note}` : state.helper ? plan.note : 'No speed test without a helper at home. Pick a higher picture in Settings if yours looks soft.' }),
    el('div', { className: 'tiles' },
      tile(`${plan.width}`, `x ${plan.height}`), tile(`${plan.fps}`, 'fps'), tile(`${plan.bitrate / 1000}`, 'Mbps used'),
      state.band === 'cable' ? tile('Cable', 'network') : tile(state.band || '--', 'GHz Wi-Fi', link?.mbps < 25), tile(link ? `${Math.round(link.jitterMs)}` : '--', 'ms jitter', link?.jitterMs > 15), tile(state.away ? 'Away' : 'Home', state.away ? 'Tailscale' : 'network')));

  const screen = (name) => state.screens.find((t) => t.launchers[0].app === name);
  const start = (t) => () => (t ? play(t.id) : send('retest'));
  const ask = (type) => () => { local = { type }; render(); };
  const on = state.pc === 'on';
  const items = [
    ['desktop', 'Desktop', screen('Desktop')?.running ? 'Open now' : 'Your Windows screen', start(screen('Desktop')), !screen('Desktop')],
    ['bigpicture', 'Big Picture', screen('Steam Big Picture')?.running ? 'Open now' : "Steam's big screen mode", start(screen('Steam Big Picture')), !screen('Steam Big Picture')],
    on ? ['power', 'Shut down PC', state.canPowerOff ? 'Play wakes it again' : 'Not set up on the PC', () => { if (state.canPowerOff) { local = { type: 'poweroff' }; render(); } }, !state.canPowerOff]
      : !state.canWake ? null : ['power', 'Turn on PC', state.pc === 'asleep' ? 'It is off now' : 'Looking for it', () => send('wake'), state.pc !== 'asleep'],
    ...(state.canCloseGames ? [['close', 'Close all games', 'If one stays open', ask('close-games')]] : []),
    ['rescan', 'Find games', state.scan?.text || 'Looks for new and deleted ones', () => send('rescan'), !!state.scan?.busy],
    ...(state.helper ? [['test', 'Test connection', state.measuring ? 'Testing now' : 'Takes a few seconds', () => send('retest')]] : []),
  ];
  const at = focused?.closest('#screens') ? focused.dataset.row : null;
  $('#screens').replaceChildren(...items.filter(Boolean).map(([id, label, note, run, off]) => {
    const picture = el('canvas', { width: 24, height: 18 });
    Scene.icon(picture, id === 'power' && !on ? 'wake' : id);
    const b = el('button', { className: off ? 'off' : '', onclick: run }, picture, el('strong', { textContent: label }), el('span', { textContent: note }));
    b.dataset.focus = '1';
    b.dataset.row = id;
    return b;
  }));
  if (at && $('#overlay').hidden) focus($(`#screens [data-row="${at}"]`), true);
}

function drawSettings() {
  const flip = (name) => () => send('option', name);
  const word = (v) => (v ? 'On' : 'Off');
  const u = state.updates || {};
  const ts = state.ts;
  const field = ([key, label, none]) => [key, label, state.settings[key] || none, () => { local = { type: 'keypad', key, label, value: state.settings[key] }; render(); }];
  const ask = (type, more) => () => { local = { type, ...more }; render(); };
  const pick = (key, label, names) => { // the keys of an object are text; numbers must go back as numbers
    const all = Object.keys(names);
    const now = String(state.own[key] || (all.includes('0') ? 0 : ''));
    const next = all[(all.findIndex((k) => k === now) + 1) % all.length];
    return [`own-${key}`, label, names[now], () => send('own', { [key]: all.includes('0') ? Number(next) : next })];
  };
  const groups = [
    ['Buttons', [
      ...ACTIONS.map(([action, label]) => [`button-${action}`, label, keyName(action), () => { local = { type: 'bind', action, label }; render(); }]),
      ['combo', 'Menu while playing', COMBOS[state.combo], () => send('combo')],
      ['swap', 'Swap A with B and X with Y in games', word(state.swap), flip('swap')],
      ['buttons-reset', 'Put all buttons back', '', () => send('buttons', null)],
    ]],
    ['Updates', [
      ['update', 'PC Portal', state.update ? `${state.update} ready, restart` : u.app || state.version, () => (state.update ? send('restart') : send('update', 'app'))],
      ['engine', 'Moonlight engine', u.engine || state.engine || 'Missing', () => send('update', 'engine')],
    ]],
    ...(state.hidden.length ? [['Removed games', state.hidden.map((title) => [`hidden-${title}`, title, 'Bring back', () => send('hide', title)])]] : []),
    ['Sound and picture', [
      ['picture', 'Picture for all games', MODES[state.mode], () => { const all = Object.keys(MODES); send('mode', { mode: all[(all.indexOf(state.mode) + 1) % all.length] }); }],
      ['stats', 'Show stats while playing', word(state.stats), flip('stats')],
      ['sounds', 'Menu sounds', word(state.sounds), flip('sounds')],
      ['calm', 'Fewer animations', word(state.calm), flip('calm')],
    ]],
    ['Advanced', !advanced ? [['advanced', 'Show advanced settings', '', () => { advanced = true; render(); }]] : [
      pick('finer', 'Finer picture than the screen', { '': 'When there is room', off: 'Off' }),
      pick('limit', 'Most data for the picture', { 0: 'No limit', 10: '10 Mbps', 20: '20 Mbps', 40: '40 Mbps', 60: '60 Mbps' }),
      pick('fps', 'Frames per second', { 0: 'Automatic', 30: '30', 60: '60' }),
      pick('codec', 'Video format', { '': 'Automatic', 'H.264': 'H.264', HEVC: 'HEVC', AV1: 'AV1' }),
      pick('pacing', 'Even out frames', { '': 'Off, least delay', on: 'On, smoother' }),
      pick('sound', 'Sound', { '': 'Only here', both: 'Here and on the PC' }),
      ['own-reset', 'Put advanced settings back', '', () => send('own', null)],
    ]],
    ['Away from home', ts.kind && !ts.broken ? [
      ['ts-sign', 'Tailscale account', ts.signedIn ? `Signed in${ts.ip ? `, ${ts.ip}` : ''}` : 'Sign in', ts.signedIn ? ask('ts-out') : () => send('tsSignIn')],
      ['ts-guide', 'What to change in Tailscale', 'Step by step', ask('ts-guide')],
      ['ts-auto', 'Turn Tailscale on when away', state.settings.tailscale === 'auto' ? 'By itself' : 'Never', () => send('save', { tailscale: state.settings.tailscale === 'auto' ? 'off' : 'auto' })],
      field(['pcAway', "Your PC's address in Tailscale", 'Same as at home']),
      ...(ts.kind === 'ours' ? [['ts-update', 'Update Tailscale', ts.version || '', ask('ts-pass', { what: 'install', value: '' })], ['ts-remove', 'Remove Tailscale', '', ask('ts-pass', { what: 'remove', value: '' })]]
        : [['ts-other', 'Tailscale', `${ts.version || ''}, was already on this Deck`, () => {}]]),
    ] : [['ts-setup', ts.broken ? 'Repair Tailscale' : 'Set up Tailscale', ts.broken ? 'Does not answer' : 'Not installed', ask('ts-intro')]]],
    ['Helper at home (optional)', HELPER.map(field)],
    ['Connection', [
      ['location', 'Where am I', LOCATION[state.settings.location], async () => {
        const order = Object.keys(LOCATION);
        await send('save', { location: order[(order.indexOf(state.settings.location) + 1) % order.length] });
      }],
      ['find', 'Find my PC', state.pcName, findPc],
      ['warm', 'Turn the PC on when PC Portal opens', word(state.warm), flip('warm')],
      ...FIELDS.map(field),
      ['pair', 'Pair with the PC again', '', () => send('pair')],
      ['forget', 'Set up another PC', '', ask('forget')],
      ['report', 'Save a report for a bug', state.report || 'Without addresses', () => send('report')],
      ['again', 'Restart PC Portal', '', () => send('restart')],
      ['exit', 'Close PC Portal', `${hours(state.played) || 'Nothing'} so far`.replace('Nothing so far', ''), () => { local = { type: 'exit' }; render(); }],
    ]],
  ];
  rows($('#rows'), groups.flatMap(([name, items], n) => [el('h3', { textContent: name }), ...items.map((item, i) => {
    const b = rowItem(item, i);
    if (!n && !i) b.dataset.top = '1';
    return b;
  })]));
}

function drawTop() {
  document.querySelectorAll('[data-tab-to]').forEach((b) => b.classList.toggle('on', b.dataset.tabTo === (tab === 'game' ? cameFrom : tab)));
  const pc = { checking: ['Looking for PC', 'asleep'], on: ['PC on', ''], asleep: ['PC off', 'asleep'], starting: ['PC starting', 'asleep'], waking: ['PC waking', 'asleep'], unreachable: ['PC unreachable', 'bad'], setup: ['Not set up', 'bad'] }[state.pc];
  $('#pc').className = `stat ${pc[1]}`;
  $('#pc').replaceChildren(el('i'), state.pc === 'on' && state.pcName && state.pcName.length < 14 ? `${state.pcName} on` : pc[0]);
  $('#where').replaceChildren(...(state.online === false ? ['Offline'] : state.away === null ? [] : [state.away ? 'Away' : 'Home']));
  $('#wifi').replaceChildren(...(state.wifi === null ? [] : [el('span', { className: 'bars', ariaLabel: 'Wi-Fi' },
    ...[1, 2, 3, 4].map((n) => { const b = el('b', { className: n <= state.wifi ? 'on' : '' }); b.style.height = `${n * 4}px`; return b; }))]));
  document.querySelectorAll('[data-button]').forEach((k) => { k.textContent = keyName(k.dataset.button); });
  document.body.classList.toggle('calm', !!state.calm);
  const bat = state.battery;
  if (bat) {
    const level = el('b');
    level.style.width = `${bat.percent}%`;
    $('#battery').replaceChildren(el('span', { className: 'cell' }, level), `${bat.percent}%${bat.charging ? ' charging' : ''}`);
  } else $('#battery').replaceChildren();
}

function drawWords() {
  $('#words').textContent = state.measuring ? 'Testing the connection' : `${state.words[current().mode || state.mode]}${state.link ? `, ${Math.max(1, Math.round(state.link.delayMs))} ms delay` : ''}`;
}

// ---- actions ----

let entering;
function go(to) {
  if (tab === to) return;
  tab = to;
  document.body.dataset.tab = to;
  for (const t of [...TABS, 'game']) $(`#page-${t}`).hidden = t !== to;
  const page = $(`#page-${to}`);
  page.classList.remove('enter');
  void page.offsetWidth; // restarts the animation
  page.classList.add('enter');
  clearTimeout(entering);
  entering = setTimeout(() => page.classList.remove('enter'), 700); // or every redraw would play it again
  focused = null;
  sound('move');
  Scene.warm(state.games.slice(0, RECENT).map((g) => g.hero || g.art));
  render();
}

function start(id, replace) {
  local = null;
  sound('open');
  send('play', { id, replace });
  render();
}

function play(id) {
  const g = current();
  if (state.missing) return go('settings');
  if (state.paired === false) return send('pair');
  if (id === undefined && !g.launcherChosen) { local = { type: 'launcher' }; return render(); }
  const target = id ?? g.id;
  if (state.runningId && target !== state.runningId) { local = { type: 'switch', id: target }; return render(); }
  start(target, false);
}

function openSearch() { local = { type: 'search' }; render(); }

const button = (label, run, first) => {
  const b = el('button', { textContent: label, onclick: run });
  b.dataset.focus = '1';
  if (first) b.dataset.first = '1';
  return b;
};
// The scene shows what is happening; these are the words under it.
const link = (title, text, ...more) => [el('div', { className: 'words' }, h2(title), p(text)), ...more];
const row = (...b) => el('div', { className: 'row' }, ...b);
const h2 = (t) => el('h2', { textContent: t });
const p = (t, className = '') => el('p', { textContent: t, className });

// What the overlay shows: [key, children]. The key changes when focus should reset.
function overlayContent() {
  const b = state.busy;
  const cancel = () => row(button('Cancel', () => send('cancel'), true));
  if (b?.kind === 'streaming' && b.connected) return ['streaming', [el('div', { className: 'words playing' }, h2(`Playing ${b.title || b.name}`), p(`Press ${COMBOS[state.combo]} together for the menu.`))], 'link'];
  if (b?.kind === 'streaming') return ['opening', link(`Opening ${b.title || b.name}`, b.step || 'Linking your PC to this Deck.'), 'link'];
  if (b?.kind === 'waking') return ['waking', link('Waking your PC', `${b.seconds} ${b.seconds === 1 ? 'second' : 'seconds'} so far.${b.name ? ` ${b.name} starts as soon as it answers.` : ''}`, cancel()), 'link'];
  if (b?.kind === 'stopping') return ['stopping', link('Closing the game on your PC', 'One moment.'), 'link'];
  if (b?.kind === 'poweroff') return ['poweroff', link('Shutting down your PC', 'Good night, PC.'), 'link'];
  if (b) return ['busy', link(`Opening ${b.title || b.name}`, state.measuring ? 'Checking how fast the connection is.' : 'Looking for your PC.', cancel()), 'link'];
  if (local?.type === 'poweroff') return ['poweroff-ask', [h2('Shut down your PC?'), p(state.runningId ? 'The game that is open there closes too. Save first.' : 'Programs with unsaved work can stop it.'),
    row(button('Leave it on', closeLocal, true), button('Shut down', () => { closeLocal(); send('powerOff'); }))]];
  if (local?.type === 'bind') return ['bind', [h2(local.label), p(`Now on ${keyName(local.action)}. Press the button you want instead.`), p('The two buttons trade places. Wait 6 seconds to leave it as it is.')]];
  if (local?.type === 'exit') return ['exit', [h2('Close PC Portal?'), p(state.runningId ? 'Your game keeps running on the PC.' : state.away ? 'Tailscale goes back to how it was.' : 'See you next time.'),
    row(button('Stay', closeLocal, true), button('Close', () => send('exit')), ...(state.canPowerOff ? [button('Close and shut down PC', async () => { closeLocal(); await send('powerOffAndExit'); })] : []))]];
  if (local?.type === 'close-games') return ['close-games', [h2('Close every game on your PC?'), p('Each game is asked to close first and ended after ten seconds. Progress you did not save is lost.'),
    row(button('Keep them', closeLocal, true), button('Close all', () => { closeLocal(); send('closeGames'); }))]];
  if (local?.type === 'ts-guide') return guide();
  if (local?.type === 'forget') return ['forget', [h2('Set up another PC?'), p('PC Portal forgets the address of this one and starts its setup again. Nothing changes on the PC.'), row(button('Keep it', closeLocal, true), button('Start setup', () => { local = null; step = 'pc'; send('forgetPc'); }))]];
  if (local?.type === 'keypad') return keypad();
  if (local?.type === 'ts-pass' && state.ts.noPassword) return ['ts-nopass', [h2('The Deck needs a root password'), p('Installing Tailscale needs it, and this Deck has none yet. Hold the power button, choose Switch to Desktop, then open System Settings, Users and set one.'),
    p('Come back here after that.'), row(button('OK', closeLocal, true))]];
  if (local?.type === 'ts-pass') return password();
  if (local?.type === 'ts-work') return ['ts-work', [h2('One moment'), p(state.tsStep || 'Starting'), p('Downloading can take a few minutes.')]];
  if (local?.type === 'ts-failed') return ['ts-failed', [h2('Tailscale was not changed'), p(local.text), row(button('OK', closeLocal, true))]];
  if (local?.type === 'ts-out') return ['ts-out', [h2('Sign out of Tailscale?'), p('You cannot reach your PC from outside until you sign in again.'), row(button('Stay', closeLocal, true), button('Sign out', () => { closeLocal(); send('tsSignOut'); }))]];
  if (local?.type === 'ts-intro') return ['ts-intro', [h2('Play away from home'), p('Tailscale is a free, private link between your own devices. PC Portal turns it on when you are out and off again after.'),
    p('You need a free Tailscale account, and Tailscale on your PC too. The Deck needs a password: if you never set one, do that in Desktop Mode first, System Settings, Users.'),
    row(button('Set it up', () => { local = { type: 'ts-pass', what: 'install', value: '' }; render(); }, true), button('Not now', closeLocal))]];
  if (local?.type === 'find') {
    const { busy, list = [] } = state.found || { busy: true };
    return [`find ${busy ? 1 : 0}`, [h2(busy ? 'Looking for your PC' : list.length ? 'Which one is your PC?' : 'No PC found'),
      p(busy ? 'This takes a few seconds.' : list.length ? 'These answer with Sunshine.' : 'It must be on, in this network, and have Sunshine running (app.lizardbyte.dev).'),
      ...(list.length ? [pcChoices(list)] : []),
      row(...(busy ? [] : [button('Look again', findPc)]), button('Type its address', () => { local = { type: 'keypad', key: 'pcHost', label: 'PC address', value: state.settings.pcHost }; render(); }), button('Later', closeLocal))]];
  }
  if (local?.type === 'search') return search();
  if (local?.type === 'launcher') {
    const g = current();
    return ['launcher', [h2(g.title), p('Which launcher? Your pick is remembered.'), el('div', { className: 'choices' }, ...g.launchers.map((l) => {
      const on = g.launcherChosen && l.id === g.id;
      const c = button(l.name, () => { const { only } = local; closeLocal(); if (only) send('launcher', { title: g.title, app: l.app }); else play(l.id); }, on);
      if (on) c.append(el('span', { textContent: 'Used last' }));
      return c;
    }))]];
  }
  if (local?.type === 'hide') return ['hide', [h2(`Remove ${current().title}?`), p('It leaves this list and stays installed on your PC. You can bring it back in Settings.'),
    row(button('Keep it', closeLocal, true), button('Remove', () => { const { title } = current(); local = null; go(cameFrom); send('hide', title); }))]];
  if (local?.type === 'switch') {
    const running = state.games.find((g) => g.running)?.title || 'Another game';
    return ['switch', [h2(`Close ${running}?`), p(`It is still running on your PC. Save in the game first, because anything unsaved is lost when ${current().title} takes over.`),
      row(button('Keep it', closeLocal, true), button('Close it and play', () => start(local.id, true)))]];
  }
  if (local?.type === 'stop') return ['stop', [h2(`Close ${current().title}?`), p('Anything you have not saved in the game is lost.'),
    row(button('Keep playing', closeLocal, true), button('Close game', () => { closeLocal(); send('stopGame'); }))]];
  if (state.error) return [`error ${state.error.title}`, [h2(state.error.title), p(state.error.text),
    row(...(state.error.canRetry ? [button('Try again', () => send('tryAgain'), true)] : []), button('Back', () => send('dismiss'), !state.error.canRetry))]];
  if (state.login) return ['login', [h2('Sign in to Tailscale'), p(`${state.login.asked ? '' : 'You are away from home. '}${state.login.qr ? 'Scan this with your phone, or open the link there:' : 'Open this link on your phone and sign in:'}`),
    ...(state.login.qr ? [qrCode(state.login.qr)] : []), p(state.login.url || 'No link yet. Try again.', 'url'), p('This page closes by itself. If not, choose Try again.'),
    row(button('Try again', () => send(state.login.asked ? 'tsSignIn' : 'reconnect'), true), button('Not now', () => send('cancel')))]];
  if (state.pairing) return ['pairing', [h2('Pair with your PC'), p(`On your PC or phone, open ${state.pinPage}, sign in to Sunshine and type:`),
    el('div', { className: 'pin' }, ...[...state.pairing.pin].map((d) => el('span', { textContent: d }))),
    p('This page closes by itself when the PC accepts it.')]];
  if (state.setup) return setupPage();
  if (state.news) return ['news', [h2('New in PC Portal'), el('ul', {}, ...state.news.map((t) => el('li', { textContent: t }))), row(button('Nice', () => send('newsRead'), true))]];
  if (state.paired === false && !state.dismissedPair) return ['unpaired', [h2('Pair with your PC'), p('This only happens once. Have the Sunshine page open on your PC or phone.'),
    row(button('Show PIN', () => send('pair'), true), button('Later', () => { dismissedPair = true; render(); }))]];
  return null;
}

let dismissedPair = false;

// ---- the walk through for a new Deck: one page for each step, and the other dialogs open on top of it ----

const STEPS = ['welcome', 'pc', 'pair', 'games', 'away', 'done'];
let step = 'welcome';

function setStep(next) {
  step = next;
  sound('open');
  if (next === 'pc' && !state.settings.pcHost) send('findPc');
  if (next === 'games') send('rescan');
  render();
}

// Steps that are done by something happening elsewhere.
function advance() {
  if (!state.setup || local || state.pairing || state.error) return;
  if (step === 'pc' && state.settings.pcHost && state.pc === 'on') setStep('pair');
  else if (step === 'pair' && state.paired === true) setStep('games');
}

function setupPage() {
  const next = (label, to, main = true) => button(label, () => setStep(to), main);
  const at = STEPS.indexOf(step);
  const dots = el('div', { className: 'steps' }, ...STEPS.map((s, i) => el('i', { className: i < at ? 'past' : i === at ? 'now' : '' })));
  const page = (title, ...rest) => [`setup ${step}`, [dots, h2(title), ...rest]];
  if (step === 'welcome') return page('Welcome to PC Portal', p('Play the games on your PC right here. Setting up takes about three minutes.'),
    el('ul', {}, el('li', { textContent: 'Your PC is on, in the same network as this Deck.' }), el('li', { textContent: 'Sunshine is installed on it, from app.lizardbyte.dev.' }), el('li', { textContent: 'You know the user name and password you gave Sunshine.' })),
    row(next("Let's go", 'pc')));
  if (step === 'pc') {
    const { busy, list = [] } = state.found || { busy: true };
    const type = button('Type its address', () => { local = { type: 'keypad', key: 'pcHost', label: 'PC address', value: state.settings.pcHost }; render(); });
    if (state.settings.pcHost && state.pc !== 'setup') return [`setup pc ${state.pc}`, [dots, h2(state.pc === 'checking' ? 'Connecting to your PC' : 'Your PC does not answer'),
      p(state.pc === 'checking' ? 'One moment.' : 'Is it on, and is Sunshine running? Windows may ask to let Sunshine through its firewall: allow it.'),
      ...(state.pc === 'checking' ? [] : [row(button('Try again', () => send('reconnect'), true), button('Look for PCs', () => { send('forgetPc').then(() => send('findPc')); }), type)])]];
    return [`setup pc ${busy ? 0 : 1}`, [dots, h2(busy ? 'Looking for your PC' : list.length ? 'Which one is your PC?' : 'No PC found yet'),
      p(busy ? 'This takes a few seconds.' : list.length ? 'These answer with Sunshine.' : 'It must be on, in this network, with Sunshine running. Windows may ask to let Sunshine through its firewall: allow it.'),
      ...(list.length ? [pcChoices(list)] : []), row(...(busy ? [] : [button('Look again', () => send('findPc'), !list.length)]), type)]];
  }
  if (step === 'pair') return page('Say hello to your PC', p('Your PC must know this Deck. Next you get four digits to type on a page that Sunshine opens on your PC or phone:'), p(state.pinPage || '', 'url'),
    row(button('Show the digits', () => send('pair'), true), button('Another PC', () => { step = 'pc'; send('forgetPc').then(() => send('findPc')); })));
  if (step === 'games') {
    const n = state.games.filter((g) => !state.screens.length || g.launchers[0].app !== 'Desktop').length;
    const covers = state.games.filter((g) => g.art).slice(0, 6).map((g) => { const c = el('i', { className: 'art' }); c.style.backgroundImage = `url("${g.art}")`; return c; });
    return [`setup games ${state.scan?.busy ? 0 : 1}`, [dots, h2(state.scan?.busy ? 'Looking for your games' : state.screens.length ? `${n} ${n === 1 ? 'game' : 'games'} found` : 'No games yet'),
      el('div', { className: 'covers' }, ...covers), p(state.scan?.busy ? state.scan.text : 'The list comes from Sunshine. Add more on its Applications page, then use Rescan in the Library.'),
      row(next('Next', 'away'), button('Scan again', () => send('rescan')))]];
  }
  if (step === 'away') {
    const ready = state.ts.kind && state.ts.signedIn && !state.ts.broken;
    return [`setup away ${ready ? 1 : 0}`, [dots, h2(ready ? 'Ready to play anywhere' : 'Play away from home?'),
      p(ready ? 'Tailscale is signed in. PC Portal turns it on when you are out, and off again after.' : 'Tailscale is a free, private link between your own devices. With it you reach your PC from any Wi-Fi.'),
      ...(ready ? [p('A few things must be changed in your Tailscale account before it works from outside. Settings has this guide too.')] : []),
      row(...(ready ? [button('Show me how', () => { local = { type: 'ts-guide' }; render(); }, true), next('Next', 'done', false)] : [state.ts.kind && !state.ts.broken ? button('Sign in', () => send('tsSignIn'), true) : button('Set it up', () => { local = { type: 'ts-pass', what: 'install', value: '' }; render(); }, true), next('Maybe later', 'done', false)]))]];
  }
  const engine = state.engine ? 'Everything is ready.' : `One part is still on its way: ${state.updates.engine || 'starting'}.`;
  return [`setup done ${state.engine ? 1 : 0}`, [dots, h2('All set'), p(engine), el('ul', {}, el('li', { textContent: `In a game, press ${COMBOS[state.combo]} together for the menu.` }), el('li', { textContent: 'The picture fits itself to your connection.' }),
    el('li', { textContent: 'Everything you chose here is in Settings too.' })), row(button('Start playing', () => { send('finishSetup'); go('play'); }, true))]];
}

const pcChoices = (list) => el('div', { className: 'choices' }, ...list.slice(0, 5).map((f) => { const c = button(f.name, () => { closeLocal(); send('save', { pcHost: f.host }); }); c.append(el('span', { textContent: f.host })); return c; }));

function findPc() { local = { type: 'find' }; send('findPc'); render(); }

// The one step that needs root. Typed with the Deck's keyboard; it stays in this window until it is sent.
function password() {
  return ['ts-pass', [h2('Your root password'), p(local.error || `The sudo password you set in Desktop Mode, not your Steam one. Needed once to ${local.what === 'remove' ? 'remove' : 'install'} Tailscale, and not kept.`, local.error ? 'error-text' : ''),
    el('div', { className: 'entry', textContent: '*'.repeat(local.value.length) }),
    row(button('Log in', sendPassword, true), button('Keyboard', () => send('keyboard', true)), button('Back', closeLocal))], 'typing'];
}

// What only the owner of the Tailscale account can do, one thing per page.
function guide() {
  const pc = state.settings.pcHost || 'your PC';
  const pages = [
    ['Who lets you in?', ['Best: a device at home that is always on and has Tailscale, like a NAS. Run this on it:'], `tailscale set --advertise-routes=${pc}/32`,
      "Or install Tailscale on your PC and enter its address in Settings. Then this Deck can't wake the PC while you are away."],
    ['Approve the route', ['Skip this if Tailscale is on the PC itself. On your phone or PC, open the page below. Choose the device at home, its three dots, Edit route settings, and tick your PC.'], 'login.tailscale.com/admin/machines'],
    ['Stay signed in', ['On the same page, find this Deck, press its three dots and choose Disable key expiry. Otherwise it is signed out after some months.'], state.ts.ip ? `This Deck is ${state.ts.ip}` : 'login.tailscale.com/admin/machines'],
    ['Your own access rules?', [`Only if you changed them before. Let ${state.ts.ip || 'this Deck'} reach ${state.settings.pcAway || pc} on TCP 47984, 47989, 48010 and UDP 47998 to 48000${state.settings.nasAway ? `, and ${state.settings.nasAway} on TCP 47900` : ''}.`], 'login.tailscale.com/admin/acls'],
    ['Try it', ["Connect the Deck to your phone's hotspot and open PC Portal. It should say Away, with your PC on."], ''],
  ];
  const at = local.page || 0;
  const [title, lines, code, more] = pages[at];
  const turn = (n) => () => { local.page = n; sound('open'); render(); };
  return [`ts-guide ${at}`, [el('div', { className: 'steps' }, ...pages.map((x, i) => el('i', { className: i < at ? 'past' : i === at ? 'now' : '' }))), h2(title), ...lines.map((t) => p(t)), ...(code ? [p(code, 'url')] : []), ...(more ? [p(more)] : []),
    row(at < pages.length - 1 ? button('Next', turn(at + 1), true) : button('Done', closeLocal, true), ...(at === pages.length - 1 ? [button('Try now', () => { closeLocal(); send('reconnect'); go('pc'); })] : []), ...(at ? [button('Previous', turn(at - 1))] : []), ...(at < pages.length - 1 ? [button('Later', closeLocal)] : []))]];
}

async function sendPassword() {
  const { what, value } = local;
  if (!value) return send('keyboard', true);
  send('keyboard', false);
  local = { type: 'ts-work' };
  render();
  const r = await send('tsSetup', { what, password: value });
  if (r.ok) local = null;
  else if (r.error === 'password') local = { type: 'ts-pass', what, value: '', error: 'That is not the right password. Try again.' };
  else local = { type: 'ts-failed', text: r.error };
  render();
}

// Tailscale draws its QR code with half blocks; the font has none, so they become pixels.
function qrCode(text) {
  const rows = text.split('\n');
  const c = el('canvas', { width: rows[0].length, height: rows.length * 2, className: 'qr' });
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  rows.forEach((r, y) => [...r].forEach((ch, x) => { if ('█▀'.includes(ch)) g.fillRect(x, y * 2, 1, 1); if ('█▄'.includes(ch)) g.fillRect(x, y * 2 + 1, 1, 1); }));
  c.dataset.code = text.length + text.replace(/\n/g, '').slice(90, 400); // tells a new code from the same one
  return c;
}

function keypad() {
  return [`keypad ${local.key}`, [h2(local.label), el('div', { className: 'entry', textContent: local.value }),
    ...(local.bad ? [p('That does not look right. Check it and try again.', 'error-text')] : []),
    row(button('Save', saveField, true), button('Keyboard', () => send('keyboard', true)), button('Clear', () => { local.value = ''; render(); }), button('Back', closeLocal))], 'typing'];
}

async function saveField() {
  const r = await send('save', { [local.key]: local.value });
  if (!r.ok) { local.bad = true; return render(); }
  state = await send('ready');
  closeLocal();
}

function search() {
  const n = found().length;
  const show = () => { closeLocal(); place.library = query && found().length ? `#grid [data-title="${CSS.escape(found()[0].title)}"]` : null; focused = null; ensureFocus(); };
  return ['search', [h2('Search your games'), el('div', { className: 'entry', textContent: query }), p(query ? `${n} ${n === 1 ? 'game' : 'games'}` : 'Type a part of the name.'),
    row(button('Show', show, true), button('Keyboard', () => send('keyboard', true)), button('Clear', () => { query = ''; render(); }))], 'typing'];
}

function closeLocal() { local = null; render(); }

function drawOverlay() {
  state.dismissedPair = dismissedPair;
  const content = overlayContent();
  const overlay = $('#overlay');
  if (!content) {
    if (!overlay.hidden) { if (/^(ts-pass|search|keypad)/.test($('#dialog').dataset.key)) send('keyboard', false); overlay.hidden = true; overlayKey = ''; $('#dialog').dataset.key = ''; focused = null; ensureFocus(); }
    return;
  }
  const [key, children, kind] = content;
  overlay.hidden = false;
  // Keep the same button focused across redraws of the same overlay.
  const index = key === overlayKey ? focusables().indexOf(focused) : -1;
  // Rebuild only when something changed, so the spinner and focus ring do not restart.
  const same = key === overlayKey && children.map((c) => c.outerHTML).join('') === lastMarkup;
  lastMarkup = children.map((c) => c.outerHTML).join('');
  overlayKey = key;
  if (same) return;
  if (/^(ts-pass|search|keypad)/.test(key) && $('#dialog').dataset.key !== key) send('keyboard', true);
  $('#dialog').dataset.key = key;
  $('#dialog').className = kind || '';
  $('#dialog').replaceChildren(...children);
  focused = null;
  const list = focusables();
  focus(list[index] || list.find((e) => e.dataset.first) || list[0], true);
}
let lastMarkup = '';

function drawHints() {
  const shown = (k) => k.split(' ').map((n) => keyName({ L2: 'lt', R2: 'rt' }[n] || n.toLowerCase())).join(' ');
  const hint = (k, t) => el('span', {}, el('span', { className: 'key', textContent: shown(k) }), t);
  const g = current();
  let hints;
  if (state.busy?.kind === 'streaming' && !state.busy.connected) hints = [hint('B', 'Cancel')];
  else if (state.external || state.pairing || local?.type === 'bind') hints = [];
  else if (!$('#overlay').hidden) hints = [hint('A', 'Select'), hint('B', 'Back'), ...(['keypad', 'search', 'ts-pass'].includes(local?.type) ? [hint('X', 'Delete')] : [])];
  else if (tab === 'pc') hints = [hint('A', 'Select'), hint('Y', 'Test again'), hint('B', 'Back')];
  else if (tab === 'settings') hints = [hint('A', 'Change'), hint('B', 'Back')];
  else if (tab === 'game') hints = [hint('A', 'Select'), ...(g.running ? [hint('X', 'Close game')] : []), hint('Y', g.favourite ? 'Remove favourite' : 'Favourite'), hint('B', 'Back')];
  else if (tab === 'library') hints = [hint('A', 'Open'), hint('X', 'Search'), hint('Y', g.favourite ? 'Remove favourite' : 'Favourite'), hint('L2 R2', 'Category'), hint('B', 'Back')];
  else hints = [hint('A', 'Select'), ...(g.running ? [hint('X', 'Close game')] : []), hint('Y', g.favourite ? 'Remove favourite' : 'Favourite'), hint('L2 R2', 'Skip'), hint('B', 'Exit')];
  $('#hints').replaceChildren(...hints);
}

function render() {
  if (!state) return;
  if (!picked || !state.games.some((g) => g.title === selected)) selected = state.games[0].title;
  // A session that starts or is found running becomes the selection, so the big button says Resume.
  const running = state.games.find((g) => g.running);
  if (state.runningId !== lastRunning && (!state.runningId || running)) {
    lastRunning = state.runningId;
    if (running) { selected = running.title; $('#shelf').scrollLeft = 0; }
  }
  advance();
  drawTop();
  if (tab === 'play') { drawShelf(); drawWords(); } else if (tab === 'game') drawGame(); else if (tab === 'library') drawLibrary(); else if (tab === 'pc') drawPc(); else drawSettings();
  drawPlay();
  drawOverlay();
  drawScene();
  ensureFocus();
  drawHints();
}

// The picture behind everything follows what the app is doing.
function drawScene() {
  const b = state.busy;
  const g = current();
  // A game that was on the screen goes back through the portal first. The menu over the stream has done that already
  // when it was used to leave; then only the last picture of it is needed.
  const on = b?.kind === 'streaming' && b.connected;
  if (playing && !on) {
    Scene.show({ kind: 'leave', image: playing, done: !!state.left });
    leaving = state.left || state.calm ? 0 : performance.now() + 820;
    if (leaving) setTimeout(render, 840);
  }
  playing = on ? g.hero || g.art || 'none' : null;
  const out = performance.now() < leaving;
  document.body.classList.toggle('busy', !!b || out);
  if (out) return;
  if (b) {
    const kind = { waking: 'wake', stopping: 'close', poweroff: 'off' }[b.kind] || (b.connected ? 'arrive' : 'connect');
    const game = [...state.games, ...state.screens].find((t) => t.launchers.some((l) => l.app === b.name)) || (b.kind === 'stopping' ? g : null);
    Scene.show({ kind, open: kind === 'connect' && Scene.kind() === 'leave' ? 1 : undefined, progress: b.progress ?? (state.measuring ? 0.2 : 0.1), image: game && (game.hero || game.art) });
    if (kind !== 'arrive') restAt = 0;
    else restAt ||= performance.now() + 2500; // then the GPU belongs to the game
  } else {
    restAt = 0;
    Scene.show({ kind: 'room', play: tab === 'game', hot: focused?.id === 'portal', image: g.hero || g.art, pcSide: g.running, blank: !['play', 'game'].includes(tab), open: ['asleep', 'unreachable', 'setup'].includes(state.pc) ? 0 : 1 });
  }
}
let restAt = 0;
let playing = null; // the picture of the game on the screen
let leaving = 0;

// ---- input ----

function back() {
  if (state.busy) { send(state.busy.kind === 'streaming' ? 'cancelStream' : 'cancel'); return; }
  sound('back');
  if (local) return closeLocal();
  if (state.error) return send('dismiss');
  if (state.login) return send('cancel');
  if (state.setup) { const at = STEPS.indexOf(step); if (at > 2) setStep(STEPS[at === 3 ? 3 : at - 1]); else if (at === 1 && !state.settings.pcHost) setStep('welcome'); return; }
  if (state.news) return send('newsRead');
  if (state.paired === false && !$('#overlay').hidden) { dismissedPair = true; return render(); }
  if (tab === 'library' && query) { query = ''; return render(); }
  if (tab === 'game') return go(cameFrom);
  if (tab !== 'play') return go('play');
  local = { type: 'exit' };
  render();
}

function act(action) {
  if (!state) return;
  const opening = state.busy?.kind === 'streaming' && !state.busy.connected;
  if (state.external && !(opening && action === 'b')) return; // the buttons belong to the game
  const open = !$('#overlay').hidden;
  if (action === 'up') move(0, -1);
  else if (action === 'down') move(0, 1);
  else if (action === 'left') move(-1, 0);
  else if (action === 'right') move(1, 0);
  else if (action === 'a') { ensureFocus(); const b = focused; b?.classList.add('hit'); setTimeout(() => b?.classList.remove('hit'), 90); b?.click(); }
  else if (action === 'b') back();
  else if (action === 'x') {
    if (['keypad', 'ts-pass'].includes(local?.type)) { local.value = local.value.slice(0, -1); render(); }
    else if (local?.type === 'search') { query = query.slice(0, -1); render(); }
    else if (open) return;
    else if (tab === 'library') openSearch();
    else if (['play', 'game'].includes(tab) && current().running) { local = { type: 'stop' }; render(); }
  } else if (open) return;
  else if (action === 'y') { if (tab === 'pc') send('retest'); else send('favourite', current().title); }
  else if (action === 'lb' || action === 'rb') go(TABS[Math.max(0, Math.min(TABS.length - 1, TABS.indexOf(tab === 'game' ? cameFrom : tab) + (action === 'rb' ? 1 : -1)))]);
  else if (action === 'lt' || action === 'rt') {
    const step = action === 'rt' ? 1 : -1;
    if (tab === 'library') {
      const ids = FILTERS.map((f) => f[0]);
      filter = ids[(ids.indexOf(filter) + step + ids.length) % ids.length];
      localStorage.setItem('filter', filter);
      $('#grid').scrollTop = 0;
      sound('move');
      render();
      const first = $('#grid .capsule');
      return focus(first || $('#filters .kinds .on'), true);
    }
    if (tab === 'settings') { // from heading to heading
      const heads = [...document.querySelectorAll('#rows h3')].map((h) => h.nextElementSibling);
      const list = [...$('#rows').children];
      const now = heads.findLastIndex((h) => list.indexOf(h) <= list.indexOf(focused));
      return focus(heads[Math.max(0, Math.min(heads.length - 1, now + step))]);
    }
    const all = tab === 'play' ? [...document.querySelectorAll('#shelf .capsule')] : [];
    const at = all.includes(focused) ? focused : all.find((c) => c.dataset.title === selected);
    if (all.length) focus(all[Math.max(0, Math.min(all.length - 1, all.indexOf(at) + step * 5))]);
  } else if (action === 'start') go(tab === 'settings' ? 'play' : 'settings');
}

const DPAD = { 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
const REPEATS = new Set(['up', 'down', 'left', 'right']);
const held = new Map(); // action -> time of next repeat
let armed = true; // false until every button is let go after Moonlight had them

function poll() {
  const down = new Set();
  const pad = { ...DPAD, ...Object.fromEntries(Object.entries(state?.buttons || {}).map(([action, index]) => [index, action])) };
  let raw = null;
  for (const device of navigator.getGamepads()) {
    if (!device) continue;
    device.buttons.forEach((b, i) => { if (!b.pressed) return; if (BUTTONS[i]) raw = i; if (pad[i]) down.add(pad[i]); });
    const [x = 0, y = 0] = device.axes;
    if (x < -0.6) down.add('left');
    if (x > 0.6) down.add('right');
    if (y < -0.6) down.add('up');
    if (y > 0.6) down.add('down');
  }
  const opening = state?.busy?.kind === 'streaming' && !state.busy.connected;
  if (state?.external && !opening) armed = false;
  else if (!down.size && raw === null) armed = true;
  const now = performance.now();
  if (local?.type === 'bind') {
    local.until ||= now + 6000;
    if (raw === null) local.ready = true; // the press that opened this is over
    else if (local.ready) { send('buttons', { action: local.action, index: raw }); armed = false; closeLocal(); }
    if (local && now > local.until) closeLocal();
    return;
  }
  const out = now < leaving;
  Scene.run(!document.hidden && !state?.calm && (out || (state?.busy ? !restAt || now < restAt : ['play', 'game'].includes(tab))));
  for (const action of held.keys()) if (!down.has(action)) held.delete(action);
  for (const action of down) {
    const next = held.get(action);
    if (next === undefined) {
      held.set(action, now + 400);
      if (armed) act(action);
    } else if (armed && REPEATS.has(action) && now >= next) {
      held.set(action, now + 130);
      act(action);
    }
  }
}

const KEYS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'a', ' ': 'a', Escape: 'b', Backspace: 'b', PageUp: 'lb', PageDown: 'rb', '[': 'lt', ']': 'rt', F1: 'start' };
addEventListener('keydown', (e) => {
  if (local?.type === 'ts-pass' && (e.key.length === 1 || ['Backspace', 'Enter'].includes(e.key))) {
    e.preventDefault();
    if (e.key === 'Enter') return sendPassword();
    local.value = e.key === 'Backspace' ? local.value.slice(0, -1) : local.value + e.key;
    local.error = '';
    return render();
  }
  // A real or on-screen keyboard can type into the keypad.
  if (local?.type === 'keypad' && (/^[A-Za-z0-9.:-]$/.test(e.key) || e.key === 'Backspace')) {
    local.value = e.key === 'Backspace' ? local.value.slice(0, -1) : (local.value + e.key).slice(0, 64);
    e.preventDefault();
    return render();
  }
  if (local?.type === 'search' && (/^[\p{L}\p{N} .:!'-]$/u.test(e.key) || e.key === 'Backspace')) {
    query = e.key === 'Backspace' ? query.slice(0, -1) : (query + e.key).slice(0, 30);
    e.preventDefault();
    return render();
  }
  const action = KEYS[e.key] || { x: 'x', y: 'y', s: 'start' }[e.key];
  if (action) { e.preventDefault(); act(action); }
});

$('#play').onclick = () => play();
$('#more').onclick = openGame;
$('#portal').onclick = () => play();
$('#portal').dataset.first = '1';
$('#stop').onclick = () => { local = { type: 'stop' }; render(); };
document.querySelectorAll('[data-tab-to]').forEach((b) => { b.onclick = () => go(b.dataset.tabTo); });
$('#play').dataset.first = '1';

Scene.attach($('#scene'));
const clock = () => { $('#clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }); };
clock();
setInterval(clock, 5000);
// While a game has the controller, all we wait for is its end.
const look = () => { poll(); setTimeout(look, state?.external && state.busy?.connected ? 250 : 16); };
look();

window.portal.onState((s) => { const back = (state?.external && !s.external) || (state?.busy?.connected && !s.busy?.connected); state = s; render(); if (back) poll(); });
send('ready').then((s) => { state = s; render(); Scene.warm(s.games.slice(0, RECENT).map((g) => g.hero || g.art)); });
