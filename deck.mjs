import {randomBytes} from 'node:crypto'
import {readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {bindLabel, cleanBind} from './hotkeys.mjs'
import {COLORS, categoryName as tabName, jsonBytes, readJson, setAside, writeSafe} from './soundboard.mjs'

// Sound Deck store: the only writer of <userData>/soundboard/deck.json (0600,
// atomic). deck-hub.mjs calls it for every view and broadcasts what on()
// reports. Edits run one at a time, each on a copy, and count once saved; the
// deck handed out is never changed in place.
//
//   { v:2, rev, grid:{cols,rows}, popup:{closeAfterPlay, key}, soundKeys,
//     tabs:[{id,name,pads:[{id,col,row,kind:'sound',sound} | {id,col,row,kind:'action',action,args?,key?}]}],
//     sounds:{<soundId>:{color,key?,art?}},
//     migrated?:{at,sounds,keys,orphanKeys,seen}, rebuilt?:{at,kind:'deck'|'library',then?:'deck',seen} }
//
// edit({op,...}) answers {value:{rev,...}} or {error}. A cell is {tab,col,row}.
//   put         {tab, col?, row?, sound | action, args?}  empty cell, else the tab's next one -> pad
//   replace     {pad, sound | action, args?}              -> pad
//   move        {pad, tab?, col?, row?}                   swaps with a square that is there
//   remove      {pad}
//   grid        {cols, rows}
//   tab-add     {name?, to?}                              -> tab
//   tab-rename  {tab, name}
//   tab-move    {tab, to}                                 to: its new index
//   tab-remove  {tab}
//   key         {sound | pad, bind|null, take?}           -> first:true when it turned Sound keys on
//   look        {sound, color?, fit?}
//   popup       {closeAfterPlay?, key?}
//   soundKeys   {on}
//   seen        {}                                        both notes: migrated and rebuilt (then: the second one follows)
//   undo        {rev?}                                    only if that was the last change
// A tab holds a sound once: put, replace and move answer here:[{sound,pad}]
// with the square it already has there, and change nothing.
// An edit that changes nothing answers same:true and leaves undo alone. One
// that could not be saved answers {error, unsaved:true}.
const SOUND=/^[0-9a-f]{16}$/, TAB=/^t[0-9a-f]{12}$/, PAD=/^p[0-9a-f]{12}$/, ACTION=/^[a-zA-Z][a-zA-Z0-9-]{0,31}$/
const FIRST_TAB='My sounds'
// Far beyond any screen (56 px squares on 8K are 137 across). Rows also hold
// what a big import puts below the visible ones.
const COLS=200, ROWS=100000
const ARGS_BYTES=4096
const newId=(kind,taken)=>{ let id; do id=kind+randomBytes(6).toString('hex'); while (taken?.has(id)); return id }
const whole=(v,min,max)=>Number.isInteger(v) && v>=min && v<=max
const cellOf=v=>whole(v?.col,0,COLS-1) && whole(v?.row,0,ROWS-1) ? {col:v.col,row:v.row} : null
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)

// ---------- reading deck.json ----------
function argsOf(v) {
  if (!v || typeof v!=='object' || Array.isArray(v)) return null
  try { const text=JSON.stringify(v); return text.length<=ARGS_BYTES && text!=='{}' ? JSON.parse(text) : null } catch { return null }
}
function artOf(v) {
  const ok=v?.kind==='file' ? /^[0-9a-f]{64}$/.test(v.ref) : v?.kind==='preset' && /^[a-z]{1,24}$/.test(v.ref)
  return ok ? {kind:v.kind, ref:v.ref, fit:v.fit==='whole' ? 'whole' : 'fill', ...(v.animated ? {animated:true} : {}), ...(v.shortened===true || v.shortened>0 ? {shortened:v.shortened===true || Number(v.shortened)} : {})} : null
}
// What a square shows, from an edit or the file: a sound or an action.
function contentOf(v) {
  if (typeof v?.sound==='string') return SOUND.test(v.sound) ? {kind:'sound',sound:v.sound} : null
  if (typeof v?.action!=='string' || !ACTION.test(v.action)) return null
  const args=argsOf(v.args)
  if (v.args && !args && Object.keys(v.args).length) return null
  return {kind:'action', action:v.action, ...(args ? {args} : {})}
}
const noteOf=(v,extra)=>v && typeof v==='object' ? {at:Number.isFinite(v.at) ? v.at : 0, ...extra(v), seen:v.seen===true} : null
const emptyDeck=()=>({v:2, rev:0, grid:{cols:5,rows:3}, popup:{closeAfterPlay:true,key:null}, soundKeys:false,
  tabs:[{id:newId('t'),name:FIRST_TAB,pads:[]}], sounds:{}})
