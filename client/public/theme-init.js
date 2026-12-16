// Applies the saved light/dark choice before the app paints (no flash). Kept as a file so the
// Content-Security-Policy can forbid inline scripts.
(function () {
  try {
    var choice = localStorage.getItem('protech-theme') || 'system';
    var dark = choice === 'dark' || (choice === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
  } catch (e) {}
})();
