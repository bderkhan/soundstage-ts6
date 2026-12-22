// The app page's side of the deck: answers the hub (deck-hub.mjs) and sends
// live state. Playing and pressing are in actions.js, pictures in art.js.
import {remake} from './art.js'

// Slot keys from before the deck (soundstage.keybinds.v1, sb1..sb24). Read
// only: an older version still finds them there.
function slotKeys(){
  try {
    const saved=JSON.parse(localStorage.getItem('soundstage.keybinds.v1') ?? 'null')
    const binds=Object.fromEntries(Object.entries(saved?.binds ?? {}).filter(([a,b])=>/^sb([1-9]|1\d|2[0-4])$/.test(a) && b?.global).map(([a,b])=>[a,b.global]))
    return {global:saved?.global===true,binds}
  } catch { return {global:false,binds:{}} }
}

export function mountDeck({api,actions,open}){
  const kinds={
    press:arg=>actions.press(arg),
    strip:({action})=>actions.strip(action),
    preview:({sound})=>actions.preview(sound),
    level:levels=>actions.level(levels),
    analyse:({sounds})=>actions.analyse(sounds),
    remake:arg=>remake(arg),
    release:arg=>{ actions.release(arg?.forced===true); return {value:true} },
    open:arg=>{ open(arg); return {value:true} },
  }
  api.deckEvents(async value=>{
    const ask=value?.ask
    if(!ask) return
    let reply
    try { reply=Object.hasOwn(kinds,ask.kind) ? await kinds[ask.kind](ask.arg) : {error:'Unavailable'} }
    catch(err){ console.error('Deck',ask.kind,err); reply={error:'Something went wrong. Try again.'} }
    void api.deck('answer',{req:ask.req,value:reply ?? {value:true}})
  })
  // The deck window has no settings of its own: it follows the app's theme.
  const send=()=>void api.deck('live',{...actions.live(),theme:document.documentElement.dataset.theme ?? ''})
  new MutationObserver(send).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']})
  actions.on(send)
  send()
  void api.deck('migrate',slotKeys())
  return {update:()=>actions.update()}
}
