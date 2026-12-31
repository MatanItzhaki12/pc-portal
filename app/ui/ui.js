'use strict';
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const send = (name, arg) => window.portal.do(name, arg);

let state = null;
let selected = null; // game id
let local = null; // overlay owned by the UI: {type:'exit'|'settings'|'keypad'}
let overlayKey = '';
let focused = null;
let lastRunning = 0;

const FIELDS = [
  ['pcHost', 'PC address'], ['pcMac', 'PC MAC address'], ['nasHome', 'NAS address at home'],
  ['nasAway', 'NAS address away'], ['location', 'Where am I'],
];
const LOCATION = { auto: 'Automatic', home: 'Always home', away: 'Always away' };

// ---- focus ----

const root = () => ($('#overlay').hidden ? document.body : $('#dialog'));
const focusables = () => [...root().querySelectorAll('[data-focus]')].filter((e) => !e.hidden && e.offsetParent);

function focus(e) {
  document.querySelectorAll('.focus').forEach((f) => f.classList.remove('focus'));
  focused = e || null;
  if (!e) return;
  e.classList.add('focus');
  if (e.classList.contains('capsule')) {
    select(Number(e.dataset.id));
    e.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }
}

function ensureFocus() {
  const list = focusables();
  if (focused && list.includes(focused)) return focused.classList.add('focus');
  focus(list.find((e) => e.dataset.first) || list[0]);
}

// Move to the closest control in that direction.
function move(dx, dy) {
  ensureFocus();
  if (!focused) return;
  const centre = (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r]; };
  const [x, y, from] = centre(focused);
  let best = null;
  let bestScore = Infinity;
  for (const e of focusables()) {
    if (e === focused) continue;
    const [ex, ey, to] = centre(e);
    // Must lie fully beyond the current control's edge in the wanted direction.
    const ahead = dx > 0 ? to.left >= from.right - 4 : dx < 0 ? to.right <= from.left + 4 : dy > 0 ? to.top >= from.bottom - 4 : to.bottom <= from.top + 4;
    if (!ahead) continue;
    const score = dx ? Math.abs(ex - x) + Math.abs(ey - y) * 4 : Math.abs(ey - y) * 4 + Math.abs(ex - x);
    if (score < bestScore) { best = e; bestScore = score; }
  }
  // Going back up from the game row lands on Play.
  if (dy < 0 && focused.classList.contains('capsule')) best = $('#modes .on');
  if (dy > 0 && focused.closest('.actions')) best = $('#modes .on');
  if (dy > 0 && focused.closest('#modes')) best = $(`.capsule[data-id="${selected}"]`) || best;
  if (best) focus(best);
}

// ---- drawing ----

function hue(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return 190 + (h % 90); // stay in the blues and violets
}

function paintArt(e, game) {
  const key = `${game.name}|${game.art}`;
  if (e.dataset.art === key) return;
  e.dataset.art = key;
  e.classList.toggle('blank', !game.art);
  e.querySelector(':scope > span.name')?.remove();
  if (game.art) {
    e.style.backgroundImage = `url("${game.art}")`;
  } else {
    const h = hue(game.name);
    e.style.backgroundImage = `linear-gradient(160deg, hsl(${h} 55% 42%), hsl(${h + 30} 45% 14%))`;
    e.append(el('span', { className: 'name', textContent: game.name }));
  }
}

const current = () => state.games.find((g) => g.id === selected) || state.games[0];

function select(id) {
  if (selected === id) return;
  selected = id;
  drawHero();
}

function statusLine(game) {
  if (game.running) return 'Running on your PC now';
  const text = {
    checking: 'Looking for your PC', on: 'Ready to play', asleep: 'Your PC is asleep. Play will wake it.',
    setup: 'Finish the setup in Settings',
    waking: 'Waking your PC', unreachable: state.online ? 'Cannot reach home right now' : 'This device is offline',
  }[state.pc];
  return text || '';
}

function drawHero() {
  const game = current();
  paintArt($('#cover'), game);
  $('#title').textContent = game.name;
  $('#status').textContent = statusLine(game);
  $('#play').textContent = state.paired === false ? 'Pair with PC' : game.running ? 'Resume' : 'Play';
  $('#stop').hidden = !game.running;
  const bg = $('#backdrop');
  bg.style.backgroundImage = $('#cover').style.backgroundImage;
  document.querySelectorAll('.capsule').forEach((c) => c.classList.toggle('selected', Number(c.dataset.id) === game.id));
}

