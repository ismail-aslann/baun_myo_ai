'use strict';
/*
 * 3B arka plan: Balıkesir MYO logosunu andıran sinir ağı amblemi (kütüphanesiz, Canvas 2D).
 * Logodaki yapı: dış bant (yazı halkası + iki yıldız), ortada merkez düğüm ve ona bağlı 8 uydu düğüm.
 * Burada: merkez = parlayan nokta küresi, 8 uydu = küçük nokta küreleri, bağlar = sinir bağlantıları
 * (üzerlerinde akan sinyaller), dış bant = ters yönde dönen parçacık halkası. Logonun kopyası değildir.
 *
 * - Karşılama ekranında ortada; sohbet başlayınca küçülüp sağ üst köşeye çekilir ve soluklaşır.
 * - Sekme gizliyken durur. Sistemde "hareketi azalt" açıksa daha sakin hızda hareket eder;
 *   tamamen durdurmak için Ayarlar > Arka plan animasyonu > Kapalı (window.BG3D.setEnabled).
 */
(() => {
  const canvas = document.getElementById('bg3d');
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d');
  const root = document.documentElement;
  const main = document.getElementById('main');
  const sidebar = document.getElementById('sidebar');
  const darkMq = window.matchMedia('(prefers-color-scheme: dark)');
  const SPEED = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.45 : 1;
  const TAU = Math.PI * 2;
  const rnd = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();

  // ---------- geometri (amblem XY düzleminde, kameraya bakar) ----------
  // part: 0 = merkez, 1 = uydular (molekül birlikte döner), 2 = dış bant (ters yönde döner)
  const nodes = [];
  const edges = [];
  function sphere(cx, cy, cz, r, n, part, group) {
    const start = nodes.length;
    const g = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - (i / (n - 1)) * 2;
      const rr = Math.sqrt(1 - y * y);
      nodes.push({ x: cx + Math.cos(g * i) * rr * r, y: cy + y * r, z: cz + Math.sin(g * i) * rr * r, part, group, ph: rnd() * TAU, size: 1 });
    }
    const lim = (r * 2.2 / Math.sqrt(n)) * 1.9;
    for (let a = start; a < nodes.length; a++) {
      for (let b = a + 1; b < nodes.length; b++) {
        const d = Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y, nodes[a].z - nodes[b].z);
        if (d < lim) edges.push({ a, b, kind: 'in' });
      }
    }
    return { start, end: nodes.length, cx, cy, cz, r };
  }
  function nearest(sp, tx, ty, tz, k) {
    const idx = [];
    for (let i = sp.start; i < sp.end; i++) idx.push(i);
    const d = (i) => Math.hypot(nodes[i].x - tx, nodes[i].y - ty, nodes[i].z - tz);
    idx.sort((i, j) => d(i) - d(j));
    return idx.slice(0, k);
  }

  const hub = sphere(0, 0, 0, 0.27, 90, 0, 'hub');
  const sats = [];
  const SAT_R = 0.74;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU + Math.PI / 8;
    sats.push(sphere(Math.cos(a) * SAT_R, Math.sin(a) * SAT_R, (k % 2 ? 0.12 : -0.12), 0.115, 24, 1, 'sat'));
  }
  sats.forEach((s) => {   // merkez → uydu bağları
    const hs = nearest(hub, s.cx, s.cy, s.cz, 3);
    const ss = nearest(s, 0, 0, 0, 3);
    hs.forEach((h, i) => edges.push({ a: h, b: ss[i], kind: 'spoke' }));
  });
  sats.forEach((s, k) => { // uydu → komşu uydu
    const n = sats[(k + 1) % 8];
    const a = nearest(s, n.cx, n.cy, n.cz, 2);
    const b = nearest(n, s.cx, s.cy, s.cz, 2);
    a.forEach((x, i) => edges.push({ a: x, b: b[i], kind: 'ring' }));
  });
  const bandStart = nodes.length;
  const R_IN = 1.08, R_OUT = 1.3, R_TXT = 1.19;
  for (let i = 0; i < 140; i++) {
    const a = (i / 140) * TAU;
    nodes.push({ x: Math.cos(a) * R_IN, y: Math.sin(a) * R_IN, z: 0, part: 2, group: 'band', ph: rnd() * TAU, size: 0.7 });
    nodes.push({ x: Math.cos(a) * R_OUT, y: Math.sin(a) * R_OUT, z: 0, part: 2, group: 'band', ph: rnd() * TAU, size: 0.7 });
  }
  for (let i = 0; i < 220; i++) {   // "yazı" bandı: harf aralıkları gibi boşluklu parçacıklar
    const a = (i / 220) * TAU;
    if (Math.abs(Math.sin(a)) < 0.16 || rnd() < 0.28) continue;
    const j = (rnd() - 0.5) * 0.06;
    nodes.push({ x: Math.cos(a) * (R_TXT + j), y: Math.sin(a) * (R_TXT + j), z: 0, part: 2, group: 'txt', ph: rnd() * TAU, size: 0.55 });
  }
  const stars = [0, Math.PI];
  const adj = nodes.map(() => []);
  edges.forEach((e, i) => { adj[e.a].push(i); adj[e.b].push(i); });
  const pulses = Array.from({ length: 60 }, () => {
    const e = edges[(rnd() * edges.length) | 0];
    return { from: e.a, to: e.b, t: rnd(), v: 0.012 + rnd() * 0.02 };
  });
  const hot = new Float32Array(nodes.length);

  // ---------- renk (MYO turkuaz) ----------
  const isLight = () => root.dataset.theme === 'light' || (!root.dataset.theme && !darkMq.matches);
  const H0 = 166, H1 = 188, HUB = 176;

  // ---------- konum (yumuşak geçişli) ----------
  let w = 0, h = 0, dpr = 1;
  const cur = { cx: 0, cy: 0, R: 0, a: 1 };
  const goal = { cx: 0, cy: 0, R: 0, a: 1 };
  const isChat = () => !!main && !main.classList.contains('empty');
  function computeGoal() {
    const mobile = w < 860;
    const left = !mobile && sidebar && !root.classList.contains('sb-collapsed') ? sidebar.offsetWidth : 0;
    if (isChat()) {
      goal.R = Math.min(w, h) * (mobile ? 0.18 : 0.15);
      goal.cx = w - goal.R * (mobile ? 0.35 : 0.5);
      goal.cy = goal.R * (mobile ? 0.5 : 0.65);
      goal.a = mobile ? 0.12 : 0.3;
    } else {
      goal.R = Math.min(w - left, h) * (mobile ? 0.33 : 0.29);
      goal.cx = mobile ? w / 2 : left + (w - left) / 2;
      goal.cy = h * (mobile ? 0.3 : 0.45);
      goal.a = mobile ? 0.55 : 1; // telefonda yazılar arka plandan ayrışsın
    }
  }
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    computeGoal();
    if (!cur.R) Object.assign(cur, goal);
  }

  let mx = 0, my = 0, tmx = 0, tmy = 0;
  window.addEventListener('pointermove', (e) => { tmx = (e.clientX / w - 0.5) * 2; tmy = (e.clientY / h - 0.5) * 2; }, { passive: true });

  const FOV = 3.2;
  const proj = new Array(nodes.length);
  let last = 0;

  function draw(time) {
    const t = time * 0.001 * SPEED;
    const realDt = Math.min(1, last ? (t - last) / SPEED : 0.016);
    const dt = Math.min(0.05, realDt);
    last = t;
    const light = isLight();
    const L = light ? 24 : 66;                // çizgi/düğüm açıklığı (açık temada koyu yeşil)
    const AL = light ? 1.6 : 1;               // açık temada çizgiler daha opak
    const glowRGB = light ? '15, 118, 110' : '190, 255, 246';
    const glowEnd = light ? '17, 94, 89' : '20, 184, 166';

    computeGoal();
    const k = 1 - Math.pow(0.0015, realDt);
    cur.cx += (goal.cx - cur.cx) * k; cur.cy += (goal.cy - cur.cy) * k;
    cur.R += (goal.R - cur.R) * k; cur.a += (goal.a - cur.a) * k;
    const { cx, cy, R } = cur;

    mx += (tmx - mx) * 0.05; my += (tmy - my) * 0.05;
    const ay = Math.sin(t * 0.45) * 0.62 + mx * 0.5;          // salınım: amblem hep tanınır kalır
    const ax = 0.18 + Math.sin(t * 0.33) * 0.16 + my * 0.35;
    const sy = Math.sin(ay), cyy = Math.cos(ay), sx = Math.sin(ax), cxx = Math.cos(ax);
    const spinMol = t * 0.22, spinBand = -t * 0.07;
    const breathe = 1 + Math.sin(t * 1.2) * 0.025;
    const place = (x, y, z) => {
      const x1 = x * cyy + z * sy, z1 = -x * sy + z * cyy;
      const y1 = y * cxx - z1 * sx, z2 = y * sx + z1 * cxx;
      const s = FOV / (FOV + z2);
      return { x: cx + x1 * R * s * breathe, y: cy + y1 * R * s * breathe, z: z2 };
    };

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const sp = n.part === 2 ? spinBand : n.part === 1 ? spinMol : spinMol * 1.6;
      const cs = Math.cos(sp), sn = Math.sin(sp);
      const wob = 1 + Math.sin(t * 1.7 + n.ph) * (n.part === 2 ? 0.004 : 0.02);
      proj[i] = place((n.x * cs - n.y * sn) * wob, (n.x * sn + n.y * cs) * wob, n.z * wob);
      hot[i] *= 0.93;
    }

    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.globalAlpha = cur.a;
    ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';

    // logodaki açık mavi iç daireyi andıran hale
    const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.05);
    halo.addColorStop(0, `hsla(${HUB}, 90%, ${light ? 45 : 60}%, ${light ? 0.1 : 0.16})`);
    halo.addColorStop(0.7, `hsla(${HUB}, 90%, 50%, 0.04)`);
    halo.addColorStop(1, 'hsla(0,0%,0%,0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(cx, cy, R * 1.05, 0, TAU); ctx.fill();

    for (const e of edges) {
      const p = proj[e.a], q = proj[e.b];
      const depth = 1 - ((p.z + q.z) / 2 + 1) / 2;
      const glow = Math.max(hot[e.a], hot[e.b]);
      const base = e.kind === 'spoke' ? 0.28 : e.kind === 'ring' ? 0.22 : 0.14;
      const hue = H0 + (H1 - H0) * ((p.x - cx) / (R * 2.6) + 0.5);
      ctx.lineWidth = e.kind === 'spoke' ? 1.4 : 1;
      ctx.strokeStyle = `hsla(${hue}, 85%, ${L + glow * 16}%, ${Math.min(1, (base + depth * 0.18 + glow * 0.4) * AL)})`;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
    }
    ctx.lineWidth = 1;
    for (let ring = 0; ring < 2; ring++) {
      ctx.beginPath();
      for (let i = 0; i <= 140; i++) {
        const p = proj[bandStart + (i % 140) * 2 + ring];
        if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      }
      ctx.strokeStyle = `hsla(${H0 + 8}, 70%, ${L - 4}%, ${0.28 * AL})`;
      ctx.stroke();
    }
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i], p = proj[i];
      const depth = 1 - (p.z + 1) / 2;
      const r = (0.7 + depth * 1.6) * n.size + hot[i] * 2 + (n.group === 'hub' ? 0.5 : 0);
      const hue = n.group === 'hub' ? HUB : H0 + (H1 - H0) * depth;
      const lig = (n.group === 'hub' ? L + 12 : L) + hot[i] * 12;
      ctx.fillStyle = `hsla(${hue}, 90%, ${lig}%, ${Math.min(1, (0.3 + depth * 0.6 + hot[i] * 0.3) * (light ? 1.25 : 1))})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill();
    }
    for (const sa of stars) {   // iki yan yıldız
      const a = sa + spinBand;
      const P = place(Math.cos(a) * R_TXT, Math.sin(a) * R_TXT, 0);
      const tw = 0.75 + Math.sin(t * 3 + sa * 5) * 0.25;
      const Ls = R * 0.075 * tw;
      ctx.strokeStyle = `rgba(${glowRGB}, ${0.85 * tw})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(P.x - Ls, P.y); ctx.lineTo(P.x + Ls, P.y); ctx.moveTo(P.x, P.y - Ls); ctx.lineTo(P.x, P.y + Ls); ctx.stroke();
      const g = ctx.createRadialGradient(P.x, P.y, 0, P.x, P.y, Ls * 1.4);
      g.addColorStop(0, `rgba(${glowRGB}, ${0.7 * tw})`);
      g.addColorStop(1, `rgba(${glowEnd}, 0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(P.x, P.y, Ls * 1.4, 0, TAU); ctx.fill();
    }
    for (const s of pulses) {   // sinyaller
      s.t += s.v * SPEED * (dt / 0.016);
      if (s.t >= 1) {
        hot[s.to] = 1;
        const ch = adj[s.to];
        const e = edges[ch[(rnd() * ch.length) | 0]];
        s.from = s.to; s.to = e.a === s.from ? e.b : e.a; s.t = 0;
      }
      const p = proj[s.from], q = proj[s.to];
      const x = p.x + (q.x - p.x) * s.t, y = p.y + (q.y - p.y) * s.t;
      const depth = 1 - ((p.z + q.z) / 2 + 1) / 2;
      const rad = 4 + depth * 6;
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, `rgba(${glowRGB}, ${0.55 + depth * 0.45})`);
      g.addColorStop(1, `rgba(${glowEnd}, 0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill();
    }
    ctx.restore();
  }

  let enabled = true, raf = 0;
  function loop(time) {
    draw(time);
    raf = (enabled && !document.hidden) ? requestAnimationFrame(loop) : 0;
  }
  function start() { if (raf || !enabled) return; last = 0; raf = requestAnimationFrame(loop); }
  function stop() { cancelAnimationFrame(raf); raf = 0; }
  function setEnabled(on) {
    enabled = !!on;
    canvas.hidden = !enabled;
    if (enabled) start(); else stop();
  }

  window.addEventListener('resize', () => { resize(); if (!raf) draw(performance.now()); });
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));

  resize();
  let pref = null;
  try { pref = localStorage.getItem('baun_fx'); } catch (e) { /* yoksay */ }
  setEnabled(pref !== 'off');

  window.BG3D = { setEnabled, isEnabled: () => enabled };
})();
