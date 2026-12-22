// The deck window's page: the shared view over this window's own preload.
import {createPort} from './port.js'
import {createDeckView} from './view.js'

const port=createPort({call:(op,arg)=>window.stage.deck(op,arg),listen:fn=>window.stage.deckEvents(fn)})
port.on(({live})=>{ if(live?.theme) document.documentElement.dataset.theme=live.theme })
await port.ready
createDeckView({root:document.getElementById('deck'),host:'window',port})
