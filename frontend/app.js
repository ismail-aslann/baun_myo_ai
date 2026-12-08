'use strict';

(() => {
  const STORE_KEY = 'baun_chats_v2';
  const MAX_SESSIONS = 50;
  const MAX_LEN = 2000;
  const HLJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js';
  const HLJS_SRI = 'sha384-F/bZzf7p3Joyp5psL90p/p89AZJsndkSoGwRpXcZhleCWhd8SnRuoYo4d0yirjJp';
  const $ = (id) => document.getElementById(id);
  const mobileMq = window.matchMedia('(max-width: 860px)');
  const darkMq = window.matchMedia('(prefers-color-scheme: dark)');

  const els = {
    root: document.documentElement, main: $('main'),
    sidebar: $('sidebar'), backdrop: $('backdrop'), history: $('history'), search: $('search'),
    msgs: $('msgs'), scroller: $('scroller'), toBottom: $('to-bottom'),
    input: $('input'), form: $('composer'), send: $('send-btn'), counter: $('counter'),
    title: $('chat-title'), status: $('status'), statusText: $('status-text'),
    dataStatus: $('data-status'), dataText: $('data-text'), eyebrow: $('eyebrow-text'),
    clear: $('clear-btn'), settingsBtn: $('settings-btn'), settings: $('settings'),
    exportNote: $('export-note'), announcer: $('announcer'), toast: $('toast'),
  };

  // ---------- storage (localStorage kapalı olabilir) ----------
  function store(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* yoksay */ } }
  function read(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }

  function load() {
    try {
      const data = JSON.parse(read(STORE_KEY) || '[]');
      if (!Array.isArray(data)) return [];
      return data
        .filter((s) => s && typeof s.id === 'string' && Array.isArray(s.messages))
        .map((s) => ({
          id: s.id,
          title: String(s.title || 'Sohbet').slice(0, 80),
          updated: Number(s.updated) || 0,
          messages: s.messages.filter(validMessage).map(cleanMessage),
        }));
    } catch (e) { return []; }
  }
  function validMessage(m) {
    return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string';
  }
  function cleanMessage(m) {
    const out = { role: m.role, content: m.content };
    if (m.error) out.error = true;
    if (m.feedback === 'up' || m.feedback === 'down') out.feedback = m.feedback;
    if (Array.isArray(m.unverified)) out.unverified = m.unverified.filter((u) => typeof u === 'string');
    if (Array.isArray(m.sources)) {
      out.sources = m.sources.filter((x) => x && typeof x === 'object').map((x) => ({
        doc: String(x.doc || ''), title: String(x.title || ''), official: !!x.official,
        checked: typeof x.checked === 'string' ? x.checked : null,
        links: Array.isArray(x.links) ? x.links.filter((l) => l && typeof l.url === 'string' && typeof l.name === 'string') : [],
      }));
    }
    return out;
  }

  function persist() {
    const keep = [...sessions].sort((a, b) => b.updated - a.updated).slice(0, MAX_SESSIONS);
    store(STORE_KEY, JSON.stringify(keep));
  }

  let sessions = load();
  let current = null;      // aktif oturum
  let controller = null;   // aktif isteğin AbortController'ı
  let knowledgeDate = null;

  // ---------- helpers ----------
  const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isMobile = () => mobileMq.matches;
  const fmtDate = (iso) => {
    const d = iso && new Date(iso + 'T00:00:00');
    return d && !isNaN(d) ? d.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : null;
  };

  let toastTimer = null;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2200);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      // http üzerinde pano API'si olmayabilir: eski yöntem
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  // ---------- markdown + kod vurgulama ----------
  let hljsPromise = null;
  function loadHljs() {
    if (window.hljs) return Promise.resolve(window.hljs);
    if (!hljsPromise) {
      hljsPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = HLJS_URL; s.async = true; s.integrity = HLJS_SRI; s.crossOrigin = 'anonymous'; s.referrerPolicy = 'no-referrer';
        s.onload = () => resolve(window.hljs);
        s.onerror = () => { hljsPromise = null; reject(new Error('hljs')); };
        document.head.appendChild(s);
      });
    }
    return hljsPromise;
  }

  function renderMarkdown(text) {
    if (!(window.marked && window.DOMPurify)) return escapeHtml(text).replace(/\n/g, '<br>');
    const html = window.marked.parse(text, { breaks: true, gfm: true });
    const clean = window.DOMPurify.sanitize(html, {
      FORBID_TAGS: ['img', 'style', 'form', 'input', 'button', 'iframe', 'video', 'audio', 'svg'],
      FORBID_ATTR: ['style'],
    });
    const tpl = document.createElement('template');
    tpl.innerHTML = clean;
    tpl.content.querySelectorAll('a').forEach((a) => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
    tpl.content.querySelectorAll('table').forEach((t) => {
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      t.replaceWith(wrap); wrap.appendChild(t);
    });
    tpl.content.querySelectorAll('pre > code').forEach((code) => {
      const pre = code.parentElement;
      const lang = ((code.className.match(/language-([\w+#-]+)/) || [])[1] || '').toLowerCase();
      const box = document.createElement('div');
      box.className = 'code';
      box.innerHTML = `<div class="code-head"><span>${escapeHtml(lang || 'kod')}</span><button type="button" class="code-copy">${icon('copy')}<span>Kopyala</span></button></div>`;
      pre.replaceWith(box); box.appendChild(pre);
    });
    return tpl.innerHTML;
  }

  function highlightIn(el) {
    const blocks = el.querySelectorAll('pre code:not(.hljs)');
    if (!blocks.length) return;
    loadHljs().then((hljs) => blocks.forEach((b) => { try { hljs.highlightElement(b); } catch (e) { /* yoksay */ } }))
      .catch(() => { /* vurgulama olmadan da okunur */ });
  }

  // ---------- scroll ----------
  const distanceFromBottom = () => els.scroller.scrollHeight - els.scroller.scrollTop - els.scroller.clientHeight;
  function scrollEnd(force) {
    if (force || distanceFromBottom() < 140) els.scroller.scrollTop = els.scroller.scrollHeight;
  }
  els.scroller.addEventListener('scroll', () => {
    els.toBottom.hidden = els.main.classList.contains('empty') || distanceFromBottom() < 200;
  }, { passive: true });
  els.toBottom.addEventListener('click', () => {
    els.scroller.scrollTo({ top: els.scroller.scrollHeight, behavior: 'smooth' });
  });
  // Mobil klavye açılınca mesaj kutusu görünür kalsın
  els.input.addEventListener('focus', () => {
    if (isMobile()) setTimeout(() => els.input.scrollIntoView({ block: 'nearest' }), 300);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      if (document.activeElement === els.input) scrollEnd(true);
    });
  }

  function setEmpty(empty) {
    els.main.classList.toggle('empty', empty);
    if (empty) els.toBottom.hidden = true;
    updateExportState();
  }

  // ---------- sidebar ----------
  function setDrawer(open) {
    els.sidebar.classList.toggle('open', open);
    els.backdrop.hidden = !open;
  }
  function setCollapsed(collapsed) {
    els.root.classList.toggle('sb-collapsed', collapsed);
    store('baun_sb', collapsed ? 'collapsed' : 'open');
  }
  $('open-sidebar').addEventListener('click', () => (isMobile() ? setDrawer(true) : setCollapsed(false)));
  $('collapse-btn').addEventListener('click', () => (isMobile() ? setDrawer(false) : setCollapsed(true)));
  els.backdrop.addEventListener('click', () => setDrawer(false));
  mobileMq.addEventListener('change', () => setDrawer(false));

  function groupLabel(ts) {
    if (!ts) return 'Daha eski';
    const day = 864e5;
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const t = start.getTime();
    if (ts >= t) return 'Bugün';
    if (ts >= t - day) return 'Dün';
    if (ts >= t - 7 * day) return 'Son 7 gün';
    if (ts >= t - 30 * day) return 'Son 30 gün';
    return 'Daha eski';
  }

  let editingId = null;     // yeniden adlandırılan sohbet
  let confirmingId = null;  // silme onayı bekleyen sohbet
  let focusHistoryAction = false; // yalnızca kullanıcı rename/sil'e bastığında odak taşı

  function renderHistory() {
    const q = els.search.value.trim().toLocaleLowerCase('tr');
    const list = [...sessions]
      .sort((a, b) => b.updated - a.updated)
      .filter((s) => !q || s.title.toLocaleLowerCase('tr').includes(q)
        || s.messages.some((m) => String(m.content).toLocaleLowerCase('tr').includes(q)));

    if (!list.length) {
      els.history.innerHTML = q
        ? `<div class="h-empty">${icon('search')}<span>“${escapeHtml(els.search.value.trim())}” için sonuç bulunamadı.</span></div>`
        : `<div class="h-empty">${icon('chat')}<span>Henüz sohbet yok.<br>Sorduğun sorular burada listelenir.</span></div>`;
      return;
    }
    let html = '';
    let lastGroup = '';
    for (const s of list) {
      const g = groupLabel(s.updated);
      if (g !== lastGroup) { html += `<div class="h-group">${g}</div>`; lastGroup = g; }
      const id = escapeHtml(s.id);
      const title = escapeHtml(s.title);
      const active = current && s.id === current.id ? ' active' : '';
      if (s.id === editingId) {
        html += `<div class="h-item${active}" data-id="${id}"><input class="h-rename" value="${title}" maxlength="80" aria-label="Sohbet adı"></div>`;
      } else if (s.id === confirmingId) {
        html += `<div class="h-item confirming" data-id="${id}"><div class="h-confirm"><span>Silinsin mi?</span><button class="yes" data-act="confirm-del">Sil</button><button class="no" data-act="cancel-del">Vazgeç</button></div></div>`;
      } else {
        html += `
          <div class="h-item${active}" data-id="${id}">
            <button class="h-open" title="${title}">${title}</button>
            <span class="h-acts">
              <button class="h-act" data-act="rename" aria-label="Yeniden adlandır: ${title}" title="Yeniden adlandır">${icon('pencil')}</button>
              <button class="h-act del" data-act="delete" aria-label="Sil: ${title}" title="Sil">${icon('trash')}</button>
            </span>
          </div>`;
      }
    }
    els.history.innerHTML = html;
    if (focusHistoryAction) {
      focusHistoryAction = false;
      const input = els.history.querySelector('.h-rename');
      if (input) { input.focus(); input.select(); }
      const yes = els.history.querySelector('[data-act="confirm-del"]');
      if (yes) yes.focus();
    }
  }
  els.search.addEventListener('input', () => { confirmingId = null; renderHistory(); });

  function finishRename(save, typed) {
    if (!editingId) return;
    const input = els.history.querySelector('.h-rename');
    const raw = typeof typed === 'string' ? typed : (input ? input.value : null);
    const s = sessions.find((x) => x.id === editingId);
    if (save && raw !== null && s) {
      const v = raw.trim().replace(/\s+/g, ' ').slice(0, 80);
      if (v && v !== s.title) {
        s.title = v; persist();
        if (current === s) { els.title.textContent = v; document.title = `${v} · BAÜN MYO Asistan`; }
      }
    }
    editingId = null;
    renderHistory();
  }

  els.history.addEventListener('click', (e) => {
    const item = e.target.closest('.h-item');
    if (!item || e.target.closest('.h-rename')) return;
    const id = item.dataset.id;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'rename') { confirmingId = null; editingId = id; focusHistoryAction = true; renderHistory(); return; }
    if (act === 'delete') { editingId = null; confirmingId = id; focusHistoryAction = true; renderHistory(); return; }
    if (act === 'cancel-del') { confirmingId = null; renderHistory(); return; }
    if (act === 'confirm-del') {
      confirmingId = null;
      if (current && current.id === id) newChat({ focus: false });
      sessions = sessions.filter((s) => s.id !== id);
      persist(); renderHistory();
      toast('Sohbet silindi');
      return;
    }
    if (e.target.closest('.h-open')) { openSession(id); setDrawer(false); }
  });
  els.history.addEventListener('keydown', (e) => {
    if (e.target.classList.contains('h-rename')) {
      if (e.key === 'Enter') { e.preventDefault(); finishRename(true); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finishRename(false); }
    } else if (e.key === 'Escape' && confirmingId) {
      e.stopPropagation(); confirmingId = null; renderHistory();
    }
  });
  els.history.addEventListener('focusout', (e) => {
    if (!e.target.classList.contains('h-rename') || !editingId) return;
    const id = editingId;
    const value = e.target.value; // liste yeniden çizilmeden önce yazılanı al
    // Önce tıklamanın hedefi işlensin, sonra ad kaydedilsin.
    setTimeout(() => { if (editingId === id) finishRename(true, value); }, 0);
  });

  let clearArmed = null;
  function resetClear() {
    clearTimeout(clearArmed); clearArmed = null;
    els.clear.classList.remove('confirm');
    els.clear.querySelector('span').textContent = 'Tüm geçmişi sil';
  }
  els.clear.addEventListener('click', () => {
    if (!sessions.length) { toast('Silinecek sohbet yok'); return; }
    if (!clearArmed) {
      els.clear.classList.add('confirm');
      els.clear.querySelector('span').textContent = `${sessions.length} sohbet silinsin mi? Tekrar bas`;
      clearArmed = setTimeout(resetClear, 4000);
      return;
    }
    resetClear();
    stopStreaming();
    sessions = []; persist(); newChat({ focus: false });
    toast('Tüm geçmiş silindi');
  });

  // ---------- mesajlar ----------
  function sourcesHtml(m) {
    if (m.role !== 'assistant' || m.error || !Array.isArray(m.sources)) return '';
    const official = m.sources.filter((s) => s.official && Array.isArray(s.links) && s.links.length);
    const team = m.sources.filter((s) => !s.official);
    let html = '';
    if (official.length) {
      const cards = [];
      const seen = new Set();
      official.forEach((s) => s.links.forEach((l) => {
        if (seen.has(l.url) || !/^https:\/\//.test(l.url)) return;
        seen.add(l.url);
        let host = l.url;
        try { const u = new URL(l.url); host = u.hostname.replace(/^www\./, '') + (u.pathname !== '/' ? u.pathname : ''); } catch (e) { /* yoksay */ }
        cards.push(`<a class="src" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(l.url)}"><b>${escapeHtml(l.name)}</b><small>${icon('link')}${escapeHtml(host)}</small></a>`);
      }));
      const dates = official.map((s) => s.checked).filter(Boolean).sort();
      const date = fmtDate(dates[0]);
      html += `<div class="sources"><div class="sources-head">${icon('shield')}Kaynaklar · resmî site</div><div class="src-grid">${cards.slice(0, 8).join('')}</div>`
        + `<div class="src-meta">${date ? `Bilgiler bu sayfalardan en son ${date} tarihinde kontrol edildi.` : 'Güncelleme tarihi bilinmiyor.'}</div></div>`;
    }
    if (team.length) {
      html += `<div class="src-note">${icon('info')}Bu bilgi proje ekibinin içeriğidir; resmî okul kaynağı değildir.</div>`;
    }
    if (!official.length && !team.length) {
      html += `<div class="src-note">${icon('info')}Bu yanıt okulun bilgi paketine dayanmıyor; resmî okul bilgisi değildir.</div>`;
    }
    return html;
  }

  const normUrl = (u) => String(u).replace(/[.,;:!?*_]+$/, '').replace(/\/+$/, '').toLowerCase();
  let knownHosts = null; // /api/health'ten: bilgi paketindeki bağlantıların alan adları

  // Bir bağlantı güvenilir mi? Bilgi paketindeki bir alan adına giden https bağlantısı olmalı
  // ve sunucunun "doğrulanmamış" listesinde olmamalı. mailto: bağlantıları serbest.
  function linkIsTrusted(href, bad) {
    let u;
    try { u = new URL(href, window.location.href); } catch (e) { return false; }
    if (u.protocol === 'mailto:') return true;
    if (u.protocol !== 'https:') return false;
    if (knownHosts && !knownHosts.has(u.hostname.toLowerCase())) return false;
    return !bad.has(normUrl(u.href)) && !bad.has(normUrl(href));
  }

  function markUnverified(root, urls) {
    const bad = new Set((Array.isArray(urls) ? urls : []).map(normUrl));
    root.querySelectorAll('a[href]').forEach((a) => {
      if (linkIsTrusted(a.getAttribute('href'), bad)) return;
      const span = document.createElement('span');
      span.className = 'unverified';
      span.title = 'Bu bağlantı okulun bilgi paketinde yok; doğruluğu kontrol edilmedi.';
      span.textContent = a.textContent;
      const tag = document.createElement('small');
      tag.textContent = ' (doğrulanmamış bağlantı)';
      span.appendChild(tag);
      a.replaceWith(span);
    });
  }

  function safeMessageEl(m, opts) {
    try { return messageEl(m, opts); } catch (e) {
      const div = document.createElement('div');
      div.className = 'msg assistant error';
      div.innerHTML = '<div class="body"><div class="bubble">Bu mesaj görüntülenemedi.</div></div>';
      return div;
    }
  }

  function lastAssistantIndex(list) {
    for (let i = list.length - 1; i >= 0; i--) if (list[i].role === 'assistant') return i;
    return -1;
  }

  function messageEl(m, { isLast = false } = {}) {
    const div = document.createElement('div');
    div.className = `msg ${m.role}${m.error ? ' error' : ''}`;
    if (m.role === 'user') {
      div.innerHTML = `<div class="bubble"></div><div class="tools"><button class="tool" data-tool="copy" aria-label="Mesajı kopyala">${icon('copy')}<span class="label-txt">Kopyala</span></button></div>`;
      div.querySelector('.bubble').textContent = m.content;
    } else {
      div.innerHTML = `<div class="av av-logo" aria-hidden="true"><img src="/static/myo-logo.jpg" alt=""></div><div class="body"><div class="bubble"></div><div class="src-slot"></div><div class="tools"></div></div>`;
      const bubbleEl = div.querySelector('.bubble');
      bubbleEl.innerHTML = renderMarkdown(m.content);
      markUnverified(bubbleEl, m.unverified);
      div.querySelector('.src-slot').innerHTML = sourcesHtml(m);
      const tools = [];
      if (!m.error && m.content) {
        tools.push(`<button class="tool" data-tool="copy" aria-label="Yanıtı kopyala">${icon('copy')}<span class="label-txt">Kopyala</span></button>`);
      }
      if (isLast) {
        tools.push(`<button class="tool" data-tool="regen" aria-label="Yanıtı yeniden oluştur">${icon('refresh')}<span class="label-txt">Yeniden oluştur</span></button>`);
      }
      if (!m.error && m.content) {
        tools.push('<span class="sep" aria-hidden="true"></span>');
        tools.push(`<button class="tool" data-tool="up" aria-label="Faydalı" title="Faydalı" aria-pressed="${m.feedback === 'up'}">${icon('thumb-up')}</button>`);
        tools.push(`<button class="tool" data-tool="down" aria-label="Faydasız" title="Faydasız" aria-pressed="${m.feedback === 'down'}">${icon('thumb-down')}</button>`);
      }
      div.querySelector('.tools').innerHTML = tools.join('');
      highlightIn(div);
    }
    div._msg = m;
    return div;
  }

  // Tek dinleyici: mesaj araçları ve kod kopyalama
  els.msgs.addEventListener('click', async (e) => {
    const codeBtn = e.target.closest('.code-copy');
    if (codeBtn) {
      const code = codeBtn.closest('.code').querySelector('pre');
      if (await copyText(code.innerText)) {
        codeBtn.innerHTML = `${icon('check')}<span>Kopyalandı</span>`;
        setTimeout(() => { codeBtn.innerHTML = `${icon('copy')}<span>Kopyala</span>`; }, 1500);
      }
      return;
    }
    const btn = e.target.closest('[data-tool]');
    if (!btn) return;
    const msgEl = btn.closest('.msg');
    const m = msgEl && msgEl._msg;
    if (!m) return;
    const tool = btn.dataset.tool;
    if (tool === 'copy') {
      if (await copyText(m.content)) {
        const span = btn.querySelector('span');
        btn.querySelector('use').setAttribute('href', '#i-check');
        if (span) span.textContent = 'Kopyalandı';
        setTimeout(() => { btn.querySelector('use').setAttribute('href', '#i-copy'); if (span) span.textContent = 'Kopyala'; }, 1500);
      } else toast('Kopyalanamadı');
    } else if (tool === 'regen') {
      regenerate();
    } else if (tool === 'up' || tool === 'down') {
      sendFeedback(m, tool, msgEl);
    }
  });

  async function sendFeedback(m, rating, msgEl) {
    if (m.feedback === rating) return;
    const previous = m.feedback;
    const paintThumbs = (v) => msgEl.querySelectorAll('[data-tool="up"],[data-tool="down"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === v)));
    const rollback = (msg) => { if (previous) m.feedback = previous; else delete m.feedback; persist(); paintThumbs(m.feedback); toast(msg); };
    m.feedback = rating;
    persist();
    paintThumbs(rating);
    const list = current ? current.messages : [];
    const idx = list.indexOf(m);
    const question = idx > 0 && list[idx - 1].role === 'user' ? list[idx - 1].content : '';
    try {
      const r = await fetch('/api/feedback', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating, question: question.slice(0, 2000), answer: m.content.slice(0, 8000) }),
      });
      if (r.ok) toast('Geri bildirimin için teşekkürler');
      else rollback(r.status === 429 ? 'Çok sık geri bildirim gönderildi, biraz sonra dene' : 'Geri bildirim kaydedilemedi');
    } catch (e) { rollback('Geri bildirim gönderilemedi'); }
  }

  function renderMessages() {
    els.msgs.innerHTML = '';
    const list = current ? current.messages : [];
    const lastA = lastAssistantIndex(list);
    const frag = document.createDocumentFragment();
    list.forEach((m, i) => frag.appendChild(safeMessageEl(m, { isLast: i === lastA && i === list.length - 1 })));
    els.msgs.appendChild(frag);
    setEmpty(list.length === 0);
    els.title.textContent = current ? current.title : 'BAÜN MYO Asistan';
    document.title = current ? `${current.title} · BAÜN MYO Asistan` : 'BAÜN MYO Asistan';
    if (list.length) scrollEnd(true); else els.scroller.scrollTop = 0;
  }

  function openSession(id) {
    if (controller) stopStreaming();
    current = sessions.find((s) => s.id === id) || null;
    renderMessages(); renderHistory();
  }

  function newChat({ focus = true } = {}) {
    if (controller) stopStreaming();
    current = null;
    renderMessages(); renderHistory();
    if (focus && !isMobile()) els.input.focus();
  }
  $('new-chat-btn').addEventListener('click', () => { newChat(); setDrawer(false); });

  // ---------- composer ----------
  function autosize() {
    els.input.style.height = 'auto';
    els.input.style.height = Math.min(els.input.scrollHeight, 200) + 'px';
  }
  function updateComposer() {
    const len = els.input.value.length;
    els.counter.hidden = len < MAX_LEN * 0.75;
    els.counter.textContent = `${len} / ${MAX_LEN}`;
    els.counter.classList.toggle('warn', len >= MAX_LEN);
    if (!controller) els.send.disabled = !els.input.value.trim();
  }
  els.input.addEventListener('input', () => { autosize(); updateComposer(); });
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      // Yanıt akarken Enter yanıtı kesmesin; durdurmak için yalnızca Durdur butonu.
      if (!controller) els.form.requestSubmit();
    }
  });
  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (controller) { stopStreaming(); return; }
    send(els.input.value);
  });
  $('starter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-q]');
    if (b && !controller) send(b.dataset.q);
  });

  function setBusy(busy) {
    els.send.classList.toggle('stop', busy);
    els.send.innerHTML = icon(busy ? 'stop' : 'up');
    els.send.setAttribute('aria-label', busy ? 'Yanıtı durdur' : 'Gönder');
    els.send.title = busy ? 'Yanıtı durdur' : 'Gönder';
    els.send.disabled = busy ? false : !els.input.value.trim();
  }
  function stopStreaming() { if (controller) controller.abort(); }

  function cleanHistory(messages) {
    // Hatalı yanıtları ve onlara ait soruları çıkar (art arda iki "user" olmasın).
    const out = [];
    messages.forEach((m, i) => {
      const next = messages[i + 1];
      if (m.error) return;
      if (m.role === 'user' && (!next || next.error)) return;
      out.push({ role: m.role, content: m.content.slice(0, 8000) }); // sunucu sınırı: 8000 karakter
    });
    // Sunucu en fazla 60 öğe kabul eder ve modele son 20'sini verir; uzun sohbetler bozulmasın.
    let tail = out.slice(-40);
    if (tail.length && tail[0].role === 'assistant') tail = tail.slice(1);
    return tail;
  }

  function regenerate() {
    if (controller || !current) return;
    const list = current.messages;
    const last = list[list.length - 1];
    if (!last || last.role !== 'assistant') return;
    const userMsg = list[list.length - 2];
    if (!userMsg || userMsg.role !== 'user') return;
    list.pop();     // eski yanıt
    list.pop();     // soru tekrar eklenecek
    const lastEl = els.msgs.lastElementChild;
    if (lastEl) lastEl.remove();
    const userEl = els.msgs.lastElementChild;
    if (userEl) userEl.remove();
    send(userMsg.content);
  }

  async function send(raw) {
    const text = (raw || '').trim().slice(0, MAX_LEN);
    if (!text || controller) return;

    if (!current) {
      current = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        title: text.length > 60 ? text.slice(0, 59) + '…' : text,
        updated: Date.now(),
        messages: [],
      };
      sessions.push(current);
    }
    const session = current;
    const history = cleanHistory(session.messages);

    // Önceki son yanıttaki "Yeniden oluştur" butonu artık geçersiz
    els.msgs.querySelectorAll('[data-tool="regen"]').forEach((b) => b.remove());

    const userMsg = { role: 'user', content: text };
    session.messages.push(userMsg);
    session.updated = Date.now();
    setEmpty(false);
    els.title.textContent = session.title;
    document.title = `${session.title} · BAÜN MYO Asistan`;
    els.msgs.appendChild(messageEl(userMsg));
    els.input.value = ''; autosize(); updateComposer();
    persist(); renderHistory();
    scrollEnd(true);

    const aDiv = document.createElement('div');
    aDiv.className = 'msg assistant streaming';
    aDiv.innerHTML = `<div class="av av-logo" aria-hidden="true"><img src="/static/myo-logo.jpg" alt=""></div><div class="body"><div class="bubble"><span class="thinking"><span class="shimmer">Yanıt hazırlanıyor…</span></span></div></div>`;
    const bubble = aDiv.querySelector('.bubble');
    els.msgs.appendChild(aDiv);
    scrollEnd(true);

    controller = new AbortController();
    setBusy(true);
    let answer = '';
    let sources = null;
    let unverified = [];
    let error = null;
    let aborted = false;
    let sawDone = false;
    let frame = 0;
    const paint = () => {
      frame = 0;
      if (current === session) { bubble.innerHTML = renderMarkdown(answer); scrollEnd(); }
    };

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, history }),
        signal: controller.signal,
      });
      if (res.status === 429) {
        const d = await res.json().catch(() => ({}));
        throw new Error(typeof d.detail === 'string' && d.detail.startsWith('Günlük')
          ? 'Bugünlük soru sınırına ulaşıldı. Yarın tekrar dene.'
          : 'Çok fazla soru gönderildi. Lütfen bir dakika bekleyip tekrar dene.');
      }
      if (res.status === 422) throw new Error('Mesaj işlenemedi. Lütfen daha kısa bir mesajla tekrar dene.');
      if (!res.ok || !res.body) throw new Error('Asistana şu an ulaşılamıyor. Biraz sonra tekrar dene.');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let done = false;
      while (!done) {
        const { value, done: end } = await reader.read();
        if (end) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const evt = buf.slice(0, idx); buf = buf.slice(idx + 2);
          const line = evt.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          const payload = line.slice(6);
          if (payload === '[DONE]') { done = true; sawDone = true; break; }
          let obj;
          try { obj = JSON.parse(payload); } catch (e) { continue; }
          if (obj.error) { error = obj.error; continue; }
          if (Array.isArray(obj.sources)) {
            sources = obj.sources;
            if (Array.isArray(obj.unverified)) unverified = obj.unverified;
            continue;
          }
          if (obj.t) { answer += obj.t; if (!frame) frame = requestAnimationFrame(paint); }
        }
      }
    } catch (e) {
      if (e.name === 'AbortError') aborted = true;
      else error = navigator.onLine ? (e.message || 'Bağlantı hatası oluştu.') : 'İnternet bağlantın yok gibi görünüyor.';
    } finally {
      if (!sawDone && !aborted && !error) error = 'Bağlantı yarıda kesildi.';
      if (frame) cancelAnimationFrame(frame);
      controller = null;
      setBusy(false);
    }

    let final;
    if (answer) {
      final = { role: 'assistant', content: answer.trim() };
      if (error) final.content += `\n\n_(Yanıt yarıda kesildi: ${error})_`;
      else if (aborted) final.content += '\n\n_(Yanıt durduruldu.)_';
      if (sources && !error && !aborted) final.sources = sources;
      if (unverified.length) final.unverified = unverified;
    } else if (error) {
      final = { role: 'assistant', content: `⚠️ ${error}`, error: true };
    } else {
      final = { role: 'assistant', content: '_(Yanıt durduruldu.)_', error: true };
    }
    session.messages.push(final);
    session.updated = Date.now();
    persist();
    els.announcer.textContent = final.error ? final.content : 'Yanıt hazır: ' + final.content.slice(0, 300);
    if (current === session) {
      aDiv.replaceWith(messageEl(final, { isLast: true }));
      scrollEnd();
      if (!isMobile()) els.input.focus();
    }
  }

  // ---------- ayarlar: tema, yazı boyutu, dışa aktarma ----------
  function setMenu(open) {
    els.settings.hidden = !open;
    els.settingsBtn.setAttribute('aria-expanded', String(open));
    if (open) (els.settings.querySelector('[aria-checked="true"]') || els.settings.querySelector('button')).focus();
  }
  els.settingsBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(els.settings.hidden); });
  document.addEventListener('click', (e) => {
    if (!els.settings.hidden && !e.target.closest('.menu-wrap')) setMenu(false);
  });
  els.settings.parentElement.addEventListener('focusout', (e) => {
    if (!els.settings.hidden && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(false);
  });

  function themePref() { const t = read('baun_theme'); return t === 'light' || t === 'dark' ? t : 'system'; }
  function applyTheme(pref) {
    if (pref === 'system') { delete els.root.dataset.theme; store('baun_theme', 'system'); } else { els.root.dataset.theme = pref; store('baun_theme', pref); }
    paintSeg('theme-seg', 'themeOpt', pref);
  }
  function fontPref() { const f = read('baun_font'); return f === 'sm' || f === 'lg' ? f : 'md'; }
  function applyFont(pref) {
    if (pref === 'md') delete els.root.dataset.font; else els.root.dataset.font = pref;
    store('baun_font', pref);
    paintSeg('font-seg', 'fontOpt', pref);
  }
  function paintSeg(id, key, value) {
    $(id).querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset[key] === value)));
  }
  $('theme-seg').addEventListener('click', (e) => { const b = e.target.closest('[data-theme-opt]'); if (b) applyTheme(b.dataset.themeOpt); });
  $('font-seg').addEventListener('click', (e) => { const b = e.target.closest('[data-font-opt]'); if (b) applyFont(b.dataset.fontOpt); });
  darkMq.addEventListener('change', () => paintSeg('theme-seg', 'themeOpt', themePref()));

  function fxPref() { return read('baun_fx') === 'off' ? 'off' : 'on'; }
  $('fx-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-fx-opt]');
    if (!b) return;
    const v = b.dataset.fxOpt;
    store('baun_fx', v);
    paintSeg('fx-seg', 'fxOpt', v);
    if (window.BG3D) window.BG3D.setEnabled(v === 'on');
  });

  function updateExportState() {
    const has = !!(current && current.messages.length);
    els.settings.querySelectorAll('[data-export]').forEach((b) => { b.disabled = !has; });
    els.exportNote.hidden = has;
  }

  function exportChat(kind) {
    if (!current || !current.messages.length) return;
    const date = new Date().toLocaleString('tr-TR');
    const md = kind === 'md';
    const lines = [md ? `# ${current.title}` : current.title, '', `BAÜN MYO Asistan · dışa aktarma: ${date}`, ''];
    current.messages.filter((m) => !m.error).forEach((m) => {
      const who = m.role === 'user' ? 'Sen' : 'Asistan';
      lines.push(md ? `### ${who}` : `--- ${who} ---`, '', m.content, '');
      if (m.role === 'assistant' && Array.isArray(m.sources)) {
        const links = m.sources.flatMap((s) => (s.links || [])
          .filter((l) => /^https:\/\//.test(l.url))
          .map((l) => (md ? `- [${l.name.replace(/([\[\]\\])/g, '\\$1')}](<${l.url}>)` : `- ${l.name}: ${l.url}`)));
        if (links.length) lines.push(md ? '**Kaynaklar:**' : 'Kaynaklar:', ...links, '');
      }
    });
    lines.push('', 'Not: Yapay zekâ hata yapabilir. Önemli bilgileri https://balikesirmyo.balikesir.edu.tr/ adresinden doğrulayın.');
    const blob = new Blob([lines.join('\n')], { type: md ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8' });
    const name = (current.title.toLocaleLowerCase('tr').replace(/[^a-z0-9çğıöşü]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'sohbet') + (md ? '.md' : '.txt');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setMenu(false);
    toast('Sohbet indirildi');
  }
  els.settings.addEventListener('click', (e) => { const b = e.target.closest('[data-export]'); if (b && !b.disabled) exportChat(b.dataset.export); });

  // ---------- klavye kısayolları ----------
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!els.settings.hidden) { setMenu(false); els.settingsBtn.focus(); return; }
      setDrawer(false);
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); newChat(); }
  });

  // ---------- durum ----------
  async function checkHealth() {
    try {
      const r = await fetch('/api/health');
      if (!r.ok) throw new Error();
      const h = await r.json();
      els.status.className = 'pill ' + (h.key_configured ? 'ok' : 'warn');
      els.statusText.textContent = h.key_configured ? 'Çevrimiçi' : 'Yapılandırılmamış';
      els.status.title = h.key_configured ? 'Asistan çalışıyor ve yapay zekâ servisine bağlı.' : 'Sunucuda yapay zekâ anahtarı tanımlı değil; yanıt verilemez.';
      knowledgeDate = fmtDate(h.knowledge_checked);
      if (Array.isArray(h.link_hosts) && h.link_hosts.length) {
        knownHosts = new Set(h.link_hosts.map((x) => String(x).toLowerCase()));
        // Sayfa açılırken çizilmiş eski yanıtlardaki bağlantıları da denetle
        els.msgs.querySelectorAll('.msg.assistant').forEach((el) => {
          const b = el.querySelector('.bubble');
          if (b && el._msg) markUnverified(b, el._msg.unverified);
        });
      }
    } catch (e) {
      els.status.className = 'pill err';
      els.statusText.textContent = 'Çevrimdışı';
      els.status.title = 'Asistan sunucusuna ulaşılamıyor.';
    }
    els.dataText.textContent = knowledgeDate || 'Güncelleme tarihi bilinmiyor';
    els.dataStatus.title = knowledgeDate
      ? `Okul bilgileri resmî siteden en son ${knowledgeDate} tarihinde kontrol edildi.`
      : 'Okul bilgilerinin son kontrol tarihi bilinmiyor.';
    els.eyebrow.textContent = knowledgeDate ? 'Okulun resmî sitesinden derlendi' : 'Okulun resmî sitesinden derlenen bilgilerle';
    if (knowledgeDate) {
      const d = document.createElement('span');
      d.className = 'eb-date';
      d.textContent = ` · son kontrol ${knowledgeDate}`;
      els.eyebrow.appendChild(d);
    }
  }
  window.addEventListener('online', checkHealth);
  window.addEventListener('offline', () => {
    els.status.className = 'pill err';
    els.statusText.textContent = 'Çevrimdışı';
  });

  paintSeg('theme-seg', 'themeOpt', themePref());
  paintSeg('font-seg', 'fontOpt', fontPref());
  paintSeg('fx-seg', 'fxOpt', fxPref());
  renderHistory();
  renderMessages();
  checkHealth();
  if (!isMobile()) els.input.focus();
})();