function drawShelf() {
  const shelf = $('#shelf');
  const key = JSON.stringify(state.games.map((g) => [g.id, g.name, g.art, g.running]));
  if (shelf.dataset.key === key) return;
  shelf.dataset.key = key;
  const wasOnShelf = focused?.classList.contains('capsule');
  shelf.replaceChildren(...state.games.map((g) => {
    const b = el('button', { className: 'capsule art', title: g.name });
    b.dataset.focus = '1';
    b.dataset.id = g.id;
    paintArt(b, g);
    if (g.running) b.append(el('i', { className: 'tag', textContent: 'Running' }));
    b.onclick = () => { focus(b); if (state.missing) openSettings(); else send('play', g.id); };
    return b;
  }));
  if (wasOnShelf) focus(shelf.querySelector(`[data-id="${selected}"]`) || shelf.firstChild);
}

function drawTop() {
  const pill = (e, text, tone) => {
    e.className = `pill ${tone}`;
    e.replaceChildren(...(text ? [el('i'), text] : []));
  };
  const pc = { checking: ['Checking PC', ''], on: ['PC on', 'good'], asleep: ['PC asleep', 'warn'], waking: ['PC waking', 'warn'], unreachable: ['PC unreachable', 'bad'], setup: ['Not set up', 'warn'] }[state.pc] || ['', ''];
  pill($('#pc'), ...pc);
  pill($('#where'), state.online === false ? 'Offline' : state.away === null ? '' : state.away ? 'Away' : 'Home', state.online === false ? 'bad' : '');

  $('#wifi').replaceChildren(...(state.wifi === null ? [] : [el('span', { className: 'bars', title: 'Wi-Fi' },
    ...[1, 2, 3, 4].map((n) => { const b = el('b', { className: n <= state.wifi ? 'on' : '' }); b.style.height = `${n * 4}px`; return b; }))]));
  const bat = state.battery;
  if (bat) {
    const fill = el('b');
    fill.style.width = `${bat.percent}%`;
    $('#battery').replaceChildren(el('span', { className: 'cell' }, fill), `${bat.percent}%${bat.charging ? ' charging' : ''}`);
  } else $('#battery').replaceChildren();
}

function drawModes() {
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
  if (state.measuring) {
    $('#words').textContent = 'Testing the connection';
    $('#note').textContent = 'This takes a few seconds.';
    return;
  }
  const { plan, link } = state;
  $('#words').textContent = plan.words;
  $('#note').textContent = link
    ? `${plan.note} Delay ${Math.max(1, Math.round(link.delayMs))} ms, jitter ${Math.round(link.jitterMs)} ms, speed ${Math.round(link.mbps)} Mbps.`
    : state.pc === 'checking' ? 'Not tested yet.' : plan.note;
}

const button = (label, run, first) => {
  const b = el('button', { textContent: label, onclick: run });
  b.dataset.focus = '1';
  if (first) b.dataset.first = '1';
  return b;
};
const row = (...b) => el('div', { className: 'row' }, ...b);
const h2 = (t) => el('h2', { textContent: t });
const p = (t, className = '') => el('p', { textContent: t, className });

