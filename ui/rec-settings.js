// Settings > Recording: where recordings go, what is recorded, whether REC
// asks first, and the two keys. The folder is chosen and kept by main
// (recording.mjs); the rest is ui/rec-prefs.js.
import {h,ic} from './rec-panel.js'
import {recPrefs,shownPath,size} from './rec-prefs.js'
import {hotkeys} from './hotkeys.js'

export function mountRecSettings({api,openKeybinds}){
  const $=id=>document.getElementById(id), slot=$('settingsSlotRecording'), tab=$('settingsTabRecording')
  if(!slot || !tab || slot.dataset.mounted) return
  slot.dataset.mounted='1'
  const folder=h('span',{id:'recFolderName',text:'…'}), change=h('button',{type:'button',class:'oa-btn',id:'recFolder','aria-describedby':'recFolderName recFolderMsg',text:'Change…'})
  const msg=h('p',{class:'oa-hint',id:'recFolderMsg',role:'status'})
  const show=r=>{
    if(r?.folder){ folder.textContent=shownPath(r.folder); msg.textContent=r.free===null || r.free===undefined ? '' : `${size(r.free)} free on this drive. A recording stops and saves by itself at 200 MB.` }
    else if(r?.error) msg.textContent=r.error
  }
  change.onclick=()=>void api.recording('folder').then(show,()=>{})
  const choice=(value,text)=>{
    const b=h('button',{type:'button',role:'radio',text,'data-value':value})
    b.onclick=()=>recPrefs.set({tracks:value==='tracks'})
    b.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return
      e.preventDefault(); recPrefs.set({tracks:!recPrefs.get().tracks}); what.querySelector('[aria-checked=true]').focus()
    }
    return b
  }
  const what=h('div',{class:'oa-seg',id:'recWhat',role:'radiogroup','aria-labelledby':'recWhatL','aria-describedby':'recWhatH'},choice('mix','One file'),choice('tracks','Mix + a track per person'))
  const ask=h('button',{type:'button',role:'switch',class:'oa-switch',id:'recAsk','aria-labelledby':'recAskL','aria-describedby':'recAskH'})
  ask.onclick=()=>recPrefs.set({ask:!recPrefs.get().ask})
  const keys={recToggle:h('span',{class:'recKey'}),recPause:h('span',{class:'recKey'})}, edit=h('button',{type:'button',class:'oa-btn',id:'recKeys',text:'Change in Keybinds'})
  edit.onclick=()=>openKeybinds()
  slot.append(
    h('section',{class:'recSet'},h('h4',{id:'recFolderL',text:'Save recordings to'}),
      h('div',{class:'recSet__row'},h('div',{class:'oa-input'},folder,ic('folder')),change),msg),
    h('section',{class:'recSet'},h('h4',{id:'recWhatL',text:'What to record'}),what,
      h('p',{class:'oa-hint',id:'recWhatH',text:'A track per person also saves a file for you and for each of the first 16 people heard. All files start together and have the same length, so they line up in any editor. Each person sounds as loud as you set them; someone you muted for yourself is in no file.'})),
    h('section',{class:'recSet'},h('div',{class:'recSet__sw'},h('div',{},h('b',{id:'recAskL',text:'Ask before each recording'}),
      h('p',{class:'oa-hint',id:'recAskH',text:'Off: REC and the hotkey start right away with the choice above. The hotkey never asks.'})),ask)),
    h('section',{class:'recSet'},h('h4',{text:'Keys'}),h('div',{class:'recSet__row'},h('span',{text:'Start or stop'}),keys.recToggle,h('span',{text:'Pause or resume'}),keys.recPause,edit),
      h('p',{class:'oa-hint',text:'Not set by default. They work in Soundstage. Turn on Global keys to use them in games.'}),
      h('p',{class:'oa-hint',text:'Sounds: Start, Stop, Pause and Resume are in Notifications and chat, Sound Pack.'})),
    h('div',{class:'oa-note'},ic('circle-alert'),h('span',{text:'Everyone on the server sees that you’re recording until you stop, also while paused.'})))
  function render(){
    const p=recPrefs.get(), hk=hotkeys.prefs
    for(const b of what.children){ const on=(b.dataset.value==='tracks')===p.tracks; b.setAttribute('aria-checked',String(on)); b.tabIndex=on?0:-1 }
    ask.setAttribute('aria-checked',String(p.ask))
    for(const [a,node] of Object.entries(keys)){
      const b=hk.binds[a]?.global
      node.replaceChildren(...(b?hotkeys.label(b).split('+').map(part=>h('kbd',{class:'oa-kbd',text:part})):[h('span',{class:'oa-hint',text:'Not set'})]))
    }
  }
  recPrefs.watch(render); hotkeys.onStatus(render)
  render()
  // Read the folder when the page is shown, not at startup.
  new MutationObserver(()=>{ if(tab.getAttribute('aria-selected')==='true') void api.recording('info').then(show,()=>{}) }).observe(tab,{attributes:true,attributeFilter:['aria-selected']})
}
