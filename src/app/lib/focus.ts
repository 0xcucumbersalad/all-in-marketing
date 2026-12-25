/**
 * Call after something that may have removed the focused element, such as a
 * deleted post or another page. The browser would then start the keyboard over
 * at the very top. Waits for dialogs to hand the focus back first.
 */
export const rescueFocus = () =>
  void setTimeout(() => {
    if (document.activeElement && document.activeElement !== document.body) return
    document.getElementById('main')?.focus({ preventScroll: true })
  }, 100)
