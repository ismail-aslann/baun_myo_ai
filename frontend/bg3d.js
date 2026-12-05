'use strict';
/*
 * 3B "sinir ağı küresi" arka planı (kütüphanesiz, Canvas 2D + perspektif izdüşüm).
 * - Fibonacci küresi üzerinde düğümler ve bağlantılar, akan sinyal ışıkları,
 *   iki eğik yörünge halkası ve süzülen parçacıklar.
 * - Karşılama ekranında ortada; sohbet başlayınca küçülüp sağ üst köşeye çekilir
 *   ve soluklaşır (mesajları kapatmaz).
 * - Sekme gizliyken durur. Sistemde "hareketi azalt" açıksa daha sakin hızda döner;
 *   tamamen durdurmak için Ayarlar > Arka plan animasyonu > Kapalı (window.BG3D.setEnabled).
 */
(() => {
  const canvas = document.getElementById('bg3d');
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d');
  const root = document.documentElement;
  const main = document.getElementById('main');
  const sidebar = document.getElementById('sidebar');
  // "Hareketi azalt" açıksa animasyon durmaz, yavaşlar (kullanıcı ayarlardan kapatabilir)
  const SPEED = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.45 : 1;
  const darkMq = window.matchMedia('(prefers-color-scheme: dark)');
  const TAU = Math.PI * 2;

  // ---------- küre ----------
  const N = 240;
  const LINK = 0.34;
  const nodes = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < N; i++) {
    const y = 1 - (i / (N - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const t = golden * i;
    nodes.push({ x: Math.cos(t) * r, y, z: Math.sin(t) * r, ph: Math.random() * TAU });
  }
  const edges = [];
  const adj = Array.from({ length: N }, () => []);
  for (let a = 0; a < N; a++) {
    for (let b = a + 1; b < N; b++) {
      const dx = nodes[a].x - nodes[b].x, dy = nodes[a].y - nodes[b].y, dz = nodes[a].z - nodes[b].z;
      if (dx * dx + dy * dy + dz * dz < LINK * LINK) {
        adj[a].push(edges.length); adj[b].push(edges.length);
        edges.push([a, b]);
      }
    }
  }
  const pulses = Array.from({ length: 70 }, () => {
    const e = (Math.random() * edges.length) | 0;
    return { from: edges[e][0], to: edges[e][1], t: Math.random(), v: 0.012 + Math.random() * 0.02 };
  });
  const hot = new Float32Array(N);
  const rings = [
    { tilt: 1.15, spin: 0.55, r: 1.32, count: 90, hue: 200 },
    { tilt: -0.75, spin: -0.4, r: 1.5, count: 110, hue: 265 },
  ];
  const dust = Array.from({ length: 90 }, () => ({
    x: Math.random(), y: Math.random(), z: 0.3 + Math.random() * 0.7,
    vx: (Math.random() - 0.5) * 0.00012, vy: -0.00005 - Math.random() * 0.00012,
  }));

  // ---------- konum (yumuşak geçişli) ----------
  let w = 0, h = 0, dpr = 1;
  const cur = { cx: 0, cy: 0, R: 0, a: 1 };
  const goal = { cx: 0, cy: 0, R: 0, a: 1 };
  const isChat = () => !!main && !main.classList.contains('empty');
  const isLight = () => root.dataset.theme === 'light' || (!root.dataset.theme && !darkMq.matches);

  function computeGoal() {
    const mobile = w < 860;
    const left = !mobile && sidebar && !root.classList.contains('sb-collapsed') ? sidebar.offsetWidth : 0;
    if (isChat()) {
      goal.R = Math.min(w, h) * (mobile ? 0.24 : 0.22);
      goal.cx = w - goal.R * (mobile ? 0.15 : 0.3);
      goal.cy = goal.R * (mobile ? 0.35 : 0.45);
      goal.a = mobile ? 0.22 : 0.35;
    } else {
      goal.R = Math.min(w - left, h) * (mobile ? 0.44 : 0.4);
      goal.cx = mobile ? w / 2 : left + (w - left) / 2;
      goal.cy = h * (mobile ? 0.3 : 0.4);
      goal.a = 1;
    }
  }
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    computeGoal();
    if (!cur.R) Object.assign(cur, goal);
    if (!raf) draw(performance.now()); // durdurulmuşsa da doğru boyutta tek kare
  }

  let mx = 0, my = 0, tmx = 0, tmy = 0;
  window.addEventListener('pointermove', (e) => {
    tmx = (e.clientX / w - 0.5) * 2;
    tmy = (e.clientY / h - 0.5) * 2;
  }, { passive: true });

  const FOV = 2.8;
  const proj = new Array(N);
  let last = 0;

  function rotate(x, y, z, sy, cy_, sx, cx_) {
    const x1 = x * cy_ + z * sy;
    const z1 = -x * sy + z * cy_;
    return [x1, y * cx_ - z1 * sx, y * sx + z1 * cx_];
  }

  function draw(time) {
    const t = time * 0.001 * SPEED;
    const realDt = Math.min(1, last ? (t - last) / SPEED : 0.016);
    const dt = Math.min(0.05, realDt);
    last = t;
    const light = isLight();

    computeGoal();
    const k = 1 - Math.pow(0.0015, realDt);
    cur.cx += (goal.cx - cur.cx) * k; cur.cy += (goal.cy - cur.cy) * k;
    cur.R += (goal.R - cur.R) * k; cur.a += (goal.a - cur.a) * k;
    const { cx, cy, R } = cur;

    mx += (tmx - mx) * 0.05; my += (tmy - my) * 0.05;
    const ay = t * 0.32 + mx * 0.6;
    const ax = 0.35 + Math.sin(t * 0.25) * 0.18 + my * 0.3;
    const sy = Math.sin(ay), cy_ = Math.cos(ay), sx = Math.sin(ax), cx_ = Math.cos(ax);
    const breathe = 1 + Math.sin(t * 1.1) * 0.035;

    for (let i = 0; i < N; i++) {
      const n = nodes[i];
      const wob = 1 + Math.sin(t * 1.6 + n.ph) * 0.025;
      const [x, y, z] = rotate(n.x * wob, n.y * wob, n.z * wob, sy, cy_, sx, cx_);
      const s = FOV / (FOV + z);
      proj[i] = { x: cx + x * R * s * breathe, y: cy + y * R * s * breathe, z };
      hot[i] *= 0.94;
    }

    ctx.clearRect(0, 0, w, h);
    // Açık temada koyu tonlar ve normal karışım; koyu temada parlayan ışık
    const L = light ? 46 : 68;          // çizgi/düğüm açıklığı
    const A = light ? 0.75 : 1;         // genel yoğunluk

    for (const d of dust) {
      d.x += (d.vx + mx * 0.00004 * d.z) * SPEED; d.y += d.vy * SPEED;
      if (d.y < -0.02) { d.y = 1.02; d.x = Math.random(); }
      if (d.x < -0.02) d.x = 1.02; else if (d.x > 1.02) d.x = -0.02;
      ctx.fillStyle = light ? `rgba(79, 70, 229, ${0.08 + d.z * 0.15})` : `rgba(165, 180, 252, ${0.12 + d.z * 0.25})`;
      ctx.beginPath(); ctx.arc(d.x * w, d.y * h, 0.5 + d.z * 1.1, 0, TAU); ctx.fill();
    }

    ctx.save();
    ctx.globalAlpha = cur.a * A;
    ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';

    const ringPts = [];
    for (const rg of rings) {
      const st = Math.sin(rg.tilt), ct = Math.cos(rg.tilt);
      for (let i = 0; i < rg.count; i++) {
        const ang = (i / rg.count) * TAU + t * rg.spin;
        const x = Math.cos(ang) * rg.r, z = Math.sin(ang) * rg.r;
        const [X, Y, Z] = rotate(x, -z * st, z * ct, sy, cy_, sx, cx_);
        const s = FOV / (FOV + Z);
        ringPts.push({ x: cx + X * R * s, y: cy + Y * R * s, z: Z, hue: rg.hue, big: i % 15 === 0 });
      }
    }

    ctx.lineWidth = 1;
    for (let e = 0; e < edges.length; e++) {
      const [a, b] = edges[e];
      const p = proj[a], q = proj[b];
      const depth = 1 - ((p.z + q.z) / 2 + 1) / 2;
      const glow = Math.max(hot[a], hot[b]);
      const alpha = 0.035 + depth * 0.2 + glow * 0.35;
      const hue = 222 + ((p.x - cx) / R) * 32;
      ctx.strokeStyle = `hsla(${hue}, 92%, ${L + glow * 16}%, ${alpha})`;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
    }
    for (const p of ringPts) {
      const depth = 1 - (p.z / 1.5 + 1) / 2;
      ctx.fillStyle = `hsla(${p.hue}, 95%, ${L + 4}%, ${0.08 + depth * 0.45})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, (p.big ? 1.8 : 0.8) + depth * 0.8, 0, TAU); ctx.fill();
    }
    for (let i = 0; i < N; i++) {
      const p = proj[i];
      const depth = 1 - (p.z + 1) / 2;
      const r = 0.7 + depth * 1.9 + hot[i] * 2.2;
      ctx.fillStyle = `hsla(${228 + depth * 40}, 95%, ${L - 4 + depth * 16 + hot[i] * 12}%, ${0.22 + depth * 0.65 + hot[i] * 0.3})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill();
    }
    for (const s of pulses) {
      s.t += s.v * SPEED * (dt / 0.016);
      if (s.t >= 1) {
        hot[s.to] = 1;
        const choices = adj[s.to];
        const e = edges[choices[(Math.random() * choices.length) | 0]];
        s.from = s.to; s.to = e[0] === s.from ? e[1] : e[0];
        s.t = 0;
      }
      const p = proj[s.from], q = proj[s.to];
      const x = p.x + (q.x - p.x) * s.t, y = p.y + (q.y - p.y) * s.t;
      const depth = 1 - ((p.z + q.z) / 2 + 1) / 2;
      const rad = 5 + depth * 7;
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, light ? `rgba(14, 116, 144, ${0.45 + depth * 0.4})` : `rgba(186, 246, 255, ${0.5 + depth * 0.5})`);
      g.addColorStop(1, light ? 'rgba(99, 102, 241, 0)' : 'rgba(129, 140, 248, 0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill();
    }
    ctx.restore();
  }

  let enabled = true, raf = 0;
  function loop(time) {
    draw(time);
    raf = (enabled && !document.hidden) ? requestAnimationFrame(loop) : 0;
  }
  function start() {
    if (raf || !enabled) return;
    last = 0;
    raf = requestAnimationFrame(loop);
  }
  function stop() { cancelAnimationFrame(raf); raf = 0; }

  function setEnabled(on) {
    enabled = !!on;
    canvas.hidden = !enabled;
    if (enabled) start(); else stop();
  }

  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));

  resize();
  let pref = null;
  try { pref = localStorage.getItem('baun_fx'); } catch (e) { /* yoksay */ }
  setEnabled(pref !== 'off');

  window.BG3D = { setEnabled, isEnabled: () => enabled };
})();
