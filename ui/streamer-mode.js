// Streamer-Safe Mode contract (skeleton; the Streamer Mode lane implements
// arming, settings and main-process protection behind this same API).
//
// Rule for every lane: a DOM node that shows an address, UID, IP, invite,
// password, DM text, AI key or remote image carries
//   data-sensitive="<category …>"
// with categories: address uid ip invite password dm ai-key banner.
// ui/streamer-mode.css redacts tagged nodes only while
// <html data-streamer-mode="1"> and, per category, data-sm-<category>="1"
// ('password' is always hidden while armed). Titles, aria-labels, toasts and
// tooltips go through streamer.text(); confirmations never echo values.
//
// Default (this skeleton): never armed, nothing redacted, nothing stored,
// no IPC. text() returns the value unchanged; onchange() listeners are kept
// and called only when apply() changes the state.
export const CATEGORIES=Object.freeze(['address','uid','ip','invite','password','dm','ai-key','banner'])
// data-sm-<category> as a dataset key: 'ai-key' -> 'smAiKey'.
const key=cat=>'sm'+cat.split('-').map(part=>part[0].toUpperCase()+part.slice(1)).join('')
let view={armed:false,hide:new Set()}
const listeners=new Set()

export const streamer=Object.freeze({
  get armed(){ return view.armed },
  // Whether this category is hidden right now ('password' whenever armed).
  hidden(cat){ return view.armed && (cat==='password' || view.hide.has(cat)) },
  // A title/aria-label/toast/tooltip value: the placeholder while hidden.
  text(cat,value,placeholder='Hidden'){ return streamer.hidden(cat) ? placeholder : value },
  // fn({armed, hide:[…]}) after each change; returns an unsubscribe function.
  onchange(fn){
    if(typeof fn!=='function') return ()=>{}
    listeners.add(fn)
    return ()=>{listeners.delete(fn)}
  },
  // Copying stays allowed while armed (the clipboard is not on screen); the
  // confirmation must not echo the copied value.
  allowCopy(cat){ return CATEGORIES.includes(cat) },
  // State from main (streamer-event) or tests: {armed, hide:[categories]}.
  apply(next){
    const armed=next?.armed===true
    const hide=new Set(armed && Array.isArray(next.hide) ? next.hide.filter(cat=>CATEGORIES.includes(cat)) : [])
    if(armed===view.armed && hide.size===view.hide.size && [...hide].every(cat=>view.hide.has(cat))) return
    view={armed,hide}
    const root=document.documentElement.dataset
    if(armed) root.streamerMode='1'; else delete root.streamerMode
    for(const cat of CATEGORIES){
      if(hide.has(cat)) root[key(cat)]='1'; else delete root[key(cat)]
    }
    const snapshot={armed,hide:[...hide]}
    for(const fn of [...listeners]){
      try { fn(snapshot) } catch { /* a listener never blocks redaction */ }
    }
  },
})
