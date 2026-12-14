// TeamSpeak user avatars in the page. Every .avatar starts as coloured
// initials; when the roster entry announces an avatar, the main process is
// asked for it once (per connection, person and avatar hash) and a checked
// data: URL comes back, shown as an <img> over the initials. No avatar, a
// refusal or a failed download simply leaves the initials.
// Settings → Account & App holds Upload / Replace / Remove for your own
// avatar on the server you are connected to.
const DATA_URL=/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/
const CACHE=100

export function createAvatars({api}){
  // key -> data URL, null (none/failed) or 'pending'. Insertion order is recency.
  const cache=new Map()
  let epoch=0, self=null, busy=false
  const key=p=>p && typeof p.avatar==='string' && p.avatar && Number.isInteger(p.id) && typeof p.ref==='string' ? `${p.id}:${p.ref}:${p.avatar}` : ''
  function remember(k,value){
    cache.delete(k); cache.set(k,value)
    while(cache.size>CACHE) cache.delete(cache.keys().next().value)
  }
  function paint(node,url){
    if(node.querySelector(':scope>img.avatarImage')) return
    const img=document.createElement('img')
    img.className='avatarImage'; img.alt=''; img.draggable=false; img.decoding='async'
    // A file the browser cannot decode falls back to the initials.
    img.onerror=()=>{ img.remove(); node.classList.remove('hasImage') }
    img.src=url
    node.classList.add('hasImage')
    node.append(img)
  }
  function nodes(k){ return [...document.querySelectorAll('.avatar[data-avatar-key]')].filter(n=>n.dataset.avatarKey===k) }
  async function load(k,p){
    const mine=epoch
    remember(k,'pending')
    let r
    try { r=await api.avatar('get',{id:p.id,ref:p.ref,hash:p.avatar}) } catch { r=null }
    if(mine!==epoch) return
    const url=typeof r?.value==='string' && DATA_URL.test(r.value) ? r.value : null
    remember(k,url)
    if(url) for(const n of nodes(k)) paint(n,url)
    // A transient failure (flood wait, interrupted transfer) may be asked again later.
    else if(r?.retry) setTimeout(()=>{ if(mine===epoch && cache.get(k)===null) cache.delete(k) },30000)
  }
  // Give an initials node the person's avatar, now or once it has loaded.
  function decorate(node,p){
    const k=key(p)
    if(!k) return node
    node.dataset.avatarKey=k
    const known=cache.get(k)
    if(typeof known==='string' && known!=='pending') { remember(k,known); paint(node,known) }
    else if(known===undefined) void load(k,p)
    return node
  }

  // ---- Settings → Account & App: your avatar on this server.
  const make=(tag,props={},...kids)=>{
    const n=document.createElement(tag)
    for(const [k,v] of Object.entries(props)){ if(k==='text') n.textContent=v; else if(k==='class') n.className=v; else if(k in n && typeof v!=='string') n[k]=v; else n.setAttribute(k,v) }
    n.append(...kids)
    return n
  }
  const preview=make('span',{class:'avatar tint0',id:'avatarPreview','aria-hidden':'true'})
  const upload=make('button',{type:'button',id:'avatarUpload',text:'Upload avatar…'})
  const remove=make('button',{type:'button',id:'avatarRemove',class:'avatarRemove',text:'Remove avatar'})
  const status=make('p',{id:'avatarStatus',class:'settingsHint',role:'status'})
  const card=make('div',{class:'settingsCard settingsAvatar',id:'settingsAvatar'},
    make('div',{class:'avatarRow'},preview,make('div',{},make('b',{text:'Avatar'}),
      make('p',{class:'settingsHint',id:'avatarHelp',text:'Shown to everyone on the server you are connected to. PNG, JPEG, WebP or GIF, up to 512 KB.'}))),
    make('div',{class:'avatarActions'},upload,remove),status)
  document.getElementById('settingsAccount')?.querySelector('.settingsIdentity')?.after(card)
  const tint=name=>'tint'+Array.from(name).reduce((n,c)=>n+c.codePointAt(0),0)%5
  function sync(note){
    const me=self
    preview.replaceChildren(document.createTextNode(me?Array.from(me.name).slice(0,2).join('').toUpperCase():''))
    preview.className='avatar '+(me?tint(me.name):'tint0')
    delete preview.dataset.avatarKey
    if(me) decorate(preview,me)
    upload.textContent=me?.avatar?'Replace avatar…':'Upload avatar…'
    upload.disabled=!me || busy
    remove.disabled=!me?.avatar || busy
    if(note!==undefined) status.textContent=note
    else if(!me) status.textContent='Connect to a server to set your avatar there.'
    else if(status.dataset.kind!=='result') status.textContent=me.avatar?'Your avatar is set on this server.':'No avatar on this server. Others see your initials.'
  }
  async function change(op){
    if(busy || !self) return
    busy=true; status.dataset.kind='result'; status.classList.remove('avatarError')
    sync(op==='upload'?'Choose an image…':'Removing your avatar…')
    let r
    try { r=await api.avatar(op) } catch { r={error:'Request failed.'} }
    busy=false
    if(!self) return sync()
    if(r?.cancelled) { delete status.dataset.kind; return sync() }
    status.classList.toggle('avatarError',!!r?.error)
    sync(r?.error ?? (op==='upload'?'Avatar uploaded. Everyone on this server now sees it.':r?.value?.removed===false?'You had no avatar here.':'Avatar removed. Others see your initials again.'))
  }
  upload.onclick=()=>void change('upload')
  remove.onclick=()=>void change('remove')
  sync()

  return {
    decorate,
    // Roster update: your own entry drives the Settings card.
    update(state){
      const me=state?.people.find(p=>p.id===state.self) ?? null
      const was=self
      self=me
      if(!was || !me || was.avatar!==me.avatar || was.name!==me.name || was.ref!==me.ref) sync()
    },
    // Disconnect: forget every image (the main process does too).
    reset(){
      epoch++; cache.clear(); self=null; busy=false
      delete status.dataset.kind; status.classList.remove('avatarError')
      sync()
    },
  }
}
