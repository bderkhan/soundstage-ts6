// What a deck view talks to. The same object shape in the app page (Settings,
// docked column) and in the deck window; the preloads differ, not the calls.
//   createPort({call:(op,arg)=>Promise, listen:fn=>void})
export function createPort({call,listen}){
  // keys: hotkeys.mjs deckView(), {on, state, keys:{<id>:{state,error?}}}
  const state={deck:null,lib:{},live:null,window:{mode:'closed',pinned:false},keys:null}
  const watchers=new Set()
  function take(value){
    const changed={}
    for(const key of ['deck','lib','live','window','keys']){
      if(!Object.hasOwn(value,key)) continue
      // A reply to 'state' may arrive after a newer broadcast.
      if(key==='deck' && state.deck && value.deck && value.deck.rev<state.deck.rev) continue
      state[key]=value[key]; changed[key]=true
    }
    if(Object.keys(changed).length) for(const fn of [...watchers]) { try { fn(state,changed) } catch(err){ console.error('Deck view',err) } }
  }
  listen(value=>{ if(value && !value.ask) take(value) })
  const ready=call('state').then(r=>{ if(r?.value) take(r.value); return state })
  return {
    ready,
    get state(){ return state },
    // A sound's or square's key now: 'active', 'waiting' (no server yet), 'confirm'
    // (Wayland: the desktop asks, or is about to), 'refused', 'error', 'off' ...
    keyState(id){ const k=state.keys, own=k?.keys[/^[0-9a-f]{16}$/.test(id) ? 's'+id.slice(0,14) : id]; return own ?? {state:k?.state ?? 'waiting'} },
    // fn(state, {deck?,lib?,live?,window?,keys?}); returns an unsubscribe function.
    on(fn){ watchers.add(fn); return ()=>watchers.delete(fn) },
    do:(op,arg={})=>call('do',{...arg,op}),
    // cut: the press ended without letting go (another window took over).
    press:(pad,down,cut=false)=>call('press',{pad,down,cut}),
    strip:action=>call('press',{action}),
    preview:sound=>call('preview',{sound}),
    level:levels=>call('level',levels),
    window:(to,arg={})=>call('window',{...arg,to}),
    open:(to,arg={})=>call('open',{...arg,to}),
    import:cell=>call('import',cell),
    drop:cell=>call('drop',cell),
    art:(sound,from,ref)=>call('art',{sound,from,ref}),
    read:ref=>call('read',{ref}),
    locate:sound=>call('locate',{sound}),
    conflict:(bind,except)=>call('conflict',{bind,except}).then(r=>r?.value ?? null),
    // A key recorder is open: global keys pause.
    recording:on=>call('recording',{on:!!on}),
    delete:sound=>call('delete',{sound}),
  }
}
