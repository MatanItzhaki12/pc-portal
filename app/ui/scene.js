'use strict';
// Everything moving in the app is drawn here, on a 320 x 200 grid that the screen shows four times as large.
// Scene.show({ kind, progress, image }) picks the scene; kinds: room, connect, wake, arrive, close, off.
const Scene = (() => {
  let W = 320;
  let H = 200;
  const FPS = 15;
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

  // Light with steps instead of a gradient.
  function glow(cx, cy, rx, ry, colour, strength) {
    ctx.fillStyle = colour;
    for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(H, cy + ry); y++) {
      for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(W, cx + rx); x++) {
        const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
        if (d < 1 && (1 - d) * strength * 16 > BAYER[(y % 4) * 4 + (x % 4)] + 1) ctx.fillRect(x, y, 1, 1);
      }
    }
  }

  // A portal: open goes from 0 (a flat line) to 1.
  function portal(cx, cy, rx, ry, ramp, open = 1, inside = null) {
    const h = Math.max(1, ry * open);
    if (open > 0.2) { ctx.globalAlpha = 0.35; glow(cx, cy, rx * 1.9, h * 1.45, ramp[1], 0.5); ctx.globalAlpha = 1; }
    const edge = 3.2 / rx;
    for (let y = -Math.ceil(h + 3); y <= h + 3; y++) {
      for (let x = -rx - 3; x <= rx + 3; x++) {
        const d = Math.hypot(x / rx, y / h);
        const a = Math.atan2(y / h, x / rx);
        const wave = Math.sin(a * 5 - tick * 0.35) * 0.5 + Math.sin(a * 9 + tick * 0.22) * 0.5;
        if (d < 1 - edge) {
          const c = inside?.(x, y, rx, h);
          if (c !== null) px(cx + x, cy + y, 1, 1, c || (d > 1 - edge * 2.2 ? ramp[0] : C.k));
        } else if (d < 1 + edge * (0.35 + wave * 0.35)) {
          px(cx + x, cy + y, 1, 1, ramp[Math.max(0, Math.min(4, Math.round(2 + wave * 1.6 + (d < 1 ? 0.6 : -0.8))))]);
        }
      }
    }
    if (open < 0.5) return;
    for (let i = 0; i < 9; i++) { // sparks
      const life = (tick * 0.045 + i * 0.37) % 1;
      const a = i * 2.4 + Math.floor(tick * 0.045 + i * 0.37) * 1.7;
      px(cx + Math.cos(a) * (rx + 2 + life * 11), cy + Math.sin(a) * (h + 2 + life * 9) - life * 4, life < 0.5 ? 2 : 1, life < 0.5 ? 2 : 1, ramp[4 - Math.floor(life * 4)]);
    }
  }

  function load(url) {
    if (picture?.url === url) return;
    picture = { url, art: null };
    if (!url) return;
    const mine = picture;
    const img = new Image();
    img.onload = () => {
      // 96 x 120 is what fits behind a portal; the browser averages, so it reads as pixel art.
      const c = new OffscreenCanvas(96, 120);
      const x = c.getContext('2d');
      const k = Math.max(96 / img.width, 120 / img.height);
      x.imageSmoothingQuality = 'high';
      x.drawImage(img, (96 - img.width * k) / 2, (120 - img.height * k) / 2, img.width * k, img.height * k);
      mine.art = c;
      draw();
    };
    img.src = url;
  }

  function throughPortal(cx, cy, rx, ry) {
    if (!picture?.art) return;
    ctx.save();
    ctx.beginPath();
    for (let y = -ry; y <= ry; y++) { // rows instead of a smooth ellipse, so the edge has pixels
      const w = Math.floor(rx * Math.sqrt(Math.max(0, 1 - (y / ry) ** 2)));
      ctx.rect(cx - w, cy + y, w * 2 + 1, 1);
    }
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(picture.art, cx - 48, cy - 60);
    ctx.restore();
  }

  // The actors are drawn twice as large as the room, so they read on a small screen. x, y: top left on the grid.
  function big(x, y, paint) {
    ctx.save();
    ctx.translate(Math.round(x), Math.round(y));
    ctx.scale(2, 2);
    paint();
    ctx.restore();
  }

  // y is the floor the robot stands on.
  const robot = (x, y, { walking = true, carry = true, jump = 0, flip = false } = {}) => {
    const step = walking ? Math.floor(tick / 2) % 4 : 0;
    const bob = walking && step % 2 ? 1 : 0;
    if (!jump) px(x + 2, y - 1, 20, 2, '#05070c');
    big(x, y - 28 - jump, () => {
      if (carry) sprite(CUBE, 1, -10 - bob);
      sprite(ROBOT, 0, -bob, { flip });
      sprite(LEGS[jump ? 2 : step], 0, 12, { flip });
      if (carry) for (const i of [0, 11]) px(i, -2 - bob, 1, 10, C.g);
    });
  };
  const pc = (screen, lamp) => big(4, FLOOR - 32, () => sprite(PC, 0, 0, { screen, lamp }));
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
  const from = (p) => LEFT + 18 + p * (RIGHT - LEFT - 60); // the robot's place on the bridge

  const scenes = {
    room() {
      if (scene.blank) return;
      const { open = 1, pcSide = false } = scene;
      const ramp = open < 0.5 ? GREY : pcSide ? ORANGE : BLUE;
      const grow = Math.min(1, since / 5) * open;
      const art = picture?.art && open > 0.5;
      if (art) throughPortal(252, 76, 35, Math.max(1, Math.round(46 * grow)));
      portal(252, 76, 39, 50, ramp, Math.max(0.04, grow), art ? () => null : null);
      if (open > 0.5) { ctx.globalAlpha = 0.3; glow(252, 140, 62, 14, ramp[2], 0.7); ctx.globalAlpha = 1; }
    },
    connect() {
      portal(LEFT, MID, RX, RY, ORANGE, Math.min(1, since / 8));
      portal(RIGHT, MID, RX, RY, BLUE, Math.min(1, Math.max(0, since - 4) / 8));
      pc(bits, C.e);
      deck((i) => (i < 7 + shown * 18 ? C.u : C.k));
      bridge(shown);
      robot(from(shown), FLOOR, { walking: shown < scene.progress - 0.004 || tick % 24 < 12 });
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
    // The robot leaps into the blue portal, which then grows until the game has the whole screen.
    arrive() {
      const k = Math.min(1, since / 7);
      const grow = Math.max(0, since - 7) / 9;
      portal(LEFT, MID, RX, RY, ORANGE);
      portal(RIGHT, MID, RX, RY, BLUE);
      pc(bits, C.e);
      deck(() => C.B);
      bridge(1);
      if (k < 1) robot(from(1) + k * 30, FLOOR - k * 14, { jump: Math.round(Math.sin(k * Math.PI) * 18) });
      if (grow) {
        const r = RX + grow * grow * 320;
        const half = (y, more) => (r + more) * Math.sqrt(Math.max(0, 1 - ((y - MID) / (r * 2 + more)) ** 2));
        for (let y = 0; y < H; y++) {
          for (const [more, colour] of [[6, BLUE[2]], [4, BLUE[4]], [0, C.k]]) {
            const w = Math.round(half(y, more));
            if (w) px(RIGHT - w, y, w * 2, 1, colour);
          }
        }
      }
    },
    close() {
      const k = Math.max(0.03, 1 - since / 12);
      portal(LEFT, MID, RX, RY, ORANGE, k);
      portal(RIGHT, MID, RX, RY, BLUE, k);
      pc(bits, C.e);
      deck(() => C.n);
      bridge(k);
      robot(148, FLOOR, { walking: false, carry: false, flip: tick % 30 < 15 });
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
    ctx.drawImage(wall, 0, 0);
    scenes[scene.kind]();
  }

  function step() {
    tick++;
    since++;
    const gap = (scene.progress || 0) - shown;
    shown += Math.abs(gap) < 0.004 ? gap : gap * 0.16;
    draw();
  }

  // Small pictures for the buttons on the PC page, 24 x 18.
  const ICONS = {
    desktop: (x) => { x('l', 1, 0, 22, 14); x('k', 3, 2, 18, 10); x('b', 3, 2, 18, 10); x('B', 5, 4, 5, 3); x('B', 12, 4, 7, 6); x('u', 3, 10, 18, 2); x('g', 9, 14, 6, 2); x('g', 6, 16, 12, 2); },
    bigpicture: (x) => { x('l', 1, 3, 22, 12); x('k', 3, 5, 18, 8); x('g', 5, 8, 6, 2); x('g', 7, 6, 2, 6); x('o', 15, 9, 2, 2); x('b', 18, 7, 2, 2); x('l', 0, 12, 5, 5); x('l', 19, 12, 5, 5); },
    power: (x) => { x('o', 11, 0, 2, 9); x('o', 5, 4, 3, 2); x('o', 16, 4, 3, 2); x('o', 3, 6, 2, 7); x('o', 19, 6, 2, 7); x('o', 5, 13, 3, 2); x('o', 16, 13, 3, 2); x('o', 8, 15, 8, 2); },
    wake: (x) => { x('y', 9, 5, 6, 8); x('y', 8, 6, 8, 6); for (const [i, j] of [[11, 0], [11, 15], [3, 8], [18, 8]]) x('y', i, j, i % 2 ? 2 : 3, 2); for (const [i, j] of [[5, 2], [17, 2], [5, 14], [17, 14]]) x('O', i, j, 2, 2); },
    test: (x) => { x('m', 2, 12, 4, 6); x('b', 8, 8, 4, 10); x('b', 14, 4, 4, 14); x('B', 20, 0, 4, 18); },
  };

  return {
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
      if (next.kind !== scene.kind) { since = 0; if (next.kind === 'connect' && scene.kind !== 'wake') shown = 0; }
      scene = { progress: 0, ...next };
      if ('image' in next) load(next.image);
      if (!timer) draw();
    },
    // Standing still costs nothing: used while a game streams and when nobody has touched the Deck for a while.
    run(on) {
      if (on && !timer) timer = setInterval(step, 1000 / FPS);
      else if (!on && timer) { clearInterval(timer); timer = null; }
    },
    // For art/make.html, which draws the Steam pictures with the same brushes.
    kit: { C, ORANGE, BLUE, CUBE, ROBOT, px, room, portal, glow, sprite, big, robot, on(context, w, h, t) { ctx = context; W = w; H = h; tick = t; } },
    // For tests: this many frames at once.
    skip(n) { for (let i = 0; i < n; i++) step(); },
  };
})();
