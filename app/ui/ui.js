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
let filter = 'all';
let query = '';
let local = null; // overlay owned by the UI: {type: 'exit' | 'keypad' | 'search' | 'launcher' | 'switch' | 'stop'}
let overlayKey = '';
let focused = null;
let lastRunning = 0;
const place = {}; // tab -> what had the focus there

const TABS = ['play', 'library', 'pc'];
const RECENT = 12;
const FIELDS = [
  ['pcHost', 'PC address'], ['pcMac', 'PC MAC address'], ['nasHome', 'NAS address at home'], ['nasAway', 'NAS address away'],
];
const LOCATION = { auto: 'Automatic', home: 'Always home', away: 'Always away' };
const FILTERS = [
  ['all', 'All', () => true], ['fav', 'Favourites', (g) => g.favourite],
  ['pad', 'Plays with controller', (g) => g.pad === 'full'], ['mouse', 'Needs mouse', (g) => g.pad === 'mouse'],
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
    if (dy < 0 && focused.closest('#shelf')) best = $('#modes .on');
    if (dy < 0 && focused.closest('#modes')) best = $('#play');
    if (dy > 0 && focused.closest('.actions')) best = $('#modes .on');
    if (dy > 0 && focused.closest('#modes')) best = $('#shelf .selected') || $('#shelf .capsule');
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
  drawHints();
}

const hours = (m) => (m < 1 ? '' : m < 60 ? `${m} min played` : `${Math.round(m / 6) / 10} h played`);

function statusLine(g) {
  if (g.running) return 'Running on your PC now';
  const waiting = {
    checking: 'Looking for your PC', asleep: 'Your PC is asleep. Play wakes it.', starting: 'Your PC is on. Sunshine is still starting.', setup: 'Finish the setup under Connection',
    waking: 'Waking your PC', unreachable: state.online ? 'Cannot reach home right now' : 'This device is offline',
  }[state.pc];
  if (waiting) return waiting;
  return ['Ready to play', { full: '', partial: 'some controller support', mouse: 'use the trackpad as mouse' }[g.pad], hours(g.minutes)].filter(Boolean).join(', ');
}

function drawPlay() {
  const g = current();
  const picture = g.hero || g.art;
  const image = picture ? `url("${picture}")` : blank(g.title);
  const scenes = document.querySelectorAll('#portal .scene');
  const shown = [...scenes].find((e) => e.classList.contains('on'));
  if (!shown || shown.dataset.image !== image) {
    const next = [...scenes].find((e) => e !== shown);
    next.style.backgroundImage = image;
    next.dataset.image = image;
    shown?.classList.remove('on');
    next.classList.add('on');
    $('#backdrop').style.backgroundImage = image;
  }
  // The portal turns orange once a game lives on the PC side, and closes when the PC cannot be reached.
  document.body.classList.toggle('pcside', g.running);
  $('#portal').className = `portal${g.running ? ' pc' : ''}${['asleep', 'unreachable', 'setup'].includes(state.pc) ? ' shut' : ''}`;
  $('#logo').hidden = !g.logo;
  if (g.logo && $('#logo').src !== g.logo) $('#logo').src = g.logo;
  $('#title').hidden = !!g.logo;
  $('#title').textContent = g.title;
  $('#title').classList.toggle('long', g.title.length > 34);
  $('#status').textContent = statusLine(g);
  $('#play').textContent = state.paired === false ? 'Pair with PC' : g.running ? 'Resume' : state.pc === 'asleep' ? 'Wake and play' : 'Play';
  $('#stop').hidden = !g.running;
  $('#launcher').hidden = g.launchers.length < 2 || g.running;
  $('#launcher').textContent = g.launcherChosen ? g.launchers.find((l) => l.id === g.id).name : 'Choose launcher';
  document.querySelectorAll('#shelf .capsule').forEach((c) => c.classList.toggle('selected', c.dataset.title === g.title));
}

