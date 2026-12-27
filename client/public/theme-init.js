// Applies the saved light/dark choice before the app paints (no flash). Kept as a file so the
// Content-Security-Policy can forbid inline scripts.
(function () {
  // Check the device before the first paint. A Split View iPad can be as narrow as an iPhone.
  // The native workspace supplies real WebKit insets and manages its own status icons.
  // Keep the installed Safari app's extra clearance and tint out of this layout.
  if (/\bProTechOS-iPhone\//.test(navigator.userAgent)) {
    document.documentElement.setAttribute('data-native-iphone', '');
    // An unsupported transparency query also fails when negated in WebKit.
    var solid = window.matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more)');
    var updateSurface = function () { document.documentElement.toggleAttribute('data-system-solid', solid.matches); };
    updateSurface();
    solid.addEventListener('change', updateSurface);
  } else if (/\biPhone\b/.test(navigator.userAgent) &&
      (navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches)) {
    document.documentElement.setAttribute('data-iphone-app', '');
  }
  try {
    var choice = localStorage.getItem('protech-theme') || 'system';
    var dark = choice === 'dark' || (choice === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
  } catch (e) {}
})();
