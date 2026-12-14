// Classic script in <head>: it runs before the body is parsed, and its
// observer runs before the browser can render the parsed footer, so a pop-out
// opened as ?pin=off (Wayland, see detached.mjs) never paints an enabled pin.
// The main process applies the same state again after loading.
if (new URLSearchParams(location.search).get('pin') === 'off') {
  const observer = new MutationObserver(() => {
    const pin = document.querySelector('footer [data-command=pin]')
    if (!pin) return
    observer.disconnect()
    pin.disabled = true
    pin.title = 'Use your desktop window menu to keep on top on Wayland'
    pin.removeAttribute('aria-keyshortcuts')
  })
  observer.observe(document, { childList: true, subtree: true })
}