// What the overlay shows: [key, children]. The key changes when focus should reset.
function overlayContent() {
  const b = state.busy;
  // No animation here: this window stays open behind the stream and should not use the GPU.
  if (b?.kind === 'streaming') return ['streaming', [h2(`Playing ${b.name}`), p('Moonlight is open. Come back here when you close it.')]];
  if (b?.kind === 'waking') {
    const bar = el('b');
    bar.style.width = `${Math.min(100, (b.seconds / b.total) * 100)}%`;
    return ['waking', [el('div', { className: 'spinner' }), h2('Waking your PC'), p(`${b.name} starts as soon as it answers.`),
      el('div', { className: 'progress' }, bar), p(`${b.seconds} of ${b.total} seconds`), row(button('Cancel', () => send('cancel'), true))]];
  }
  if (b) return ['busy', [el('div', { className: 'spinner' }), h2(b.kind === 'stopping' ? 'Stopping the game' : 'Getting ready'), row(button('Cancel', () => send('cancel'), true))]];
  if (local?.type === 'exit') return ['exit', [h2('Close PC Portal?'), p(state.away ? 'Tailscale goes back to how it was.' : 'Your game keeps running on the PC.'),
    row(button('Stay', closeLocal, true), button('Close', () => send('exit')))]];
  if (local?.type === 'keypad') return keypad();
  if (local?.type === 'settings') return settings();
  if (state.error) return [`error ${state.error.title}`, [h2(state.error.title), p(state.error.text),
    row(...(state.error.canRetry ? [button('Try again', () => send('tryAgain'), true)] : []), button('Back', () => send('dismiss'), !state.error.canRetry))]];
  if (state.login) return ['login', [h2('Sign in to Tailscale'), p('You are away from home. Open this link on your phone and sign in:'),
    p(state.login.url || 'No link yet. Try again.', 'url'), p('Then choose Try again.'),
    row(button('Try again', () => send('reconnect'), true), button('Not now', () => send('cancel')))]];
  if (state.pairing) return ['pairing', [h2('Pair with your PC'), p('In Sunshine on the PC, open the PIN page and type:'),
    el('div', { className: 'pin' }, ...[...state.pairing.pin].map((d) => el('span', { textContent: d }))),
    p('Moonlight shows the same PIN. Press OK there when it says pairing is done.')]];
  if (state.paired === false && !state.dismissedPair) return ['unpaired', [h2('Pair with your PC'), p('This only happens once. Have the Sunshine page open on your PC or phone.'),
    row(button('Show PIN', () => send('pair'), true), button('Settings', openSettings), button('Later', () => { dismissedPair = true; render(); }))]];
  return null;
}

let dismissedPair = false;
let askedSetup = false;

function settings() {
  const rows = FIELDS.map(([key, label], i) => {
    const value = state.settings[key];
    const b = el('button', { className: 'field' }, el('span', { textContent: label }), el('strong', { textContent: key === 'location' ? LOCATION[value] : value || 'Not set' }));
    b.dataset.focus = '1';
    if (i === (local.at || 0)) b.dataset.first = '1';
    b.onclick = async () => {
      local.at = i;
      if (key === 'location') {
        const order = Object.keys(LOCATION);
        await send('save', { location: order[(order.indexOf(value) + 1) % order.length] });
        state = await send('ready');
      } else local = { type: 'keypad', key, label, value, at: i };
      render();
    };
    return b;
  });
  const version = `Version ${state.version}${state.update ? `. Update ${state.update} is ready for the next start.` : ''}`;
  return ['settings', [h2('Settings'), ...(state.missing ? [p('Fill in the PC and NAS addresses to start.')] : []), ...rows,
    p(version, 'dim'), row(button('Done', closeLocal))]];
}

function keypad() {
  const type = (c) => { local.value = (c === null ? local.value.slice(0, -1) : local.value + c).slice(0, 64); local.bad = false; render(); };
  const keys = [...'123456', ...'7890AB', ...'CDEF.:'].map((c) => button(c, () => type(c)));
  keys[0].dataset.first = '1';
  return [`keypad ${local.key}`, [h2(local.label), el('div', { className: 'entry', textContent: local.value }),
    ...(local.bad ? [p('That does not look right. Check it and try again.', 'error-text')] : []),
    el('div', { className: 'keypad' }, ...keys),
    row(button('Delete', () => type(null)), button('Clear', () => { local.value = ''; render(); }), button('Save', saveField), button('Cancel', backToSettings))]];
}

async function saveField() {
  const r = await send('save', { [local.key]: local.value });
  if (!r.ok) { local.bad = true; return render(); }
  state = await send('ready');
  backToSettings();
}

function backToSettings() { local = { type: 'settings', at: local.at }; render(); }
function openSettings() { local = { type: 'settings' }; render(); }
function closeLocal() { local = null; render(); }

function drawOverlay() {
  state.dismissedPair = dismissedPair;
  const content = overlayContent();
  const overlay = $('#overlay');
  if (!content) {
    if (!overlay.hidden) { overlay.hidden = true; overlayKey = ''; focus(lastHomeFocus?.isConnected ? lastHomeFocus : $('#play')); }
    return;
  }
  const [key, children] = content;
  if (overlay.hidden && focused) lastHomeFocus = focused;
  overlay.hidden = false;
  // Keep the same button focused across redraws of the same overlay.
  const index = key === overlayKey ? focusables().indexOf(focused) : -1;
  // Rebuild only when something changed, so the spinner and focus ring do not restart.
  const same = key === overlayKey && children.map((c) => c.outerHTML).join('') === lastMarkup;
  lastMarkup = children.map((c) => c.outerHTML).join('');
  overlayKey = key;
  if (same) return;
  $('#dialog').replaceChildren(...children);
  focused = null;
  const list = focusables();
  focus(list[index] || list.find((e) => e.dataset.first) || list[0]);
}
let lastHomeFocus = null;
let lastMarkup = '';

