// Sound Deck store: the only writer of <userData>/soundboard/deck.json.
// deck-hub.mjs calls it for every view and broadcasts what on() reports.
export function installDeck({userData,soundboard}) {
  const listeners=new Set()
  const empty={v:2,rev:0,grid:{cols:5,rows:3},popup:{closeAfterPlay:true,key:null},soundKeys:false,tabs:[],sounds:{}}
  return {
    async state() { return structuredClone(empty) },
    // One edit {op,...}: {value:{rev}} or {error}.
    async edit() { return {error:'Unavailable'} },
    // Sounds into the next empty squares: {value:{added:[{sound,pad}],outOfSight}}.
    async place() { return {error:'Unavailable'} },
    // A picture for a sound (null: its waveform).
    async setArt() { return {error:'Unavailable'} },
    // The sound's file is gone: its squares and key go too.
    async forget() { return {error:'Unavailable'} },
    // Old slot keys, once: ({global, binds:{sb1..sb24}}).
    async migrate() { return {value:false} },
    // For hotkeys.mjs, without waiting: {on, open:bind|null, keys:[{id,bind,name,hold}]}.
    keys() { return {on:false,open:null,keys:[]} },
    // A key's or square's target: {sound} | {pad:{id,action,args}} | null.
    find() { return null },
    // Pictures in use, for deck-art.mjs sweep().
    refs() { return [] },
    on(fn) { listeners.add(fn); return ()=>listeners.delete(fn) },
  }
}
