/**
 * Synchronous pre-paint theme initializer loaded before stylesheets to prevent wrong-theme flash.
 * Reads 'krik-theme' from localStorage (default 'dark') and sets html[data-theme] and theme-color.
 */
(function initTheme() {
  var pref = 'dark';
  try {
    var stored = window.localStorage.getItem('krik-theme');
    if (stored === 'light' || stored === 'dark' || stored === 'system') {
      pref = stored;
    }
  } catch {
    // Storage access can throw in restricted contexts; fall back to dark default.
  }

  var resolved = pref;
  if (pref === 'system') {
    var prefersLight =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: light)').matches;
    resolved = prefersLight ? 'light' : 'dark';
  }

  document.documentElement.setAttribute('data-theme', resolved);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', resolved === 'light' ? '#F3F6FB' : '#070D1A');
  }
})();
