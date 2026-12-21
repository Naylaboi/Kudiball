/* KudiBall premium theme — companion script. Load in <head>, right after theme.css. */
(function () {
  var file = (location.pathname.split('/').pop() || 'index.html').replace('.html', '') || 'index';
  document.documentElement.setAttribute('data-page', file);

  var ICON = {
    home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5 10v9a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1v-9"/>',
    ticket: '<path d="M3 9V7a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v2a3 3 0 0 0 0 6v2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-2a3 3 0 0 0 0-6z"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 5-6 8-6s6.5 2 8 6"/>'
  };
  function svg(name) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>';
  }

  /* ---- Toasts instead of alert() ---- */
  var box = null, shown = [];
  function container() {
    if (!box) {
      box = document.createElement('div');
      box.id = 'kb-toasts';
      box.setAttribute('role', 'status');
      box.setAttribute('aria-live', 'polite');
      document.body.appendChild(box);
    }
    return box;
  }
  function toast(msg) {
    if (!document.body) { document.addEventListener('DOMContentLoaded', function () { toast(msg); }); return; }
    var lines = String(msg).split('\n');
    var el = document.createElement('div');
    el.className = 'kb-toast';
    var title = document.createElement('strong');
    title.textContent = lines[0];
    el.appendChild(title);
    var rest = lines.slice(1).join('\n').trim();
    if (rest) el.appendChild(document.createTextNode(rest));
    container().appendChild(el);
    var rec = { msg: String(msg), el: el };
    shown.push(rec);
    function close() {
      if (!el.parentNode) return;
      el.classList.add('out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 200);
      shown = shown.filter(function (r) { return r !== rec; });
    }
    el.addEventListener('click', close);
    setTimeout(close, Math.min(9000, 3500 + String(msg).length * 35));
  }
  window.alert = toast;

  /* If a page redirects right after a message (e.g. signup), show it on the next page. */
  window.addEventListener('pagehide', function () {
    if (shown.length) {
      try { sessionStorage.setItem('kb_toast', JSON.stringify({ m: shown[shown.length - 1].msg, t: Date.now() })); } catch (e) {}
    }
  });

  document.addEventListener('DOMContentLoaded', function () {
    var meta = document.createElement('meta');
    meta.name = 'theme-color'; meta.content = '#070a08';
    document.head.appendChild(meta);

    try {
      var p = JSON.parse(sessionStorage.getItem('kb_toast') || 'null');
      sessionStorage.removeItem('kb_toast');
      if (p && Date.now() - p.t < 6000) toast(p.m);
    } catch (e) {}

    /* Bottom nav: emoji -> line icons */
    var map = { 'dashboard.html': 'home', 'bets.html': 'ticket', 'me.html': 'user' };
    document.querySelectorAll('.bottom-nav a').forEach(function (a) {
      var name = map[a.getAttribute('href')];
      var s = a.querySelector('span');
      if (name && s) s.innerHTML = svg(name);
    });

    /* Floating bet-slip button */
    var fab = document.getElementById('slipFab');
    if (fab) {
      Array.prototype.slice.call(fab.childNodes).forEach(function (n) {
        if (n.nodeType === 3) fab.removeChild(n);
      });
      fab.insertAdjacentHTML('afterbegin', svg('ticket'));
    }
  });
})();
