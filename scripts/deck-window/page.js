// Test page for the deck window: the real port and preload, plain squares. It does what the
// contract asks of a view: press on pointerdown, Esc closes, the bar drags the window.
import {createPort} from './port.js'
const port = createPort({call: (op, arg) => window.stage.deck(op, arg), listen: fn => window.stage.deckEvents(fn)})
await port.ready
const css = document.createElement('style')
const root = document.getElementById('deck')
document.body.style.cssText = 'margin:0;background:var(--oa-s0);overflow:hidden'
root.style.cssText = 'height:100vh;display:flex;flex-direction:column'
const bar = document.createElement('div')
bar.id = 'bar'; bar.style.cssText = 'height:44px;flex:none;-webkit-app-region:drag'
const grid = document.createElement('div')
root.append(bar, grid)
const pads = []
function draw() {
  const {deck, window: w} = port.state, k = w.k ?? 96, g = k < 72 ? 6 : 8
  grid.style.cssText = `display:grid;gap:${g}px;padding:0 12px 12px;grid-template-columns:repeat(${deck.grid.cols},${k}px);grid-auto-rows:${k}px;overflow:auto;flex:1;align-content:start`
  if (grid.childElementCount === deck.grid.cols * deck.grid.rows) return
  grid.replaceChildren(...Array.from({length: deck.grid.cols * deck.grid.rows}, (_, i) => {
    const b = document.createElement('button')
    b.id = 'b' + i; b.textContent = i; b.style.cssText = 'background:#345;color:#fff;border:0;border-radius:10px'
    const pad = deck.tabs[0].pads[i]?.id
    b.onpointerdown = e => { if (pad && e.button === 0) { b.setPointerCapture(e.pointerId); void port.press(pad, true) } }
    b.onpointerup = () => { if (pad) void port.press(pad, false) }
    return b
  }))
}
draw()
port.on(draw)
window.port = port
window.seen = []
addEventListener('keydown', e => { window.seen.push(e.code); if (e.code === 'Escape' && !e.repeat && port.state.window.mode === 'popup') void port.window('closed') })