// The file, rebuilt field by field: {deck, lost} or null when it isn't a deck.
// Two squares on one cell: the second goes to the next empty one.
function deckOf(data) {
  if (data?.v!==2 || !Array.isArray(data.tabs)) return null
  const deck=emptyDeck(), ids=new Set(), moved=[]
  let lost=0
  deck.rev=whole(data.rev,0,Number.MAX_SAFE_INTEGER) ? data.rev : 0
  if (whole(data.grid?.cols,3,COLS) && whole(data.grid?.rows,2,COLS)) deck.grid={cols:data.grid.cols,rows:data.grid.rows}
  deck.popup={closeAfterPlay:data.popup?.closeAfterPlay!==false, key:cleanBind(data.popup?.key)}
  deck.soundKeys=data.soundKeys===true
  const tabs=[]
  for (const t of data.tabs) {
    if (!t || typeof t!=='object' || !Array.isArray(t.pads)) { lost++; continue }
    const tab={id:TAB.test(t.id) && !ids.has(t.id) ? t.id : newId('t',ids), name:tabName(t.name) || 'Tab', pads:[]}
    ids.add(tab.id); tabs.push(tab)
    const cells=new Set()
    for (const p of t.pads) {
      const content=contentOf(p), cell=cellOf(p)
      if (!content || (p.kind!==content.kind)) { lost++; continue }
      const key=content.args ? cleanBind(p.key) : null
      const pad={id:PAD.test(p.id) && !ids.has(p.id) ? p.id : newId('p',ids), ...(cell ?? {col:0,row:0}), ...content, ...(key ? {key} : {})}
      ids.add(pad.id)
      const at=`${pad.col},${pad.row}`
      if (!cell || cells.has(at)) moved.push([tab,pad]); else { cells.add(at); tab.pads.push(pad) }
    }
  }
  if (tabs.length) deck.tabs=tabs
  for (const [tab,pad] of moved) tab.pads.push({...pad,...empties(deck,tab).next().value})
  for (const [id,s] of Object.entries(data.sounds && typeof data.sounds==='object' ? data.sounds : {})) {
    if (!SOUND.test(id) || !s || typeof s!=='object') { lost++; continue }
    const key=cleanBind(s.key), art=artOf(s.art)
    if ((s.key && !key) || (s.art && !art)) lost++
    deck.sounds[id]={...(key ? {key} : {}), color:COLORS.includes(s.color) ? s.color : nextColor(deck), ...(art ? {art} : {})}
  }
  const migrated=noteOf(data.migrated,v=>({sounds:whole(v.sounds,0,1e6) ? v.sounds : 0, keys:whole(v.keys,0,1e6) ? v.keys : 0,
    orphanKeys:Array.isArray(v.orphanKeys) ? v.orphanKeys.filter(k=>typeof k==='string').slice(0,24).map(k=>k.slice(0,64)) : []}))
  const rebuilt=noteOf(data.rebuilt,v=>({kind:v.kind==='library' ? 'library' : 'deck', ...(v.kind==='library' && v.then==='deck' ? {then:'deck'} : {})}))
  if (migrated) deck.migrated=migrated
  if (rebuilt) deck.rebuilt=rebuilt
  return {deck,lost}
}

