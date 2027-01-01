'use strict';
const $ = (s) => document.querySelector(s);
const buttons = [...document.querySelectorAll('#menu button')];
let view = null;
let at = 0;
let sure = false; // Close game was pressed once

const KEYS = { 'start+select': ['View', 'Menu'], 'l3+r3': ['L3', 'R3'], 'select+r1': ['View', 'R1'] };

// The edge of a very large portal. It sweeps in with the menu, then only its seven columns of light move, a few times a
// second: a menu that redraws the whole screen would cost the game frames.
const door = (() => {
  const c = $('#door').getContext('2d');
  const ramp = ['#07090f', '#0c3a78', '#1670cf', '#2ea8ff', '#e6f8ff', '#2ea8ff', '#0c3a78'];
  let tick = 0;
  let at = 0; // 0 outside, 1 open
  let to = 0;
  let timer;
  const edge = (y) => 316 - 120 * Math.sqrt(1 - ((y - 100) / 210) ** 2) + (1 - at) * 130;
  const light = (y) => {
    const x = edge(y) + Math.sin(y * 0.16 + tick * 0.5) * 1.2 + Math.sin(y * 0.31 - tick * 0.3) * 0.6;
    for (let i = 0; i < 7; i++) {
      c.fillStyle = (y * 5 + tick * 3) % 41 < 2 && i === 4 ? '#ffffff' : ramp[i];
      c.fillRect(Math.round(x - 7 + i), y, 1, 1);
    }
    return Math.round(x);
  };
  const draw = (whole) => {
    for (let y = 0; y < 200; y++) {
      const from = whole ? 0 : Math.floor(edge(y)) - 10;
      c.clearRect(from, y, whole ? 320 : 14, 1);
      const x = light(y);
      c.fillStyle = y % 36 < 1 ? '#0c111c' : '#141a29';
      c.fillRect(x, y, whole ? 320 - x : Math.max(0, from + 14 - x), 1);
    }
  };
  const step = () => {
    tick++;
    const moving = at !== to;
    if (moving) at = Math.abs(to - at) < 0.03 ? to : at + (to - at) * 0.38;
    draw(moving);
    clearTimeout(timer);
    if (at || to) timer = setTimeout(step, at === to ? 125 : 33);
  };
  return (open) => { to = open ? 1 : 0; if (open && !at) at = 0.001; clearTimeout(timer); step(); };
})();

Scene.attach($('#gate'));

[...$('#menu').children].forEach((e, i) => e.style.setProperty('--n', i));

const inPicture = (b) => !!b.closest('#picture');

function draw() {
  buttons.forEach((b, i) => b.classList.toggle('focus', i === at));
  $('[data-do=close]').classList.toggle('sure', sure);
  $('#sure').textContent = sure ? 'Unsaved is lost. Press again' : '';
  if (!view) return;
  $('#time').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  $('#power').textContent = view.battery ? `${view.battery.percent}%${view.battery.charging ? ' charging' : view.battery.minutes ? `, ${view.battery.minutes < 60 ? '' : `${Math.floor(view.battery.minutes / 60)} h `}${view.battery.minutes % 60} min left` : ''}` : '';
  $('#game').textContent = view.title;
  $('#combo').replaceChildren(...(KEYS[view.combo] || KEYS['start+select']).map((k) => Object.assign(document.createElement('span'), { className: 'key', textContent: k })));
  $('#stats').textContent = view.stats ? 'On' : 'Off';
  for (const b of buttons.filter(inPicture)) b.classList.toggle('on', b.dataset.value === view.mode);
  const b = buttons[at];
  $('#note').textContent = inPicture(b) && b.dataset.value !== view.mode ? 'Reconnects for a few seconds' : view.words;
  const tile = (big, small, warn) => {
    const d = document.createElement('div');
    d.className = warn ? 'warn' : '';
    d.append(Object.assign(document.createElement('strong'), { textContent: big }), Object.assign(document.createElement('span'), { textContent: small }));
    return d;
  };
  const l = view.live;
  $('#link').replaceChildren(
    tile(l ? Math.max(1, Math.round(l.delayMs)) : '--', 'ms delay', l?.delayMs > 60),
    tile(l ? Math.round(l.jitterMs) : '--', 'ms jitter', l?.jitterMs > 15),
    view.band === 'cable' ? tile('Cable', 'network') : tile(view.band || '--', 'GHz Wi-Fi'));
}

function move(step) {
  at = Math.max(0, Math.min(buttons.length - 1, at + step));
}

function press(word) {
  const b = buttons[at];
  if (word === 'b') return window.portal.do('resume');
  if (word === 'a') {
    if (b.dataset.do === 'close' && !sure) { sure = true; return draw(); }
    if (b.dataset.do === 'mode' && b.dataset.value === view?.mode) return window.portal.do('resume');
    return window.portal.do(b.dataset.do, b.dataset.value);
  }
  sure = false;
  const picture = buttons.findIndex(inPicture);
  const chosen = Math.max(picture, buttons.findIndex((x) => inPicture(x) && x.dataset.value === view?.mode));
  if (word === 'left' || word === 'right') {
    const to = at + (word === 'right' ? 1 : -1);
    if (inPicture(b) && inPicture(buttons[to])) at = to;
  } else if (inPicture(b)) at = word === 'up' ? picture - 1 : picture + 4; // the four modes are one row
  else {
    move(word === 'down' ? 1 : -1);
    if (inPicture(buttons[at])) at = chosen;
  }
  draw();
}

window.portal.onState((m) => {
  if (m.view) view = m.view;
  if ('text' in m) { $('#say').textContent = m.text || 'together opens the menu'; $('#combo').hidden = !!m.text; }
  if (m.show) {
    document.body.className = m.show;
    at = 0;
    sure = false;
    if (m.show === 'menu') door(true);
  }
  if (m.leave) { document.body.classList.add('out'); door(false); }
  if (m.gate) {
    document.body.className = 'gate';
    Scene.show({ kind: 'gate', way: m.gate });
    Scene.run(true);
  } else if (m.show || m.gate === null) Scene.run(false);
  if (m.press) return press(m.press);
  draw();
});
