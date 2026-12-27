/**
 * Synchronous pre-paint theme initializer loaded before stylesheets to prevent wrong-theme flash.
 * Reads 'krik-theme' from localStorage (default 'light') and sets html[data-theme] and theme-color.
 */
(function initTheme() {
  var pref = 'light';
  try {
    var stored = window.localStorage.getItem('krik-theme');
    if (stored === 'light' || stored === 'dark' || stored === 'system') {
      pref = stored;
    }
  } catch {
    // Storage access can throw in restricted contexts; fall back to light Scorebook default.
  }

  var resolved = pref;
  if (pref === 'system') {
    var prefersDark =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    resolved = prefersDark ? 'dark' : 'light';
  }

  document.documentElement.setAttribute('data-theme', resolved);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', resolved === 'dark' ? '#14110E' : '#F4EEE1');
  }
})();
