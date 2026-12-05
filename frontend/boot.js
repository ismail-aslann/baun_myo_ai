// Sayfa çizilmeden önce tema/yazı boyutu/kenar çubuğu tercihlerini uygular (renk yanıp sönmesini önler).
try {
  var d = document.documentElement;
  var t = localStorage.getItem('baun_theme'); if (t === 'light' || t === 'dark') d.dataset.theme = t;
  var f = localStorage.getItem('baun_font'); if (f === 'sm' || f === 'lg') d.dataset.font = f;
  if (localStorage.getItem('baun_sb') === 'collapsed') d.classList.add('sb-collapsed');
} catch (e) { /* depolama kapalı olabilir */ }
