// The deck window's page: the shared view over this window's own preload.
import {createPort} from './port.js'
import {createDeckView} from './view.js'
import {CONTROLS} from './controls.js'
import {installTooltips} from '../tooltip.js'

const port=createPort({call:(op,arg)=>window.stage.deck(op,arg),listen:fn=>window.stage.deckEvents(fn)})
// The app's theme: the window's own state has it first, live state follows.
port.on(({live,window:state})=>{
  const theme=live?.theme || state?.theme
  if(theme) document.documentElement.dataset.theme=theme
})
// A file dropped beside the squares would otherwise open in this window.
for(const type of ['dragover','drop']) addEventListener(type,e=>{
  if(e.defaultPrevented) return
  e.preventDefault()
  if(e.dataTransfer) e.dataTransfer.dropEffect='none'
})
installTooltips()
await port.ready
createDeckView({root:document.getElementById('deck'),host:'window',port,controls:CONTROLS})
