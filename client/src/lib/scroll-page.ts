/** The phone shell owns page scrolling. Desktop and standalone client pages use the window. */
export function scrollPageTop(behavior: ScrollBehavior = 'auto') {
  const scroller = document.querySelector<HTMLElement>('[data-shell-scroll]') ?? window;
  scroller.scrollTo({ top: 0, left: 0, behavior });
}
