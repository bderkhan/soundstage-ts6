const {contextBridge, ipcRenderer} = require('electron')
// Overlay window only: receives the roster/view push (read only) and can
// report whether it has content, drag phases and Lock. Nothing else: no
// server actions, files, identity, capture or links.
const DRAG = ['drag-start', 'drag-move', 'drag-end']
if (process.isMainFrame && location.protocol === 'file:' && location.pathname.endsWith('/ui/overlay.html')) {
  let listening = false
  contextBridge.exposeInMainWorld('overlay', {
    listen: fn => {
      if (listening || typeof fn !== 'function') return
      listening = true
      ipcRenderer.on('overlay', (_, kind, value) => fn(kind, value))
    },
    content: shown => ipcRenderer.send('overlay-ui', 'content', shown === true),
    drag: phase => { if (DRAG.includes(phase)) ipcRenderer.send('overlay-ui', phase) },
    lock: () => ipcRenderer.send('overlay-ui', 'lock'),
  })
}
