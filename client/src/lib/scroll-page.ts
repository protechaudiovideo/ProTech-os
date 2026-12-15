// Keep page scrolling on the document so Safari can extend content beneath its controls.
export function scrollPageTop(behavior: ScrollBehavior = 'auto') {
  window.scrollTo({ top: 0, left: 0, behavior });
}