function capsule(g) {
  const b = el('button', { className: 'capsule art', ariaLabel: g.title });
  b.dataset.focus = '1';
  b.dataset.title = g.title;
  b.style.backgroundImage = g.art ? `url("${g.art}")` : blank(g.title);
  if (!g.art) b.append(el('span', { className: 'name', textContent: g.title }));
  if (g.running) b.append(el('i', { className: 'tag', textContent: 'Running' }));
  if (g.favourite) b.append(el('span', { className: 'star', innerHTML: STAR }));
  b.onclick = () => { focus(b, true); play(); };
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
  .filter(FILTERS.find((f) => f[0] === filter)[2])
  .filter((g) => g.title.toLowerCase().includes(query.toLowerCase()))
  .sort((a, b) => a.title.localeCompare(b.title));

function drawLibrary() {
  const at = $('#filters').contains(focused) ? [...$('#filters').children].indexOf(focused) : -1;
  $('#filters').replaceChildren(...FILTERS.map(([id, label, test]) => {
    const b = button(`${label} ${state.games.filter(test).length}`, () => { filter = id; render(); });
    b.classList.toggle('on', id === filter);
    return b;
  }), (() => { const b = button(query ? `Search: ${query}` : 'Search', openSearch); b.classList.toggle('on', !!query); return b; })());
  if (at >= 0) focus($('#filters').children[at], true);
  const games = found();
  fill($('#grid'), games, games.length ? [] : [el('p', { className: 'none', textContent: query ? `No game matches "${query}".` : filter === 'fav' ? 'No favourites yet. Press Y on a game to add it.' : 'Nothing here.' })]);
}

function drawPc() {
  const { plan, link } = state;
  const delay = link ? Math.max(1, Math.round(link.delayMs)) : null;
  // Full bar at 80 Mbps, enough for the best picture.
  const lit = link ? Math.max(1, Math.min(12, Math.round((link.mbps / 80) * 12))) : 0;
  const tile = (big, small, warn) => el('div', { className: warn ? 'warn' : '' }, el('strong', { textContent: big }), el('span', { textContent: small }));
  $('#sign').replaceChildren(
    el('div', { className: 'big', textContent: state.measuring ? '··' : delay ?? '--' }),
    el('div', { className: 'unit', textContent: state.measuring ? 'Testing the connection' : 'ms delay to home' }),
    el('div', { className: 'ticks' }, ...Array.from({ length: 12 }, (_, i) => el('b', { className: i < lit ? 'on' : '' }))),
    el('p', { textContent: link ? `${Math.round(link.mbps)} Mbps measured. ${link.mbps < 25 && state.band !== 'cable' ? 'Move closer to the router for a sharper picture.' : plan.note}` : plan.note }),
    el('div', { className: 'tiles' },
      tile(`${plan.width}`, `x ${plan.height}`), tile(`${plan.fps}`, 'fps'), tile(`${plan.bitrate / 1000}`, 'Mbps used'),
      state.band === 'cable' ? tile('Cable', 'network') : tile(state.band || '--', 'GHz Wi-Fi', link?.mbps < 25), tile(link ? `${Math.round(link.jitterMs)}` : '--', 'ms jitter', link?.jitterMs > 15), tile(state.away ? 'Away' : 'Home', state.away ? 'Tailscale' : 'network')));

  const items = [
    ['test', 'Test the connection again', '', () => send('retest')],
    ['stats', 'Show stats while playing', state.stats ? 'On' : 'Off', () => send('option', 'stats')],
    ['sounds', 'Menu sounds', state.sounds ? 'On' : 'Off', () => send('option', 'sounds')],
    ['location', 'Where am I', LOCATION[state.settings.location], async () => {
      const order = Object.keys(LOCATION);
      await send('save', { location: order[(order.indexOf(state.settings.location) + 1) % order.length] });
    }],
    ...FIELDS.map(([key, label]) => [key, label, state.settings[key] || 'Not set', () => { local = { type: 'keypad', key, label, value: state.settings[key] }; render(); }]),
    ['pair', 'Pair with the PC again', '', () => send('pair')],
    ['exit', 'Close PC Portal', '', () => { local = { type: 'exit' }; render(); }],
  ];
  const at = focused?.dataset.row;
  $('#rows').replaceChildren(...items.map(([id, label, value, run]) => {
    const b = el('button', { className: 'row-item', onclick: run }, el('span', { textContent: label }), el('strong', { textContent: value }));
    b.dataset.focus = '1';
    b.dataset.row = id;
    return b;
  }), el('p', { id: 'version', textContent: `Version ${state.version}${state.update ? `. Update ${state.update} is ready for the next start.` : ''}` }));
  if (at && $('#overlay').hidden) focus($(`[data-row="${at}"]`), true);
}

function drawTop() {
  document.querySelectorAll('[data-tab-to]').forEach((b) => b.classList.toggle('on', b.dataset.tabTo === tab));
  const pc = { checking: ['Looking for PC', 'asleep'], on: ['PC on', ''], asleep: ['PC asleep', 'asleep'], starting: ['PC starting', 'asleep'], waking: ['PC waking', 'asleep'], unreachable: ['PC unreachable', 'bad'], setup: ['Not set up', 'bad'] }[state.pc];
  $('#pc').className = `stat ${pc[1]}`;
  $('#pc').replaceChildren(el('i'), pc[0]);
  $('#where').replaceChildren(...(state.online === false ? ['Offline'] : state.away === null ? [] : [state.away ? 'Away' : 'Home']));
  $('#wifi').replaceChildren(...(state.wifi === null ? [] : [el('span', { className: 'bars', ariaLabel: 'Wi-Fi' },
    ...[1, 2, 3, 4].map((n) => { const b = el('b', { className: n <= state.wifi ? 'on' : '' }); b.style.height = `${n * 4}px`; return b; }))]));
  const bat = state.battery;
  if (bat) {
    const level = el('b');
    level.style.width = `${bat.percent}%`;
    $('#battery').replaceChildren(el('span', { className: 'cell' }, level), `${bat.percent}%${bat.charging ? ' charging' : ''}`);
  } else $('#battery').replaceChildren();
}

function drawModes() {
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
  $('#words').textContent = state.measuring ? 'Testing the connection' : `${state.plan.words}${state.link ? `, ${Math.max(1, Math.round(state.link.delayMs))} ms delay` : ''}`;
}

// ---- actions ----

function go(to) {
  if (tab === to) return;
  tab = to;
  document.body.dataset.tab = to;
  for (const t of TABS) $(`#page-${t}`).hidden = t !== to;
  focused = null;
  sound('move');
  render();
}

function start(id, replace) {
  local = null;
  sound('open');
  if (tab === 'play') {
    document.body.classList.add('dive');
    setTimeout(() => document.body.classList.remove('dive'), 450);
  }
  setTimeout(() => send('play', { id, replace }), tab === 'play' ? 380 : 0);
  render();
}

function play(id) {
  const g = current();
  if (state.missing) return go('pc');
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
// Two portals and what is happening between them.
const link = (title, text, open, ...more) => {
  const side = (cls, shut, image) => {
    const scene = el('div', { className: 'scene on' });
    scene.style.backgroundImage = image;
    return el('div', { className: `portal ${cls}${shut ? ' shut' : ''}` }, el('div', { className: 'glow' }), el('div', { className: 'view' }, scene), el('div', { className: 'rim' }));
  };
  const g = current();
  const image = g.hero || g.art ? `url("${g.hero || g.art}")` : blank(g.title);
  return [side('pc', !open, image), el('p', { className: 'label pc', textContent: 'Your PC' }),
    el('div', { className: `beam${open ? '' : ' off'}` }, el('i')),
    side('deck', false, open ? image : 'none'), el('p', { className: 'label deck', textContent: 'This Deck' }),
    el('div', { className: 'words' }, h2(title), p(text)), ...more];
};
const row = (...b) => el('div', { className: 'row' }, ...b);
const h2 = (t) => el('h2', { textContent: t });
const p = (t, className = '') => el('p', { textContent: t, className });

// What the overlay shows: [key, children]. The key changes when focus should reset.
function overlayContent() {
  const b = state.busy;
  // No animation here: this window stays open behind the stream and should not use the GPU.
  if (b?.kind === 'streaming') return ['streaming', [h2(`Playing ${b.name}`), p('Press ☰ and ⧉ together for the menu.')]];
  const cancel = () => row(button('Cancel', () => send('cancel'), true));
  if (b?.kind === 'waking') return ['waking', link('Waking your PC', `${b.seconds} ${b.seconds === 1 ? 'second' : 'seconds'} so far. ${b.name} starts as soon as it answers.`, false, cancel()), 'link'];
  if (b?.kind === 'stopping') return ['stopping', link('Closing the game on your PC', 'One moment.', true), 'link'];
  if (b) return ['busy', link(`Opening ${b.name}`, state.measuring ? 'Checking how fast the connection is.' : 'Linking your PC to this Deck.', true, cancel()), 'link'];
  if (local?.type === 'exit') return ['exit', [h2('Close PC Portal?'), p(state.runningId ? 'Your game keeps running on the PC.' : state.away ? 'Tailscale goes back to how it was.' : 'See you next time.'),
    row(button('Stay', closeLocal, true), button('Close', () => send('exit')))]];
  if (local?.type === 'keypad') return keypad();
  if (local?.type === 'search') return search();
  if (local?.type === 'launcher') {
    const g = current();
    return ['launcher', [h2(g.title), p('Which launcher? Your pick is remembered.'), el('div', { className: 'choices' }, ...g.launchers.map((l) => {
      const on = g.launcherChosen && l.id === g.id;
      const c = button(l.name, () => { closeLocal(); play(l.id); }, on);
      if (on) c.append(el('span', { textContent: 'Used last' }));
      return c;
    }))]];
  }
  if (local?.type === 'switch') {
    const running = state.games.find((g) => g.running)?.title || 'Another game';
    return ['switch', [h2(`Close ${running}?`), p(`It is still running on your PC. Save in the game first, because anything unsaved is lost when ${current().title} takes over.`),
      row(button('Keep it', closeLocal, true), button('Close it and play', () => start(local.id, true)))]];
  }
  if (local?.type === 'stop') return ['stop', [h2(`Close ${current().title}?`), p('Anything you have not saved in the game is lost.'),
    row(button('Keep playing', closeLocal, true), button('Close game', () => { closeLocal(); send('stopGame'); }))]];
  if (state.error) return [`error ${state.error.title}`, [h2(state.error.title), p(state.error.text),
    row(...(state.error.canRetry ? [button('Try again', () => send('tryAgain'), true)] : []), button('Back', () => send('dismiss'), !state.error.canRetry))]];
  if (state.login) return ['login', [h2('Sign in to Tailscale'), p('You are away from home. Open this link on your phone and sign in:'),
    p(state.login.url || 'No link yet. Try again.', 'url'), p('Then choose Try again.'),
    row(button('Try again', () => send('reconnect'), true), button('Not now', () => send('cancel')))]];
  if (state.pairing) return ['pairing', [h2('Pair with your PC'), p('In Sunshine on the PC, open the PIN page and type:'),
    el('div', { className: 'pin' }, ...[...state.pairing.pin].map((d) => el('span', { textContent: d }))),
    p('Moonlight shows the same PIN. Press OK there when it says pairing is done.')]];
  if (state.paired === false && !state.dismissedPair) return ['unpaired', [h2('Pair with your PC'), p('This only happens once. Have the Sunshine page open on your PC or phone.'),
    row(button('Show PIN', () => send('pair'), true), button('Later', () => { dismissedPair = true; render(); }))]];
  return null;
}

let dismissedPair = false;
let askedSetup = false;

function keypad() {
  const type = (c) => { local.value = (c === null ? local.value.slice(0, -1) : local.value + c).slice(0, 64); local.bad = false; render(); };
  const keys = [...'123456', ...'7890AB', ...'CDEF.:'].map((c) => button(c, () => type(c)));
  keys[0].dataset.first = '1';
  return [`keypad ${local.key}`, [h2(local.label), el('div', { className: 'entry', textContent: local.value }),
    ...(local.bad ? [p('That does not look right. Check it and try again.', 'error-text')] : []),
    el('div', { className: 'keypad' }, ...keys),
    row(button('Delete', () => type(null)), button('Clear', () => { local.value = ''; render(); }), button('Save', saveField), button('Cancel', closeLocal))]];
}

async function saveField() {
  const r = await send('save', { [local.key]: local.value });
  if (!r.ok) { local.bad = true; return render(); }
  state = await send('ready');
  closeLocal();
}

function search() {
  const type = (c) => { query = (c === null ? query.slice(0, -1) : query + c).slice(0, 30); render(); };
  const keys = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ...'0123456789'].map((c) => button(c, () => type(c.toLowerCase())));
  keys[0].dataset.first = '1';
  const n = found().length;
  return ['search', [h2('Search your games'), el('div', { className: 'entry', textContent: query }), p(query ? `${n} ${n === 1 ? 'game' : 'games'}` : 'Type a part of the name.'),
    el('div', { className: 'keypad letters' }, ...keys),
    row(button('Space', () => type(' ')), button('Delete', () => type(null)), button('Clear', () => { query = ''; render(); }), button('Show', () => { closeLocal(); place.library = query && found().length ? `#grid [data-title="${CSS.escape(found()[0].title)}"]` : null; focused = null; ensureFocus(); }))]];
}

function closeLocal() { local = null; render(); }

function drawOverlay() {
  state.dismissedPair = dismissedPair;
  const content = overlayContent();
  const overlay = $('#overlay');
  if (!content) {
    if (!overlay.hidden) { overlay.hidden = true; overlayKey = ''; focused = null; ensureFocus(); }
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
  $('#dialog').className = kind || '';
  $('#dialog').replaceChildren(...children);
  focused = null;
  const list = focusables();
  focus(list[index] || list.find((e) => e.dataset.first) || list[0], true);
}
let lastMarkup = '';

function drawHints() {
  const hint = (k, t) => el('span', {}, el('span', { className: 'key', textContent: k }), t);
  const g = current();
  let hints;
  if (state.busy?.kind === 'streaming' || state.pairing) hints = [];
  else if (!$('#overlay').hidden) hints = [hint('A', 'Select'), hint('B', 'Back'), ...(['keypad', 'search'].includes(local?.type) ? [hint('X', 'Delete')] : [])];
  else if (tab === 'pc') hints = [hint('A', 'Change'), hint('Y', 'Test again'), hint('B', 'Back')];
  else if (tab === 'library') hints = [hint('A', 'Play'), hint('X', 'Search'), hint('Y', g.favourite ? 'Remove favourite' : 'Favourite'), hint('L2 R2', 'Skip'), hint('B', 'Back')];
  else hints = [hint('A', 'Select'), ...(g.running ? [hint('X', 'Close game')] : g.launchers.length > 1 ? [hint('X', 'Launcher')] : []), hint('Y', g.favourite ? 'Remove favourite' : 'Favourite'), hint('L2 R2', 'Picture'), hint('B', 'Exit')];
  $('#hints').replaceChildren(...hints);
}

function render() {
  if (!state) return;
  if (!picked || !state.games.some((g) => g.title === selected)) selected = state.games[0].title;
  if (state.missing && !askedSetup) { askedSetup = true; return go('pc'); }
  // A session that starts or is found running becomes the selection, so the big button says Resume.
  const running = state.games.find((g) => g.running);
  if (state.runningId !== lastRunning && (!state.runningId || running)) {
    lastRunning = state.runningId;
    if (running) { selected = running.title; $('#shelf').scrollLeft = 0; }
  }
  drawTop();
  if (tab === 'play') { drawShelf(); drawModes(); } else if (tab === 'library') drawLibrary(); else drawPc();
  drawPlay();
  drawOverlay();
  ensureFocus();
  drawHints();
}

// ---- input ----

function back() {
  if (state.busy) { if (state.busy.kind !== 'streaming') send('cancel'); return; }
  sound('back');
  if (local) return closeLocal();
  if (state.error) return send('dismiss');
  if (state.login) return send('cancel');
  if (state.paired === false && !$('#overlay').hidden) { dismissedPair = true; return render(); }
  if (tab === 'library' && query) { query = ''; return render(); }
  if (tab !== 'play') return go('play');
  local = { type: 'exit' };
  render();
}

function cycleMode(step) {
  const modes = ['quality', 'balanced', 'performance'];
  send('mode', modes[Math.max(0, Math.min(2, modes.indexOf(state.mode) + step))]);
}

function act(action) {
  if (!state || state.external) return; // the buttons belong to Moonlight
  const open = !$('#overlay').hidden;
  if (action === 'up') move(0, -1);
  else if (action === 'down') move(0, 1);
  else if (action === 'left') move(-1, 0);
  else if (action === 'right') move(1, 0);
  else if (action === 'a') { ensureFocus(); focused?.click(); }
  else if (action === 'b') back();
  else if (action === 'x') {
    if (local?.type === 'keypad') { local.value = local.value.slice(0, -1); render(); }
    else if (local?.type === 'search') { query = query.slice(0, -1); render(); }
    else if (open) return;
    else if (tab === 'library') openSearch();
    else if (tab === 'play' && current().running) { local = { type: 'stop' }; render(); }
    else if (tab === 'play' && current().launchers.length > 1) { local = { type: 'launcher' }; render(); }
  } else if (open) return;
  else if (action === 'y') { if (tab === 'pc') send('retest'); else send('favourite', current().title); }
  else if (action === 'lb' || action === 'rb') go(TABS[Math.max(0, Math.min(2, TABS.indexOf(tab) + (action === 'rb' ? 1 : -1)))]);
  else if (action === 'lt' || action === 'rt') {
    const step = action === 'rt' ? 1 : -1;
    if (tab === 'play') cycleMode(step);
    else if (tab === 'library') { // two rows at a time
      const all = [...document.querySelectorAll('#grid .capsule')];
      if (all.length) focus(all[Math.max(0, Math.min(all.length - 1, all.indexOf(focused) + step * 14))]);
    }
  } else if (action === 'start') go(tab === 'pc' ? 'play' : 'pc');
}

const PAD = { 0: 'a', 1: 'b', 2: 'x', 3: 'y', 4: 'lb', 5: 'rb', 6: 'lt', 7: 'rt', 9: 'start', 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
const REPEATS = new Set(['up', 'down', 'left', 'right']);
const held = new Map(); // action -> time of next repeat
let armed = true; // false until every button is let go after Moonlight had them

let lastInput = 0;
function poll() {
  const down = new Set();
  for (const pad of navigator.getGamepads()) {
    if (!pad) continue;
    pad.buttons.forEach((b, i) => { if (b.pressed && PAD[i]) down.add(PAD[i]); });
    const [x = 0, y = 0] = pad.axes;
    if (x < -0.6) down.add('left');
    if (x > 0.6) down.add('right');
    if (y < -0.6) down.add('up');
    if (y > 0.6) down.add('down');
  }
  if (state?.external) armed = false;
  else if (!down.size) armed = true;
  const now = performance.now();
  if (down.size) lastInput = now;
  document.body.classList.toggle('idle', now - lastInput > 20000); // rest the glow to save battery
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
  lastInput = performance.now();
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
$('#launcher').onclick = () => { local = { type: 'launcher' }; render(); };
$('#stop').onclick = () => { local = { type: 'stop' }; render(); };
document.querySelectorAll('[data-tab-to]').forEach((b) => { b.onclick = () => go(b.dataset.tabTo); });
document.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => send('mode', b.dataset.mode); });
$('#play').dataset.first = '1';

const clock = () => { $('#clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }); };
clock();
setInterval(clock, 5000);
setInterval(poll, 16);

window.portal.onState((s) => { state = s; render(); });
send('ready').then((s) => { state = s; render(); });