// ---------- the deck as a value ----------
const allPads=deck=>deck.tabs.flatMap(tab=>tab.pads.map(pad=>({tab,pad})))
const tabOf=(deck,id)=>deck.tabs.find(t=>t.id===id)
const padOf=(deck,id)=>allPads(deck).find(x=>x.pad.id===id)
const padAt=(tab,cell)=>tab.pads.find(p=>p.col===cell.col && p.row===cell.row)
// Empty cells in reading order: from the given one (which may lie outside the
// visible columns), through the visible rows, then in the rows below.
function* empties(deck,tab,from=null) {
  const taken=new Set(tab.pads.map(p=>`${p.col},${p.row}`))
  let {col,row}=from ?? {col:0,row:0}
  if (col>=deck.grid.cols && !taken.has(`${col},${row}`)) yield {col,row}
  for (;;) {
    if (col>=deck.grid.cols) { col=0; row++ }
    if (!taken.has(`${col},${row}`)) yield {col,row}
    col++
  }
}
// The six colours in turn, after the last sound's.
const colorAfter=color=>COLORS[(COLORS.indexOf(color)+1)%COLORS.length]
const nextColor=deck=>colorAfter(Object.values(deck.sounds).at(-1)?.color)
const soundIn=(deck,id)=>deck.sounds[id] ??= {color:nextColor(deck)}
// Squares for sounds, one tab per category in order, the rest in "My sounds".
function layOut(deck,clips,categories) {
  const used=tab=>tab.pads.length>0, first=!deck.tabs.some(used)
  // The first tab nobody has used yet gives way, but keeps its id if needed.
  const blank=deck.tabs.length===1 && !used(deck.tabs[0]) && deck.tabs[0].name===FIRST_TAB ? deck.tabs.pop() : null
  const tabFor=name=>{
    let tab=deck.tabs.find(t=>t.name===name)
    if (!tab) deck.tabs.push(tab=name===FIRST_TAB && blank ? blank : {id:newId('t'),name,pads:[]})
    return tab
  }
  const groups=new Map([...categories,''].map(name=>[name,[]]))
  for (const c of clips) (groups.get(c.category) ?? groups.get('')).push(c)
  for (const [name,list] of groups) {
    if (!name && !list.length) continue
    const tab=tabFor(name || FIRST_TAB), cells=empties(deck,tab), pads=[]
    for (const c of list) pads.push({id:newId('p'),...cells.next().value,kind:'sound',sound:c.id})
    tab.pads.push(...pads)
  }
  if (!deck.tabs.length) deck.tabs.push(blank ?? {id:newId('t'),name:FIRST_TAB,pads:[]})
  // A deck that starts full shows its fullest tab, up to 5 x 5: squares out of
  // sight right after an update look like lost sounds.
  if (first && deck.grid.cols===5 && deck.grid.rows===3) deck.grid.rows=Math.min(5,Math.max(3,Math.ceil(Math.max(...deck.tabs.map(t=>t.pads.length))/5)))
}
// A whisper set's square is held down; everything else is pressed.
const holds=pad=>/whisper|^ws/i.test(pad.action)
const physical=b=>b.type==='mouse' ? `m${b.button}` : b.code
const combo=b=>b.type==='mouse' ? physical(b) : [...b.mods,b.code].join('+')