function drawHints() {
  const hint = (k, t) => el('span', {}, el('span', { className: 'key', textContent: k }), t);
  let hints;
  if (state.busy?.kind === 'streaming' || state.pairing) hints = [];
  else if (!$('#overlay').hidden) hints = [hint('A', 'Select'), hint('B', local?.type === 'keypad' ? 'Cancel' : 'Back'), ...(local?.type === 'keypad' ? [hint('X', 'Delete')] : [])];
  else hints = [hint('A', 'Select'), ...(current().running ? [hint('X', 'Stop game')] : []), hint('Y', 'Test connection'), hint('L1 R1', 'Change mode'), hint('☰', 'Settings'), hint('B', 'Close')];
  $('#hints').replaceChildren(...hints);
}

function render() {
  if (!state) return;
  if (!state.games.some((g) => g.id === selected)) selected = state.games[0].id;
  if (state.missing && !askedSetup) { askedSetup = true; local = { type: 'settings' }; }
  // A session that starts or is found running becomes the selection, so the big button says Resume.
  if (state.runningId !== lastRunning && (!state.runningId || state.games.some((g) => g.id === state.runningId))) {
    lastRunning = state.runningId;
    if (state.runningId) { selected = state.runningId; $('#shelf').scrollLeft = 0; }
  }
  drawTop();
  drawShelf();
  drawHero();
  drawModes();
  drawOverlay();
  ensureFocus();
  drawHints();
}

// ---- input ----

function back() {
  if (state.busy) { if (state.busy.kind !== 'streaming') send('cancel'); return; }
  if (local?.type === 'keypad') return backToSettings();
  if (local) return closeLocal();
  if (state.error) return send('dismiss');
  if (state.login) return send('cancel');
  if (state.paired === false && !$('#overlay').hidden) { dismissedPair = true; return render(); }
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
  else if (action === 'x') { if (local?.type === 'keypad') { local.value = local.value.slice(0, -1); render(); } else if (!open && current().running) send('stopGame'); }
  else if (action === 'y') { if (!open) send('retest'); }
  else if (action === 'lb') { if (!open) cycleMode(-1); }
  else if (action === 'rb') { if (!open) cycleMode(1); }
  else if (action === 'start') { if (!open) openSettings(); else if (local?.type === 'settings') closeLocal(); }
}

const PAD = { 0: 'a', 1: 'b', 2: 'x', 3: 'y', 4: 'lb', 5: 'rb', 9: 'start', 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
const REPEATS = new Set(['up', 'down', 'left', 'right']);
const held = new Map(); // action -> time of next repeat
let armed = true; // false until every button is let go after Moonlight had them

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

const KEYS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'a', ' ': 'a', Escape: 'b', Backspace: 'b', PageUp: 'lb', PageDown: 'rb', F1: 'start' };
addEventListener('keydown', (e) => {
  // A real or on-screen keyboard can type into the keypad.
  if (local?.type === 'keypad' && (/^[A-Za-z0-9.:-]$/.test(e.key) || e.key === 'Backspace')) {
    local.value = e.key === 'Backspace' ? local.value.slice(0, -1) : (local.value + e.key).slice(0, 64);
    e.preventDefault();
    return render();
  }
  const action = KEYS[e.key] || { x: 'x', y: 'y', s: 'start' }[e.key];
  if (action) { e.preventDefault(); act(action); }
});

$('#play').onclick = () => (state.missing ? openSettings() : state.paired === false ? send('pair') : send('play', current().id));
$('#stop').onclick = () => send('stopGame');
document.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => send('mode', b.dataset.mode); });
$('#play').dataset.first = '1';

const clock = () => { $('#clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }); };
clock();
setInterval(clock, 5000);
setInterval(poll, 16);

window.portal.onState((s) => { state = s; render(); });
send('ready').then((s) => { state = s; render(); });
