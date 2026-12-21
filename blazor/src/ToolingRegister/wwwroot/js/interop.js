// Small browser helpers for the Blazor pages. No framework.
(() => {
  const isTyping = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

  // Keyboard: N opens "Add tool" (if the sidebar shows it), / focuses the page search.
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(document.activeElement) || document.querySelector('.modal-backdrop')) return;
    if (e.key === '/') {
      const s = document.querySelector('.search input');
      if (s) { e.preventDefault(); s.focus(); s.select(); }
    } else if (e.key.toLowerCase() === 'n') {
      const add = document.getElementById('btnAdd');
      if (add) { e.preventDefault(); add.click(); }
    }
  });

  window.tr = {
    theme: () => document.documentElement.dataset.theme || 'light',
    toggleTheme: () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('theme', next); } catch (e) { /* private mode */ }
      return next;
    },
    scrollTo: (id) => { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
    focus: (selector) => { const el = document.querySelector(selector); if (el) { el.focus(); if (el.select) el.select(); } },
    confirm: (msg) => window.confirm(msg),
    download: (url) => { const a = document.createElement('a'); a.href = url; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); },
  };
})();
