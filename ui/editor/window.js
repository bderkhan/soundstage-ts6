// The Soundstage Editor window (editor-window.mjs): mounts the editor full
// window and takes hand-offs from the main window. window.stage here is the
// editor preload's (media, editor and their events only).
import {createEditor} from './editor.js'

const api=window.stage
let live=null
const editor=createEditor({api,standalone:true,
  // The channel bug ("In #channel"), from the main window's feed while connected.
  where:()=>live?.channel ? {channel:String(live.channel).slice(0,64)} : null})
api.editorEvents((kind,value)=>{
  if(kind==='open'){
    if(value?.error) editor.notice?.(`Couldn’t open ${value.name || 'that file'}: ${value.error}`)
    else if(typeof value?.handleId==='string') void editor.open(value)
  } else if(kind==='feed' && value?.kind==='live') live=value.value && typeof value.value==='object' ? value.value : null
})
// The theme follows the main window (same storage, another window).
addEventListener('storage',e=>{
  if(e.key!=='soundstage.appearance.v1') return
  try { const v=JSON.parse(e.newValue ?? 'null'); if(v?.v===1) window.soundstageAppearance?.set(v) } catch { /* keep the current look */ }
})
await editor.open()
await api.editor('ready')
