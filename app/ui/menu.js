'use strict';
const $ = (s) => document.querySelector(s);
const buttons = [...document.querySelectorAll('#menu button')];
let view = null;
let at = 0;
let sure = false; // Close game was pressed once

const inPicture = (b) => !!b.closest('#picture');

function draw() {
  buttons.forEach((b, i) => b.classList.toggle('focus', i === at));
  $('[data-do=close]').classList.toggle('sure', sure);
  $('#sure').textContent = sure ? 'Unsaved is lost. Press again' : '';
  if (!view) return;
  $('#time').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  $('#power').textContent = view.battery ? `${view.battery.percent}%${view.battery.charging ? ' charging' : ''}` : '';
  $('#game').textContent = view.title;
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
  } else if (inPicture(b)) at = word === 'up' ? picture - 1 : picture + 3; // the three modes are one row
  else {
    move(word === 'down' ? 1 : -1);
    if (inPicture(buttons[at])) at = chosen;
  }
  draw();
}

window.portal.onState((m) => {
  if (m.view) view = m.view;
  if (m.show) {
    document.body.className = m.show;
    at = 0;
    sure = false;
  }
  if (m.press) return press(m.press);
  draw();
});
