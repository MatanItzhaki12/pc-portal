'use strict';
// Everything moving in the app is drawn here, on a 320 x 200 grid that the screen shows four times as large.
// Scene.show({ kind, progress, image }) picks the scene; kinds: room, connect, arrive, leave, gate, wake, close, off.
const Scene = (() => {
  let W = 320;
  let H = 200;
  const FPS = 30;
  const PACE = 0.5; // ticks per frame: everything below counts in fifteenths of a second
  const C = {
    '.': null, k: '#07090f', d: '#141a29', n: '#1d2538', m: '#2b3650', l: '#475777', g: '#8494b3', s: '#c3cee2', w: '#f4f7ff',
    o: '#ff8a1e', O: '#ffd08a', r: '#b3490c', b: '#2ea8ff', B: '#b4e6ff', u: '#1259a8', y: '#ffe66b', e: '#6bf0a0',
  };
  const ORANGE = ['#7a2f08', '#d8600f', '#ff8a1e', '#ffc06a', '#fff0cf'];
  const BLUE = ['#0c3a78', '#1670cf', '#2ea8ff', '#86d4ff', '#e6f8ff'];
  const GREY = ['#1d2538', '#2b3650', '#475777', '#475777', '#8494b3'];

  const ROBOT = [
    '.....oo.....', '.....kk.....', '..kkkkkkkk..', '.kssssssssk.', '.kskkkkkksk.', '.kskbkkbksk.', '.kskkkkkksk.', '.kssssssssk.',
    '..kkkkkkkk..', '.kggssssggk.', '.kgkssssckk.', '..kggggggk..',
  ].map((r) => r.replace('c', 'k'));
  const LEGS = [['..gg....gg..', '..ss....ss..'], ['...gg..gg...', '..ss....ss..'], ['....gggg....', '....ssss....'], ['...gg..gg...', '....ss..ss..']];
  const CUBE = ['kkkkkkkkkk', 'kOooooooOk', 'kokkkkkkok', 'kokOOOOkok', 'kokOwwOkok', 'kokOwwOkok', 'kokOOOOkok', 'kokkkkkkok', 'kOooooooOk', 'kkkkkkkkkk'];
  const PC = [
    'kkkkkkkkkkkkkkkkkkkkkk..kkkkkkkkkk', 'kllllllllllllllllllllk..kmmmmmmmmk', 'klkkkkkkkkkkkkkkkkkklk..kmkkkkkkmk', 'klk################klk..kmmmmmmmmk', 'klk################klk..kmkkkkkkmk',
    'klk################klk..kmmmmmmmmk', 'klk################klk..kmnnnnnnmk', 'klk################klk..kmnllllnmk', 'klk################klk..kmnlkklnmk', 'klk################klk..kmnllllnmk',
    'klk################klk..kmnnnnnnmk', 'klkkkkkkkkkkkkkkkkkklk..kmmmmmm*mk', 'kllllllllllllllllllllk..kmmmmmmmmk', 'kkkkkkkkkkkkkkkkkkkkkk..kmmmmmmmmk', '........klllk...........kmmmmmmmmk', '.....kkkkkkkkkkk........kkkkkkkkkk',
  ];
  const DECK = [
    '.kkkkkkkkkkkkkkkkkkkkkkkkkkkkkk.', 'kmmmmmkkkkkkkkkkkkkkkkkkkkmmmmmk', 'kmlmmmk##################kmmmlmk', 'klllmmk##################kmmlllk', 'kmlmmmk##################kmmmlmk', 'kmmkkmk##################kmkkmmk',
    'kmmkkmk##################kmkkmmk', 'kmmmmmk##################kmmmmmk', 'kmlllmk##################kmlllmk', 'kmlllmkkkkkkkkkkkkkkkkkkkkmlllmk', 'kmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmk', '.kkkkk....................kkkkk.',
  ];
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

  let canvas;
  let ctx;
  let timer;
  let scene = { kind: 'room', progress: 0 };
  let tick = 0;
  let since = 0; // ticks since this kind of scene began
  let shown = 0; // progress as drawn: follows the real one, never jumps
  let picture = null;
  let wall;
  let old = null; // the scene before, still seen around the growing portal
  let glide = null; // the portal this connection started from
  let changed = -99; // tick of the last new picture
  let hopped = -99;

  const px = (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), w, h); };

  function sprite(rows, x, y, { flip = false, screen = null, lamp = null } = {}) {
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i++) {
        const ch = row[flip ? row.length - 1 - i : i];
        const c = ch === '#' ? screen?.(i, j) : ch === '*' ? lamp : C[ch];
        if (c) px(x + i, y + j, 1, 1, c);
      }
    });
  }

  // The room never changes, so it is drawn once. Panels, rivets, and a floor that catches the light.
  function room(ground = 136) {
    const c = new OffscreenCanvas(W, H);
    const keep = ctx;
    ctx = c.getContext('2d');
    px(0, 0, W, H, C.d);
    for (let y = ground % 36 - 36; y < ground; y += 36) {
      for (let x = Math.round(y / 36) % 2 ? -24 : 0; x < W; x += 48) {
        const shade = Math.abs(x * 7 + y * 13) % 5;
        px(x, y, 47, 35, shade === 0 ? '#182033' : shade === 1 ? '#121826' : '#151c2d');
        px(x, y, 47, 1, '#212b43');
        px(x, y + 34, 47, 1, '#0c111c');
        for (const [i, j] of [[2, 3], [44, 3], [2, 31], [44, 31]]) px(x + i, y + j, 1, 1, '#2b3650');
      }
    }
    px(0, ground, W, H - ground, '#0d121d');
    px(0, ground, W, 1, '#2b3650');
    px(0, ground + 1, W, 2, '#07090f');
    for (let y = ground + 6, step = 4; y < H; y += step, step += 3) px(0, y, W, 1, '#131a29');
    for (let i = -20; i <= 20; i++) {
      for (let y = ground + 3; y < H; y++) px(W / 2 + i * (13 + (y - ground - 3) * 0.34), y, 1, 1, '#131a29');
    }
    ctx = keep;
    return c;
  }

  // Shapes are worked out once: sines and roots for thousands of pixels, 30 times a second, would cost battery.
  const shapes = new Map();
  function once(key, make) {
    let v = shapes.get(key);
    if (!v) {
      if (shapes.size > 300) shapes.clear();
      shapes.set(key, v = make());
    }
    return v;
  }

  // Light with steps instead of a gradient.
  function glow(cx, cy, rx, ry, colour, strength) {
    const left = Math.floor(cx - rx);
    const top = Math.floor(cy - ry);
    ctx.drawImage(once(`glow ${cx} ${cy} ${rx} ${ry} ${colour} ${strength}`, () => {
      const c = new OffscreenCanvas(Math.ceil(rx * 2) + 2, Math.ceil(ry * 2) + 2);
      const g = c.getContext('2d');
      g.fillStyle = colour;
      for (let y = Math.max(0, top); y < Math.min(H, cy + ry); y++) {
        for (let x = Math.max(0, left); x < Math.min(W, cx + rx); x++) {
          const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
          if (d < 1 && (1 - d) * strength * 16 > BAYER[(y % 4) * 4 + (x % 4)] + 1) g.fillRect(x - left, y - top, 1, 1);
        }
      }
      return c;
    }), left, top);
  }

  const ellipse = (rx, h) => once(`portal ${rx} ${h}`, () => {
    const edge = 3.2 / rx;
    const ring = [];
    const inner = [];
    for (let y = -Math.ceil(h + 3); y <= h + 3; y++) {
      for (let x = -rx - 3; x <= rx + 3; x++) {
        const d = Math.hypot(x / rx, y / h);
        if (d < 1 - edge) inner.push([x, y, d > 1 - edge * 2.2]);
        else if (d < 1 + edge * 0.7) ring.push([x, y, d, Math.atan2(y / h, x / rx)]);
      }
    }
    return { edge, ring, inner };
  });

  function halo(cx, cy, rx, ry, ramp, open = 1) {
    if (open <= 0.2) return;
    ctx.globalAlpha = 0.35;
    glow(cx, cy, rx * 1.9, Math.max(1, Math.round(ry * open)) * 1.45, ramp[1], 0.5);
    ctx.globalAlpha = 1;
  }

  // A portal: open goes from 0 (a flat line) to 1. inside: false leaves what is there, a function picks each pixel.
  function portal(cx, cy, rx, ry, ramp, open = 1, inside = null) {
    const h = Math.max(1, Math.round(ry * open));
    if (inside !== false && ramp !== GREY) halo(cx, cy, rx, ry, ramp, open); // else it would lie on the picture: call halo before that
    const { edge, ring, inner } = ellipse(rx, h);
    if (inside) {
      for (const [x, y, rim] of inner) {
        const c = inside(x, y, rx, h);
        if (c !== null) px(cx + x, cy + y, 1, 1, c || (rim ? ramp[0] : C.k));
      }
    } else if (inside === null) {
      ctx.drawImage(once(`inner ${rx} ${h} ${ramp[0]}`, () => {
        const c = new OffscreenCanvas(rx * 2 + 8, h * 2 + 8);
        const g = c.getContext('2d');
        for (const [x, y, rim] of inner) { g.fillStyle = rim ? ramp[0] : C.k; g.fillRect(x + rx + 4, y + h + 4, 1, 1); }
        return c;
      }), cx - rx - 4, cy - h - 4);
    }
    for (const [x, y, d, a] of ring) {
      const wave = Math.sin(a * 5 - tick * 0.35) * 0.5 + Math.sin(a * 9 + tick * 0.22) * 0.5;
      if (d < 1 + edge * (0.45 + wave * 0.2)) px(cx + x, cy + y, 1, 1, ramp[Math.max(0, Math.min(4, Math.round(2 + wave * 1.6 + (d < 1 ? 0.6 : -0.8))))]);
    }
    if (open < 0.5 || ramp === GREY) return;
    for (let i = 0; i < 9; i++) { // sparks
      const life = (tick * 0.045 + i * 0.37) % 1;
      const a = i * 2.4 + Math.floor(tick * 0.045 + i * 0.37) * 1.7;
      px(cx + Math.cos(a) * (rx + 2 + life * 11), cy + Math.sin(a) * (h + 2 + life * 9) - life * 4, life < 0.5 ? 2 : 1, life < 0.5 ? 2 : 1, ramp[4 - Math.floor(life * 4)]);
    }
  }

  // One picture in three cuts: art behind a portal, full for a whole screen, view for the window of the room. Kept, so
  // going back and forth shows them at once.
  const pictures = new Map();
  const VIEW = [20, 104]; // the window: top and height
  // Few colours and a dither between them. A filter does it, because the pixels of a file may not be read here.
  let few;
  function paint(img, w, h, light = 1) {
    if (!few) {
      document.body.insertAdjacentHTML('beforeend', `<svg width="0" height="0" style="position:absolute"><filter id="few" color-interpolation-filters="sRGB"><feComponentTransfer>${
        ['R', 'G', 'B'].map((c) => `<feFunc${c} type="discrete" tableValues="0.02 0.13 0.25 0.37 0.5 0.63 0.76 0.88 1"/>`).join('')}</feComponentTransfer></filter></svg>`);
      few = true;
    }
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = c.getContext('2d');
    x.filter = `saturate(1.25) contrast(1.08) brightness(${light})`;
    x.drawImage(shrink(img, w, h), 0, 0);
    x.filter = 'none';
    for (let i = 0; i < 16; i++) {
      const v = BAYER[i] - 7.5;
      x.fillStyle = v < 0 ? `rgba(0, 0, 0, ${-v / 110})` : `rgba(255, 255, 255, ${v / 110})`;
      for (let y = i >> 2; y < h; y += 4) for (let j = i % 4; j < w; j += 4) x.fillRect(j, y, 1, 1);
    }
    const d = document.createElement('canvas');
    d.width = w;
    d.height = h;
    const z = d.getContext('2d');
    z.filter = 'url(#few)';
    z.drawImage(c, 0, 0);
    return d;
  }
  function shrink(img, w, h) {
    const c = new OffscreenCanvas(w, h);
    const x = c.getContext('2d');
    const k = Math.max(w / img.width, h / img.height);
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, (w - img.width * k) / 2, (h - img.height * k) / 2, img.width * k, img.height * k);
    return c;
  }
  function get(url) {
    if (!pictures.has(url)) {
      const mine = { url, art: null, full: null, view: null };
      pictures.set(url, mine);
      if (pictures.size > 60) pictures.delete(pictures.keys().next().value);
      const img = new Image();
      mine.ready = new Promise((done) => {
        img.onerror = () => { pictures.delete(url); done(); };
        img.onload = () => {
          mine.art = paint(img, 96, 120);
          mine.full = shrink(img, 320, 200);
          mine.view = paint(img, W, VIEW[1], 0.6); // darker, so the portal is the brightest thing
          if (mine === picture) { changed = tick; draw(); }
          done();
        };
      });
      img.src = url;
    }
    return pictures.get(url);
  }
  function load(url) {
    if ((picture?.url || null) === (url || null)) return;
    picture = url ? get(url) : null;
    changed = tick;
    hopped = tick;
  }

  // Everything drawn by paint stays inside the portal. Rows instead of a smooth ellipse, so the edge has pixels.
  function within(cx, cy, rx, ry, paint) {
    ctx.save();
    ctx.beginPath();
    for (let y = -ry; y <= ry; y++) {
      const w = Math.floor(rx * Math.sqrt(Math.max(0, 1 - (y / ry) ** 2)));
      ctx.rect(cx - w, cy + y, w * 2 + 1, 1);
    }
    ctx.clip();
    paint();
    ctx.restore();
  }
  const throughPortal = (cx, cy, rx, ry) => within(cx, cy, rx, ry, () => ctx.drawImage(picture.art, cx - 48 + Math.round(Math.sin(tick * 0.03) * 6), cy - 60 + Math.round(Math.cos(tick * 0.021) * 4)));

  // The actors are drawn twice as large as the room, so they read on a small screen. x, y: top left on the grid.
  function big(x, y, paint) {
    ctx.save();
    ctx.translate(Math.round(x), Math.round(y));
    ctx.scale(2, 2);
    paint();
    ctx.restore();
  }

  // y is the floor the robot stands on. 24 wide, 28 high.
  const robot = (x, y, { walking = true, carry = true, jump = 0, flip = false, blink = false, look = 0, lamp = true } = {}) => {
    const step = walking ? Math.floor(tick / 2) % 4 : 0;
    const bob = walking ? step % 2 : !jump && tick % 24 < 12 ? 1 : 0; // it breathes
    if (!jump) px(x + 3, y - 1, 18, 2, '#05070c');
    const top = y - 28 - jump;
    const r = (i, j, w, h, c) => px(x + (flip ? 24 - i - w : i), top + j, w, h, C[c] || c);
    if (carry) big(x, top, () => sprite(CUBE, 1, -10 - bob));
    const lift = [[0, 0], [1, 0], [0, 0], [0, 1]][step];
    for (const [i, up] of [[7, lift[0]], [13, lift[1]]]) { // legs and boots
      r(i + 1, 23, 3, 3, 'l');
      r(i, 25 - up, 5, 3, 'k');
      r(i, 25 - up, 4, 2, 's');
      r(i, 26 - up, 4, 1, 'g');
    }
    const b = bob;
    r(6, 15 + b, 12, 9, 'k'); // body
    r(7, 16 + b, 10, 7, 'g');
    r(7, 16 + b, 3, 7, 's');
    r(15, 16 + b, 2, 7, 'l');
    r(11, 19 + b, 3, 3, 'k');
    r(11, 19 + b, 2, 2, lamp ? 'b' : 'm');
    for (const i of [3, 18]) { // arms
      const a = carry ? -8 : b;
      r(i, 16 + a, 3, 8, 'k');
      r(i, 17 + a, 2, 4, 'g');
      r(i, 21 + a, 3, 2, 'w');
    }
    r(3, 3 + b, 18, 12, 'k'); // head
    r(4, 2 + b, 16, 14, 'k');
    r(4, 4 + b, 16, 10, 's');
    r(5, 3 + b, 14, 1, 'w');
    r(4, 4 + b, 1, 8, 'w');
    r(18, 5 + b, 2, 9, 'g');
    r(5, 14 + b, 14, 1, 'g');
    r(6, 5 + b, 12, 8, 'k');
    r(7, 6 + b, 10, 6, '#0d1b33');
    r(7, 6 + b, 4, 1, '#1d3560'); // the light on its glass
    for (const i of [8, 13]) {
      if (blink) r(i + look, 9 + b, 3, 1, lamp ? 'b' : 'l');
      else { r(i + look, 7 + b, 3, 4, 'b'); r(i + look, 7 + b, 2, 2, 'B'); }
    }
    r(1, 7 + b, 2, 5, 'k');
    r(2, 8 + b, 1, 3, 'l');
    r(21, 7 + b, 2, 5, 'k');
    r(21, 8 + b, 1, 3, 'l');
    r(11, -1 + b, 1, 4, 'l'); // aerial
    r(10, -3 + b, 3, 3, lamp ? (tick % 30 < 15 ? 'o' : 'O') : 'm');
    const wave = tick % 16 < 8 ? 1 : 0; // a scarf, with an end that moves
    r(5, 15 + b, 14, 2, 'o');
    r(5, 17 + b, 14, 1, 'r');
    r(2 - wave, 16 + b, 4 + wave, 2, 'o');
    r(1, 18 + b - wave, 3, 2, 'r');
  };
  const pc = (screen, lamp) => big(4, FLOOR - 32, () => sprite(PC, 0, 0, { screen, lamp }));
  // Nobody asked it to do anything: it looks around, blinks, and hops when you pick another game.
  function waiting(x, y) {
    const t = tick % 190;
    const hop = Math.min(1, (tick - hopped) / 7);
    robot(x, y, { walking: false, carry: false, blink: t % 62 < 2, look: t > 150 ? 0 : t > 100 ? -1 : t > 30 ? 1 : 0, jump: hop < 1 ? Math.round(Math.sin(hop * Math.PI) * 10) : 0 });
  }
  const deck = (screen) => big(252, FLOOR - 24, () => sprite(DECK, 0, 0, { screen }));

  const bits = (i, j) => ((i * 5 + j * 3 + Math.floor(tick / 3)) % 7 < 2 ? C.O : (i + j + Math.floor(tick / 5)) % 9 === 0 ? C.w : C.r);
  const snooze = (i, j) => (j === 6 && i > 7 && i < 15 ? C.m : C.k);

  function zzz(x, y) {
    for (let i = 0; i < 3; i++) {
      const life = ((tick * 0.03) + i / 3) % 1;
      const s = 2 + Math.floor(life * 3);
      const zx = x + life * 16 + Math.sin(life * 9) * 2;
      const zy = y - life * 26;
      ctx.globalAlpha = 1 - life;
      px(zx, zy, s + 2, 1, C.s);
      px(zx, zy + s + 1, s + 2, 1, C.s);
      for (let k = 0; k <= s; k++) px(zx + s + 1 - k, zy + k, 1, 1, C.s);
      ctx.globalAlpha = 1;
    }
  }

  const LEFT = 98;
  const RIGHT = 222;
  const MID = 86; // the portals' height
  const RX = 24;
  const RY = 49;
  const FLOOR = 138;

  function bridge(p) {
    const from = LEFT + 20;
    const n = 12;
    for (let i = 0; i < n; i++) {
      const x = from + i * 7;
      const lit = i < p * n;
      const tip = lit && i + 1 >= p * n;
      const near = i < n / 2;
      px(x, FLOOR, 6, 5, lit ? (tip && tick % 6 < 3 ? C.w : near ? C.o : C.b) : C.n);
      px(x, FLOOR, 6, 1, lit ? (near ? C.O : C.B) : C.m);
      px(x, FLOOR + 5, 6, 1, C.k);
    }
  }

  const GATE = [160, 74, 46, 57];
  const HOME = [252, 76, 39, 50];
  const ease = (t) => 1 - (1 - t) ** 3;

  // What the PC shows: the game, or Windows when there is no picture of it. The whole screen, h rows of it.
  function pcScreen(light = 1, h = H) {
    const y = GATE[1] - (GATE[1] * h) / H;
    px(0, 0, W, H, C.k);
    ctx.globalAlpha = light;
    if (picture?.full) ctx.drawImage(picture.full, 0, y, W, h);
    else {
      px(0, y, W, h, C.u);
      for (const [a, b, w, t, c] of [[118, 44, 52, 34, 'B'], [144, 62, 56, 38, 'w'], [144, 62, 56, 5, 'b']]) px(a, y + (b * h) / H, w, (t * h) / H, C[c]);
    }
    ctx.globalAlpha = 1;
  }

  // The wall with the hole in it, as a layer of its own: what is behind the hole is whatever was drawn before, and in
  // the window over the stream that is the real PC. zoom 1 shows the whole wall, at NEAR the hole is larger than the screen.
  const NEAR = 4.4;
  let layer;
  function wallWithHole([x, y, rx, ry], { zoom = 1, ramp = BLUE, open = 1, more = null, robotAt = 222 } = {}) {
    layer ||= new OffscreenCanvas(W, H).getContext('2d');
    const keep = ctx;
    ctx = layer;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(wall, 0, 0);
    halo(x, y, rx, ry, ramp, open);
    more?.();
    waiting(robotAt, FLOOR);
    within(x, y, rx - 2, Math.max(1, Math.round((ry - 2) * open)), () => ctx.clearRect(0, 0, W, H));
    portal(x, y, rx, ry, ramp, Math.max(0.04, open), false);
    ctx = keep;
    const k = (zoom - 1) / (NEAR - 1);
    ctx.drawImage(layer.canvas, Math.round(x + (W / 2 - x) * k - x * zoom), Math.round(y + (H / 2 - y) * k - y * zoom), Math.round(W * zoom), Math.round(H * zoom));
  }
  // Slow at both ends; the same share of the way is the same feeling of speed at any size.
  const near = (t) => NEAR ** (Math.max(0, Math.min(1, t)) ** 2 * (3 - 2 * Math.max(0, Math.min(1, t))));
  const ZOOM = 12; // ticks

  function steps(p) { // twelve lights under the portal, one for each part of the way
    for (let i = 0; i < 12; i++) {
      const lit = i < p * 12;
      const tip = lit && i + 1 >= p * 12;
      px(118 + i * 7, FLOOR + 3, 6, 4, lit ? (tip && tick % 6 < 3 ? C.w : C.b) : C.n);
      px(118 + i * 7, FLOOR + 3, 6, 1, lit ? C.B : C.m);
    }
  }

  // The room around the home portal: a window on the game's world, a floor that mirrors it, and the machine that holds
  // the portal. None of this moves, so it is drawn once for each picture and light.
  let set;
  let setKey;
  const ROBOT_AT = 168;
  function view(y0, h) { // no picture: a town at night
    px(0, y0, W, h, '#0b1226');
    for (let y = 0; y < h; y++) for (let x = 0; x < W; x++) if ((y / h) * 15 > BAYER[(y % 4) * 4 + (x % 4)] + 1) px(x, y0 + y, 1, 1, '#16264a');
    for (let i = 0; i < 70; i++) px((i * 97) % W, y0 + ((i * 41) % 60), 1, 1, i % 5 ? '#475777' : '#c3cee2');
    for (const [far, c, lit] of [[1, '#101a33', '#2b3f6b'], [0, '#090e1c', '#ffb45e']]) {
      for (let x = -6, i = far * 3; x < W; i++) {
        const w = 14 + ((i * 11) % 15);
        const t = 14 + far * 14 + ((i * 29) % 30);
        px(x, y0 + h - t, w, t, c);
        for (let a = 3; a < w - 3; a += 4) for (let b = 4; b < t; b += 5) if ((a * 7 + b * 3 + i * 5) % 11 < 3) px(x + a, y0 + h - t + b, 2, 2, lit);
        x += w + 2 * far;
      }
    }
  }
  function build(ramp) {
    const dark = ramp === GREY;
    const [x0, , rx] = HOME;
    const [top, tall] = VIEW;
    const c = new OffscreenCanvas(W, H);
    const keep = ctx;
    ctx = c.getContext('2d');
    if (picture?.view) ctx.drawImage(picture.view, 0, top);
    else view(top, tall);
    const sill = top + tall;
    // The floor mirrors the window, weaker the nearer it comes.
    px(0, FLOOR, W, H - FLOOR, '#0a0e18');
    for (let y = 0; y < 52; y++) {
      ctx.globalAlpha = 0.5 * (1 - y / 52);
      ctx.drawImage(c, 0, Math.round(sill - 2 - y * 1.7), W, 1, (y % 3) - 1, FLOOR + 3 + y, W, 1);
    }
    ctx.globalAlpha = 1;
    // Tiles, every second one darker.
    const rows = [FLOOR + 2, FLOOR + 7, FLOOR + 15, FLOOR + 27, FLOOR + 44, H + 20];
    const line = (i, y) => W / 2 + i * (20 + (y - FLOOR) * 0.62);
    for (let n = 0; n < rows.length - 1; n++) {
      for (let y = rows[n]; y < Math.min(H, rows[n + 1]); y++) {
        for (let i = -9; i < 9; i++) {
          const a = Math.round(line(i, y));
          const b = Math.round(line(i + 1, y));
          if ((i + n) % 2) px(a, y, b - a, 1, 'rgba(5, 7, 12, .42)');
          px(a, y, 1, 1, 'rgba(132, 148, 179, .16)');
        }
      }
      px(0, rows[n], W, 1, 'rgba(132, 148, 179, .2)');
    }
    // Dark on the left, where the words are, and when the PC is off.
    for (let x = 0; x < W; x += 4) px(x, top, 4, tall, `rgba(7, 9, 15, ${Math.max(0, 0.72 - x * 0.0032) + (dark ? 0.3 : 0)})`);
    // The wall under the window.
    px(0, sill, W, FLOOR + 2 - sill, '#141a29');
    px(0, sill, W, 1, C.l);
    px(0, sill + 1, W, 1, C.m);
    px(0, sill + 2, W, 1, C.k);
    for (let x = 0; x < W; x += 32) { px(x, sill + 3, 1, 11, '#0a0e18'); px(x + 1, sill + 3, 1, 11, '#212b43'); px(x + 5, sill + 8, 14, 1, '#0a0e18'); px(x + 5, sill + 9, 14, 1, '#212b43'); }
    px(0, FLOOR, W, 2, C.k);
    // The beam above it, with pipes. The status line lies on it.
    px(0, 0, W, top, '#0d1220');
    px(0, top - 2, W, 1, C.m);
    px(0, top - 1, W, 2, C.k);
    for (let x = 12; x < W; x += 24) px(x, top - 4, 12, 1, '#1d2538');
    // Posts
    for (const [x, w] of [[-3, 8], [155, 7], [W - 5, 8]]) {
      px(x - 1, top, w + 2, sill - top, C.k);
      px(x, top, w, sill - top, '#1d2538');
      px(x, top, 1, sill - top, C.l);
      px(x + w - 2, top, 2, sill - top, '#121826');
      for (let y = top + 8; y < sill; y += 24) { px(x + 2, y, w - 4, 1, '#0a0e18'); px(x + 2, y + 1, w - 4, 1, C.m); }
      px(x - 2, sill - 4, w + 4, 4, C.m);
      px(x - 2, sill - 4, w + 4, 1, C.l);
    }
    // Cables from the machine over the floor
    for (const [from, to, y, sag] of [[196, 120, FLOOR + 5, 5], [200, 150, FLOOR + 3, 3], [300, W, FLOOR + 4, 4]]) {
      for (let x = Math.min(from, to); x <= Math.max(from, to); x++) {
        const k = (x - Math.min(from, to)) / Math.abs(to - from);
        const at = Math.round(y + Math.sin(k * Math.PI) * sag);
        px(x, at, 1, 2, C.k);
        px(x, at - 1, 1, 1, x % 9 < 2 ? ramp[1] : C.m);
      }
    }
    // The machine: a stepped base and two arms that hold the ring
    if (!dark) { ctx.globalAlpha = 0.45; glow(x0, FLOOR + 14, 78, 20, ramp[2], 0.7); ctx.globalAlpha = 1; }
    for (const [half, y, h] of [[58, 138, 7], [50, 132, 6], [34, 126, 6]]) {
      px(x0 - half - 1, y - 1, half * 2 + 2, h + 2, C.k);
      px(x0 - half, y, half * 2, h, '#232d45');
      px(x0 - half, y, half * 2, 1, C.g);
      px(x0 - half, y + 1, half * 2, 1, C.l);
      px(x0 - half, y + h - 2, half * 2, 2, '#151c2d');
      px(x0 - Math.round(half * 0.5), y, half, 1, dark ? C.g : ramp[3]); // the portal lights its steps
    }
    for (const side of [-1, 1]) {
      const r = (dx, y, w, h, c2) => px(side < 0 ? x0 - dx - w : x0 + dx, y, w, h, c2);
      r(rx + 7, 62, 9, 72, C.k);
      r(rx + 8, 63, 7, 70, '#2b3650');
      r(rx + 8, 63, 2, 70, dark ? C.l : ramp[1]);
      r(rx + 13, 63, 2, 70, '#1a2236');
      for (let y = 84; y < 130; y += 12) { r(rx + 9, y, 6, 1, C.k); r(rx + 9, y + 1, 6, 1, C.l); }
      r(rx + 1, 66, 9, 20, C.k); // the claw
      r(rx + 2, 67, 8, 18, C.l);
      r(rx + 2, 67, 8, 2, C.s);
      r(rx + 2, 82, 8, 3, C.m);
      r(rx + 5, 73, 4, 6, C.k);
    }
    ctx = keep;
    return c;
  }

  const scenes = {
    // The home screen and the page of a game: the same place, so going from one to the other moves nothing.
    room() {
      if (scene.blank) return;
      const { open = 1, pcSide = false } = scene;
      const ramp = open < 0.5 ? GREY : pcSide ? ORANGE : BLUE;
      const on = ramp !== GREY;
      const key = `${picture?.view ? picture.url : ''} ${ramp[2]}`;
      if (key !== setKey) { set = build(ramp); setKey = key; }
      ctx.drawImage(set, 0, 0);
      const [x, y, rx, ry] = HOME;
      // A new picture makes the portal blink, so you see it follow you.
      const grow = Math.min(1, 0.4 + since / 8, 0.72 + (tick - changed) / 14);
      const art = picture?.art && on;
      if (art) {
        throughPortal(x, y, rx - 3, Math.max(1, Math.round((ry - 3) * grow)));
      }
      portal(x, y, rx, ry, ramp, grow, art ? false : null);
      // Lamps: along the base, on the claws, on the post.
      for (let i = 0; i < 16; i++) px(x - 47 + i * 6, 135, 3, 1, on && (Math.floor(tick / 2) + i) % 8 < 2 ? ramp[4] : on ? ramp[1] : C.m);
      for (const side of [-1, 1]) px(side < 0 ? x - rx - 8 : x + rx + 6, 74, 2, 4, on ? ramp[tick % 20 < 10 ? 3 : 2] : tick % 40 < 20 ? C.r : C.k);
      for (let i = 0; i < 4; i++) px(158, 34 + i * 24, 1, 3, on ? ramp[Math.floor(tick / 6) % 4 === i ? 4 : 1] : C.m);
      // Dust in the light
      for (let i = 0; i < 16; i++) {
        const life = (tick * (0.004 + (i % 4) * 0.0012) + i * 0.137) % 1;
        ctx.globalAlpha = Math.sin(life * Math.PI) * (on ? 0.75 : 0.25);
        px(170 + ((i * 67) % 146) + Math.sin(tick * 0.03 + i) * 5, 126 - life * 96, i % 5 ? 1 : 2, i % 5 ? 1 : 2, on ? ramp[3 + (i % 2)] : C.g);
      }
      ctx.globalAlpha = 1;
      if (on) waiting(ROBOT_AT, FLOOR + 1);
      else { robot(ROBOT_AT, FLOOR + 1, { walking: false, carry: false, blink: true, lamp: false }); zzz(ROBOT_AT + 16, FLOOR - 32); }
    },
    // The portal you pressed comes to the middle and becomes a hole. Behind it the PC's screen lights up as the
    // connection gets further.
    connect() {
      const k = glide ? ease(Math.min(1, since / 11)) : 1;
      const at = GATE.map((v, i) => Math.round(glide ? glide.from[i] + (v - glide.from[i]) * k : v));
      pcScreen(0.12 + shown * 0.8);
      const roll = (tick * 4) % (H + 60);
      px(0, roll - 30, W, 14, 'rgba(244, 247, 255, .10)'); // the picture is not steady yet
      for (let y = 0; y < H; y += 3) px(0, y, W, 1, 'rgba(7, 9, 15, .28)');
      if (shown < 0.5) for (let i = 0; i < 90; i++) px(114 + ((i * 53 + Math.floor(tick * 2) * 31) % 92), 17 + ((i * 29 + Math.floor(tick * 2) * 17) % 114), 2, 1, i % 3 ? C.m : C.g);
      wallWithHole(at, { open: glide || scene.open ? 1 : Math.min(1, since / 8), more: () => steps(shown),
        robotAt: glide ? Math.round(glide.robot + (222 - glide.robot) * k) : 222 });
      if (glide?.back && k < 1) { // the game's page fades around it
        ctx.globalAlpha = (1 - k) * 0.8;
        const [x, y, rx, ry] = at;
        for (let j = 0; j < H; j++) {
          const w = Math.abs(j - y) < ry ? Math.ceil((rx + 3) * Math.sqrt(1 - ((j - y) / ry) ** 2)) : 0;
          ctx.drawImage(glide.back, 0, j, x - w, 1, 0, j, x - w, 1);
          ctx.drawImage(glide.back, x + w, j, W - x - w, 1, x + w, j, W - x - w, 1);
        }
        ctx.globalAlpha = 1;
      }
    },
    // Into the hole, until there is no wall left. And back out.
    arrive() {
      pcScreen();
      if (since < ZOOM) wallWithHole(GATE, { zoom: near(since / ZOOM), more: () => steps(1) });
      else { ctx.globalAlpha = Math.min(0.8, (since - ZOOM) / 8); px(0, 0, W, H, C.k); ctx.globalAlpha = 1; }
    },
    leave() {
      pcScreen();
      wallWithHole(GATE, { zoom: near(1 - since / ZOOM) });
    },
    // The same wall over the running stream: nothing is drawn behind the hole.
    gate() {
      const t = since / ZOOM;
      if (scene.way === 'in' && t >= 1) return;
      wallWithHole(GATE, { zoom: scene.way === 'in' ? near(t) : scene.way === 'out' ? near(1 - t) : 1, more: () => steps(scene.way === 'out' ? 0 : 1) });
    },
    wake() {
      const knock = tick % 20 < 10 && tick % 4 < 2;
      portal(LEFT, MID, RX, RY, GREY, 0.05);
      portal(RIGHT, MID, RX, RY, BLUE, Math.min(1, since / 8));
      pc(snooze, tick % 16 < 8 ? C.o : C.r);
      zzz(30, FLOOR - 40);
      deck(() => C.u);
      bridge(0);
      const x = 82 + (knock ? -3 : 0);
      robot(x, FLOOR + 4, { walking: false, carry: false, flip: true });
      if (knock) for (const [i, j] of [[-8, -22], [-11, -14], [-8, -6]]) px(x + i, FLOOR + j, 5, 2, C.y);
    },
    // The PC's screen folds into a line behind the hole, and the portal waits half shut for the PC to say it is done.
    close() {
      const lit = Math.max(0, 1 - since / 9);
      const shut = since < 9 ? 1 : Math.max(0.42, 1 - (since - 9) / 14) + (since > 20 ? Math.sin(tick * 0.18) * 0.05 : 0);
      px(0, 0, W, H, C.k);
      if (lit > 0.05) pcScreen(1, Math.round(H * lit));
      if (lit < 0.5 && lit > 0) px(160 - 46 * lit * 2, GATE[1], 92 * lit * 2, 2, C.w);
      wallWithHole(GATE, { ramp: ORANGE, open: shut, more: () => { for (let i = 0; i < 12; i++) px(118 + i * 7, FLOOR + 3, 6, 4, Math.floor(tick / 2) % 12 === i ? C.o : C.n); } });
    },
    // The PC's picture folds into a line and a dot, as an old tube did, and the robot turns to sleep beside it.
    off() {
      const fold = Math.min(1, since / 14);
      const tall = Math.round(4 * (1 - fold * 1.3));
      const wide = fold < 0.75 ? 8 : Math.round(8 * (1 - (fold - 0.75) * 4));
      const X = 104;
      const Y = 88;
      ctx.save();
      ctx.translate(X, Y);
      ctx.scale(3, 3);
      sprite(PC, 0, 0, { lamp: fold < 1 ? C.e : tick % 20 < 10 ? C.r : C.k,
        screen: (i, j) => (Math.abs(j - 6.5) <= Math.max(0.5, tall) && Math.abs(i - 10.5) <= wide && wide > 0 ? (fold < 0.4 ? bits(i, j) : C.w) : C.k) });
      ctx.restore();
      if (fold === 1) zzz(X + 40, Y - 4);
      robot(224, FLOOR - 1, { walking: false, carry: false, flip: true });
    },
  };

  function draw() {
    if (!ctx) return;
    wall ||= room();
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    if (scene.kind === 'gate') ctx.clearRect(0, 0, W, H);
    else ctx.drawImage(wall, 0, 0);
    scenes[scene.kind]();
    if (old) wipe();
  }

  // Every change of scene is a portal: the new one is seen through it, the old one is still around it.
  function wipe() {
    const t = (tick - old.at) / 9;
    if (t >= 1) { old = null; return; }
    const r = 4 + t * t * 250;
    const half = (y, more) => Math.round((r + more) * Math.sqrt(Math.max(0, 1 - ((y - old.y) / ((r + more) * 1.3)) ** 2)));
    for (let y = 0; y < H; y++) {
      const w = half(y, 5);
      const left = Math.max(0, Math.min(W, old.x - w));
      const right = Math.max(0, Math.min(W, old.x + w));
      if (left) ctx.drawImage(old.canvas, 0, y, left, 1, 0, y, left, 1);
      if (right < W) ctx.drawImage(old.canvas, right, y, W - right, 1, right, y, W - right, 1);
      const inner = half(y, 0);
      for (const side of [-1, 1]) if (w) px(side < 0 ? old.x - w : old.x + inner, y, Math.max(1, w - inner), 1, (y + Math.floor(tick * 2)) % 7 < 2 ? C.w : old.colour);
    }
  }

  function step() {
    tick += PACE;
    since += PACE;
    const gap = (scene.progress || 0) - shown;
    shown += Math.abs(gap) < 0.004 ? gap : gap * 0.1;
    draw();
  }

  // Small pictures for the buttons on the PC page, 24 x 18.
  const ICONS = {
    desktop: (x) => { x('l', 1, 0, 22, 14); x('k', 3, 2, 18, 10); x('b', 3, 2, 18, 10); x('B', 5, 4, 5, 3); x('B', 12, 4, 7, 6); x('u', 3, 10, 18, 2); x('g', 9, 14, 6, 2); x('g', 6, 16, 12, 2); },
    bigpicture: (x) => { x('l', 1, 3, 22, 12); x('k', 3, 5, 18, 8); x('g', 5, 8, 6, 2); x('g', 7, 6, 2, 6); x('o', 15, 9, 2, 2); x('b', 18, 7, 2, 2); x('l', 0, 12, 5, 5); x('l', 19, 12, 5, 5); },
    power: (x) => { x('o', 11, 0, 2, 9); x('o', 5, 4, 3, 2); x('o', 16, 4, 3, 2); x('o', 3, 6, 2, 7); x('o', 19, 6, 2, 7); x('o', 5, 13, 3, 2); x('o', 16, 13, 3, 2); x('o', 8, 15, 8, 2); },
    wake: (x) => { x('y', 9, 5, 6, 8); x('y', 8, 6, 8, 6); for (const [i, j] of [[11, 0], [11, 15], [3, 8], [18, 8]]) x('y', i, j, i % 2 ? 2 : 3, 2); for (const [i, j] of [[5, 2], [17, 2], [5, 14], [17, 14]]) x('O', i, j, 2, 2); },
    close: (x) => { x('m', 2, 2, 20, 14); x('k', 4, 5, 16, 9); x('o', 4, 3, 2, 1); x('w', 9, 6, 2, 2); x('w', 11, 8, 2, 2); x('w', 13, 10, 2, 2); x('w', 13, 6, 2, 2); x('w', 9, 10, 2, 2); },
    rescan: (x) => { x('m', 2, 2, 14, 12); x('b', 4, 4, 4, 4); x('o', 10, 4, 4, 4); x('e', 4, 10, 4, 2); x('s', 12, 6, 8, 2); x('s', 12, 12, 8, 2); x('s', 10, 8, 2, 4); x('s', 20, 8, 2, 4); x('w', 20, 14, 2, 2); x('w', 22, 16, 2, 2); },
    // 11 x 11, for the library's tools
    search: (x) => { x('w', 2, 0, 4, 1); x('w', 2, 7, 4, 1); x('w', 0, 2, 1, 4); x('w', 7, 2, 1, 4); for (const [i, j] of [[1, 1], [6, 1], [1, 6], [6, 6], [7, 7], [8, 8], [9, 9]]) x('w', i, j, 1, 1); x('w', 8, 8, 2, 2); x('w', 9, 9, 2, 2); },
    sort: (x) => { x('w', 0, 1, 11, 2); x('w', 0, 5, 7, 2); x('w', 0, 9, 4, 2); },
    dice: (x) => { x('w', 0, 0, 11, 11); for (const [i, j] of [[2, 2], [7, 2], [2, 7], [7, 7]]) x('k', i, j, 2, 2); },
    again: (x) => { x('w', 2, 1, 6, 2); x('w', 0, 3, 2, 5); x('w', 2, 8, 6, 2); x('w', 8, 7, 2, 1); x('w', 7, 4, 4, 1); x('w', 8, 5, 2, 1); x('w', 8, 1, 2, 3); },
    test: (x) => { x('m', 2, 12, 4, 6); x('b', 8, 8, 4, 10); x('b', 14, 4, 4, 14); x('B', 20, 0, 4, 18); },
  };

  return {
    kind: () => scene.kind,
    icon(element, name) {
      const c = element.getContext('2d');
      ICONS[name]((colour, x, y, w, h) => { c.fillStyle = C[colour]; c.fillRect(x, y, w, h); });
    },
    attach(element) {
      canvas = element;
      canvas.width = W;
      canvas.height = H;
      ctx = canvas.getContext('2d');
      draw();
    },
    show(next) {
      if (next.kind !== scene.kind || next.way !== scene.way) {
        const from = scene.kind === 'room' && !scene.blank ? HOME : null;
        glide = next.kind === 'connect' && timer && from ? { from, robot: ROBOT_AT, back: set } : null;
        if (timer && !glide && !next.blank && !['arrive', 'leave', 'gate'].includes(next.kind) && !(scene.kind === 'leave' && next.kind === 'close')) {
          const [x, y] = from || GATE;
          const c = new OffscreenCanvas(W, H);
          c.getContext('2d').drawImage(canvas, 0, 0);
          old = { canvas: c, x, y, at: tick, colour: ['wake', 'close', 'off'].includes(next.kind) ? C.o : C.b };
        }
        since = next.done ? 99 : 0;
        if (next.kind === 'connect') shown = 0;
      }
      scene = { progress: 0, ...next };
      if ('image' in next) load(next.image);
      if (!timer || next.done) draw();
    },
    // Standing still costs nothing: used while a game streams and when nobody has touched the Deck for a while.
    run(on) {
      if (on && !timer) timer = setInterval(step, 1000 / FPS);
      else if (!on && timer) { clearInterval(timer); timer = null; old = null; glide = null; draw(); }
    },
    // Pictures of the games next to the chosen one, one after the other, so moving on shows them at once.
    async warm(urls) { for (const url of urls) if (url && !pictures.has(url)) await get(url).ready; },
    // For art/make.html, which draws the Steam pictures with the same brushes.
    kit: { C, ORANGE, BLUE, CUBE, ROBOT, px, room, portal, glow, sprite, big, robot, on(context, w, h, t) { ctx = context; W = w; H = h; tick = t; } },
    // For tests: this many frames at once.
    skip(n) { for (let i = 0; i < n / PACE; i++) step(); },
  };
})();