export function installDeck({userData,soundboard}) {
  const root=join(userData,'soundboard'), file=join(root,'deck.json')
  const listeners=new Set()
  // names: the library's sounds, id -> name. last: the change undo takes back.
  let deck=null, opening=null, names=new Map(), last=null, relink=false, aside=false
  let queue=Promise.resolve()
  const serial=job=>{ const next=queue.then(job,job); queue=next.catch(()=>{}); return next }
  function emit() { for (const fn of [...listeners]) { try { fn(deck) } catch (err) { console.error('Deck',err?.message) } } }

  async function openDeck() {
    const {clips,categories,old,recovered}=await soundboard.sounds()
    names=new Map(clips.map(c=>[c.id,c.name]))
    const found=await readJson(file), read=found.data ? deckOf(found.data) : null
    let next=read?.deck ?? emptyDeck(), changed=false
    // Unusable parts are dropped, but the file they were in is kept.
    if (read?.lost) { await setAside(file,{keep:true}); changed=true }
    if (!read && !found.missing) {
      await setAside(file)
      layOut(next,clips,categories)
      next.rebuilt={at:Date.now(),...(recovered ? {kind:'library',then:'deck'} : {kind:'deck'}),seen:false}
      // The old library is on this deck now. Its keys follow from the page.
      if (old.length) next.migrated={at:Date.now(),sounds:old.length,keys:0,orphanKeys:[],seen:true}
      relink=true; changed=true
    } else if (recovered) { next.rebuilt={at:Date.now(),kind:'library',seen:false}; changed=!found.missing }
    colour(next,clips)
    if (changed) { next.rev++; await writeSafe(root,'deck.json',jsonBytes(next)) }
    deck=next
    const month=Date.now()-30*86400000
    aside=(await readdir(root).catch(()=>[])).some(n=>Number(/^deck\.unreadable-(\d+)\.json$/.exec(n)?.[1])>month)
    // The keys are known from here on.
    if (!found.missing) queueMicrotask(emit)
  }
  const load=()=>deck ? Promise.resolve() : opening ??= openDeck().finally(()=>{ opening=null })
  // Every sound has a colour: its old one, or the next in turn.
  function colour(target,clips) {
    let color=Object.values(target.sounds).at(-1)?.color
    for (const c of clips) if (!target.sounds[c.id]) target.sounds[c.id]={color:color=c.color ?? colorAfter(color)}
  }
  soundboard.onchange((lib,{removed=[]}={})=>{
    if (!deck && !opening) return
    void serial(async()=>{
      await load()
      const {clips}=await soundboard.sounds()
      names=new Map(clips.map(c=>[c.id,c.name]))
      // One that turns out unplayable takes no turn in the colours.
      const checked=clips.filter(c=>c.checked)
      if (checked.every(c=>deck.sounds[c.id])) return
      deck={...deck,sounds:{...deck.sounds}}
      colour(deck,checked)
      emit()
    }).catch(err=>console.error('Deck',err?.message))
    // Deleted in Settings or withdrawn: not only through the deck's own Delete.
    for (const id of removed) void forget(id).catch(err=>console.error('Deck',err?.message))
  })

  // Saves draft as the deck. undo: this change can be taken back.
  async function commit(draft,extra={},{undo=true}={}) {
    draft.rev=deck.rev+1
    try { await writeSafe(root,'deck.json',jsonBytes(draft)) }
    catch (err) {
      console.error('Deck',err?.code ?? err?.message)
      return err?.code==='TOO_LARGE' ? {error:'The deck is full. Remove some squares first.'} : {error:'Couldn’t save that change. Check your disk space.',unsaved:true}
    }
    last=undo ? {before:deck,rev:draft.rev} : null
    deck=draft
    emit()
    return {value:{rev:deck.rev,...extra}}
  }
  // job edits a copy and answers {error} or what the reply should carry.
  const change=(job,options)=>serial(async()=>{
    await load()
    const draft=structuredClone(deck), extra=job(draft) ?? {}
    if (extra.error) return extra
    return same(draft,deck) ? {value:{rev:deck.rev,...extra,same:true}} : commit(draft,extra,options)
  })

  // ---------- edits ----------
  const GONE={error:'That square is no longer on the deck.'}, NO_TAB={error:'That tab is gone.'}, NO_SOUND={error:'That sound is no longer in your soundboard.'}
  const bad={error:'Unavailable'}
  // Content for a square, or {error}.
  function wanted(draft,arg) {
    const content=contentOf(arg)
    if (!content) return bad
    if (content.kind==='sound') { if (!names.has(content.sound)) return NO_SOUND; soundIn(draft,content.sound) }
    return {content}
  }
  // Who else in this deck has the key. hotkeys.mjs knows every other holder;
  // this catches two views setting the same one at once.
  function holder(draft,bind,except,hold=false) {
    const clash=(b,h)=>b && (combo(b)===combo(bind) || ((h || hold) && physical(b)===physical(bind)))
    if (!except.open && clash(draft.popup.key,false)) return {kind:'action',id:'open',name:'Open the deck'}
    for (const [id,s] of Object.entries(draft.sounds)) if (id!==except.sound && names.has(id) && clash(s.key,false)) return {kind:'sound',id,name:names.get(id)}
    for (const {pad} of allPads(draft)) if (pad.id!==except.pad && clash(pad.key,holds(pad))) return {kind:'action',id:pad.id,name:padName(pad)}
    return null
  }
  const anyKey=draft=>Object.values(draft.sounds).some(s=>s.key) || allPads(draft).some(x=>x.pad.key)
  // The square, other than pad, where this tab already has the sound.
  const already=(tab,sound,pad)=>{ const p=sound && tab.pads.find(p=>p!==pad && p.sound===sound); return p ? {here:[{sound,pad:p.id}]} : null }
  const EDITS={
    put(d,a) {
      const tab=tabOf(d,a.tab), {content,error}=wanted(d,a), at=cellOf(a)
      if (error) return {error}
      if (!tab) return NO_TAB
      const had=already(tab,content.sound)
      if (had) return had
      if (at && padAt(tab,at)) return {error:'That square was just filled. Pick another one.'}
      const pad={id:newId('p'),...(at ?? empties(d,tab).next().value),...content}
      tab.pads.push(pad)
      return {pad:pad.id}
    },
    replace(d,a) {
      const was=padOf(d,a.pad), {content,error}=wanted(d,a)
      if (error) return {error}
      if (!was) return GONE
      const had=already(was.tab,content.sound,was.pad)
      if (had) return had
      if (content.sound && content.sound===was.pad.sound) return {pad:was.pad.id}
      // Another channel for the same control: the square's key stays.
      const key=content.args && content.action===was.pad.action && was.pad.key
      const pad={id:newId('p'),col:was.pad.col,row:was.pad.row,...content,...(key ? {key} : {})}
      was.tab.pads[was.tab.pads.indexOf(was.pad)]=pad
      return {pad:pad.id}
    },
    move(d,a) {
      const from=padOf(d,a.pad), to=a.tab===undefined ? from?.tab : tabOf(d,a.tab)
      if (!from) return GONE
      if (!to) return NO_TAB
      const {pad}=from, at=cellOf(a)
      if (!at && to===from.tab) return bad
      const had=to===from.tab ? null : already(to,pad.sound)
      if (had) return had
      const cell=at ?? empties(d,to).next().value, there=padAt(to,cell)
      if (there===pad) return {}
      if (there && to!==from.tab) {
        // Its sound is on the other tab too: it makes room and stays on this one.
        if (already(from.tab,there.sound)) {
          Object.assign(there,empties(d,to).next().value)
          from.tab.pads.splice(from.tab.pads.indexOf(pad),1); to.pads.push(Object.assign(pad,cell))
          return {}
        }
        to.pads.splice(to.pads.indexOf(there),1); from.tab.pads.push(there)
      }
      if (there) Object.assign(there,{col:pad.col,row:pad.row})
      if (to!==from.tab) { from.tab.pads.splice(from.tab.pads.indexOf(pad),1); to.pads.push(pad) }
      Object.assign(pad,cell)
      return there ? {swapped:there.id} : {}
    },
    remove(d,a) {
      const was=padOf(d,a.pad)
      if (!was) return GONE
      was.tab.pads.splice(was.tab.pads.indexOf(was.pad),1)
    },
    grid(d,a) {
      if (!Number.isInteger(a.cols) || !Number.isInteger(a.rows)) return bad
      d.grid={cols:Math.min(COLS,Math.max(3,a.cols)),rows:Math.min(COLS,Math.max(2,a.rows))}
    },
    'tab-add'(d,a) {
      const tab={id:newId('t'),name:tabName(a.name) || 'New tab',pads:[]}
      d.tabs.splice(whole(a.to,0,d.tabs.length) ? a.to : d.tabs.length,0,tab)
      return {tab:tab.id}
    },
    'tab-rename'(d,a) {
      const tab=tabOf(d,a.tab), name=tabName(a.name)
      if (!tab) return NO_TAB
      if (!name) return {error:'Give the tab a name.'}
      tab.name=name
    },
    'tab-move'(d,a) {
      const tab=tabOf(d,a.tab)
      if (!tab) return NO_TAB
      if (!Number.isInteger(a.to)) return bad
      d.tabs.splice(d.tabs.indexOf(tab),1)
      d.tabs.splice(Math.min(d.tabs.length,Math.max(0,a.to)),0,tab)
    },
    'tab-remove'(d,a) {
      const tab=tabOf(d,a.tab)
      if (!tab) return NO_TAB
      if (d.tabs.length===1) return {error:'The deck needs one tab.'}
      d.tabs.splice(d.tabs.indexOf(tab),1)
    },
    key(d,a) {
      const at=a.pad===undefined ? null : padOf(d,a.pad)
      if (a.pad!==undefined && !at) return GONE
      const sound=at ? at.pad.sound : a.sound
      if (!at && !SOUND.test(sound ?? '')) return bad
      if (sound && !names.has(sound)) return NO_SOUND
      // Mute, Clip That and the like have their key in Keybinds.
      if (!sound && !at.pad.args) return {error:'Change this key in Keybinds.'}
      const target=sound ? soundIn(d,sound) : at.pad
      if (a.bind===null || a.bind===undefined) { delete target.key; return {} }
      const bind=cleanBind(a.bind)
      if (!bind) return {error:'That key can’t be used. Try another one.'}
      const first=!anyKey(d) && !d.soundKeys
      for (let taken;(taken=holder(d,bind,sound ? {sound} : {pad:at.pad.id},!sound && holds(at.pad)));) {
        if (taken.kind!=='sound' || a.take!==true) return {error:'That key is taken.',conflict:taken}
        delete d.sounds[taken.id].key
      }
      target.key=bind
      if (first) d.soundKeys=true
      return first ? {first:true} : {}
    },
    look(d,a) {
      if (!SOUND.test(a.sound ?? '')) return bad
      if (!names.has(a.sound)) return NO_SOUND
      const s=soundIn(d,a.sound)
      if (a.color!==undefined) { if (!COLORS.includes(a.color)) return bad; s.color=a.color }
      if (a.fit!==undefined) { if (!['fill','whole'].includes(a.fit) || !s.art) return bad; s.art.fit=a.fit }
    },
    popup(d,a) {
      if (a.closeAfterPlay!==undefined) d.popup.closeAfterPlay=a.closeAfterPlay===true
      if (a.key===undefined) return
      const bind=a.key===null ? null : cleanBind(a.key)
      if (a.key!==null && !bind) return {error:'That key can’t be used. Try another one.'}
      const taken=bind && holder(d,bind,{open:true})
      if (taken) return {error:'That key is taken.',conflict:taken}
      d.popup.key=bind
    },
    soundKeys(d,a) { d.soundKeys=a.on===true },
  }
  const noted=d=>{ const out={...d}; for (const k of ['migrated','rebuilt']) if (d[k]) out[k]={...d[k],seen:true}
    if (d.rebuilt?.then && !d.rebuilt.seen) out.rebuilt={at:d.rebuilt.at,kind:d.rebuilt.then,seen:false}
    return out }
  function edit(arg) {
    const op=arg?.op
    if (op==='undo') return serial(async()=>{
      await load()
      if (!last) return {error:'There is nothing to undo.'}
      if (last.rev!==deck.rev || (arg.rev!==undefined && arg.rev!==last.rev)) return {error:'Something else changed since. That can’t be undone.'}
      const {before}=last
      // Sounds that came in since keep their colour.
      const sounds={...before.sounds}
      for (const [id,s] of Object.entries(deck.sounds)) sounds[id] ??= {color:s.color}
      return commit({...before,sounds},{},{undo:false})
    })
    // Closing a note is not a change to the deck: undo stays possible.
    if (op==='seen') return serial(async()=>{
      await load()
      const next=noted(deck), was=last?.rev===deck.rev ? last : null
      if (same(next,deck)) return {value:{rev:deck.rev,same:true}}
      const r=await commit(next,{},{undo:false})
      if (r.value && was) last={before:noted(was.before),rev:deck.rev}
      return r
    })
    if (typeof op!=='string' || !Object.hasOwn(EDITS,op)) return Promise.resolve(bad)
    return change(draft=>EDITS[op](draft,arg))
  }

  // Sounds into empty squares from the drop point on. One sound dropped on a
  // square replaces it (cell.one===false: it was one of several files). One
  // that already has a square on this tab gets no second one (here).
  function place(cell,ids) {
    return change(d=>{
      const list=(Array.isArray(ids) ? ids : []).filter(id=>names.has(id))
      if (!list.length) return NO_SOUND
      const tab=tabOf(d,cell?.tab) ?? d.tabs[0], at=cellOf(cell), there=at && padAt(tab,at), added=[], here=[]
      for (const sound of new Set(list)) {
        const pad=tab.pads.find(p=>p.sound===sound)
        if (pad) here.push({sound,pad:pad.id})
      }
      const news=[...new Set(list)].filter(id=>!here.some(h=>h.sound===id))
      if (!news.length) return {tab:tab.id, added:[], outOfSight:0, here}
      let replaced
      if (there && list.length===1 && cell.one!==false) {
        replaced=there.kind==='sound' ? {sound:there.sound} : {action:there.action}
        tab.pads.splice(tab.pads.indexOf(there),1)
      }
      const cells=empties(d,tab,at)
      for (const sound of news) {
        soundIn(d,sound)
        const pad={id:newId('p'),...cells.next().value,kind:'sound',sound}
        tab.pads.push(pad); added.push({sound,pad:pad.id,col:pad.col,row:pad.row})
      }
      return {tab:tab.id, added:added.map(({sound,pad})=>({sound,pad})), outOfSight:added.filter(p=>p.col>=d.grid.cols || p.row>=d.grid.rows).length,
        ...(here.length ? {here} : {}), ...(replaced ? {replaced} : {})}
    })
  }
  // The file is gone for good, so this can't be undone.
  const forget=id=>change(d=>{
    delete d.sounds[id]
    for (const tab of d.tabs) tab.pads=tab.pads.filter(p=>p.sound!==id)
  },{undo:false})
  const setArt=(id,art)=>change(d=>{
    if (!names.has(id)) return NO_SOUND
    const s=soundIn(d,id), next=art===null ? null : artOf(art)
    if (art!==null && !next) return bad
    if (next) s.art=next; else delete s.art
  })

  // ---------- the previous version's library ----------
  // The page hands over its slot keys at every start; the first call that
  // finds an old library moves it. The old manifest and the page's key store
  // stay as they are.
  function migrate({global=false,binds={}}={}) {
    return serial(async()=>{
      await load()
      const {clips,categories,old,oldLocked}=await soundboard.sounds(), byId=new Map(clips.map(c=>[c.id,c]))
      const before=old.map(id=>byId.get(id)).filter(Boolean)
      if (!before.length || (deck.migrated && !relink)) return {value:false}
      // Its names, tabs and slots can't be read now: move it at a later start.
      if (oldLocked) return {value:false}
      const d=structuredClone(deck), onDeck=new Set(allPads(d).map(x=>x.pad.sound))
      const again=relink, todo=again ? [] : before.filter(c=>!onDeck.has(c.id))
      relink=false
      if (todo.length) layOut(d,todo,categories)
      const bySlot=new Map(before.filter(c=>c.hotkey).map(c=>[c.hotkey.slice(3),c])), orphanKeys=[]
      let keys=0
      for (let n=1;n<=24;n++) {
        const bind=cleanBind(binds?.[`sb${n}`]), clip=bySlot.get(String(n))
        if (!bind) continue
        if (!clip) { orphanKeys.push(bindLabel(bind)); continue }
        const s=soundIn(d,clip.id)
        // Two slots on one key: only the first of them ever worked.
        if (s.key || holder(d,bind,{sound:clip.id})) continue
        s.key=bind; keys++
      }
      if (again && !keys) return {value:false}
      if (keys || !again) d.soundKeys=d.soundKeys || global===true
      d.migrated=again ? {...(d.migrated ?? {at:Date.now(),sounds:before.length,orphanKeys,seen:true}),keys} : {at:Date.now(),sounds:before.length,keys,orphanKeys,seen:!todo.length && !keys}
      const r=await commit(d,{},{undo:false})
      return r.error ? r : {value:true}
    })
  }

  // ---------- keys, for hotkeys.mjs ----------
  const padName=pad=>[pad.args?.name,pad.args?.path?.at?.(-1),pad.action].find(v=>typeof v==='string' && v)
  // The input worker takes ids of 16 characters: "s" and 14 digits of the
  // sound's 16. Two that start alike (new ones never do) use the other end.
  function soundKeys() {
    const out=new Map()
    for (const [id,s] of Object.entries(deck.sounds)) if (s.key && names.has(id)) out.set(out.has(`s${id.slice(0,14)}`) ? `s${id.slice(2)}` : `s${id.slice(0,14)}`,id)
    return out
  }
  return {
    async state() { await load(); return deck },
    // One edit {op,...}: {value:{rev}} or {error}.
    edit,
    // Sounds into the next empty squares: {value:{added:[{sound,pad}],outOfSight,tab,here?:[{sound,pad}],replaced?}}.
    place,
    // A picture for a sound (null: its waveform).
    setArt,
    // The sound's file is gone: its squares and key go too.
    forget,
    // Old slot keys, once: ({global, binds:{sb1..sb24}}).
    migrate,
    // For hotkeys.mjs, without waiting: {on, open:bind|null, keys:[{id,bind,name,hold}]}.
    keys() {
      if (!deck) return {on:false,open:null,keys:[]}
      return {on:deck.soundKeys, open:deck.popup.key, keys:[
        ...[...soundKeys()].map(([id,sound])=>({id,bind:deck.sounds[sound].key,name:names.get(sound),hold:false})),
        ...allPads(deck).filter(x=>x.pad.key).map(({pad})=>({id:pad.id,bind:pad.key,name:padName(pad),hold:holds(pad)}))]}
    },
    // A key's or square's target: {sound} | {pad:{id,action,args}} | null.
    find(id) {
      if (!deck || typeof id!=='string') return null
      if (!PAD.test(id)) { const sound=soundKeys().get(id); return sound ? {sound} : null }
      const pad=padOf(deck,id)?.pad
      return !pad ? null : pad.kind==='sound' ? {sound:pad.sound} : {pad:{id:pad.id,action:pad.action,args:pad.args}}
    },
    // Pictures in use, for deck-art.mjs sweep(), and those undo would bring
    // back. null: a deck that couldn't be read was set aside in the last month
    // and may name more; nothing is swept meanwhile.
    refs() {
      if (aside) return null
      const used=[deck,last?.before].flatMap(d=>Object.values(d?.sounds ?? {})).filter(s=>s.art?.kind==='file').map(s=>s.art.ref)
      return [...new Set(used)]
    },
    on(fn) { listeners.add(fn); return ()=>listeners.delete(fn) },
  }
}
