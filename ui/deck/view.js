// The deck itself, drawn the same way in the deck window, Settings and the
// docked column. port: ui/deck/port.js. controls: actions.js list.
//   host: 'window' | 'setup' | 'column'
export function createDeckView({root,host,port,controls=[],onselect=()=>{}}){
  return {
    // Shows a square as selected (Settings), or null.
    select(){},
    // The open tab's id, and an empty square the library should fill.
    get tab(){ return port.state.deck?.tabs[0]?.id ?? null },
    destroy(){ root.replaceChildren() },
  }
}
