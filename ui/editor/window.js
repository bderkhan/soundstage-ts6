// The Soundstage Editor window (editor-window.mjs): the future "Pop out" of
// the Clip editor tab. Same editor (mode 'window'): it fills this window and
// shows the live mirror ("In <channel>" + Clip / Rec bugs) because the main
// window's top bar isn't here. window.stage is the editor preload's (media,
// editor and their events only).
import {createEditor} from './editor.js'

const api=window.stage
let live=null
const editor=createEditor({root:document.getElementById('editor'),api,mode:'window',
  // From the main window's feed while connected: {channel, bugs:[{kind:'clip'|'rec', text}]}.
  live:()=>live?.channel ? {channel:String(live.channel).slice(0,64),bugs:Array.isArray(live.bugs) ? live.bugs.filter(b=>b && typeof b.text==='string').slice(0,3) : []} : null})
api.editorEvents((kind,value)=>{
  if(kind==='open'){
    if(value?.error) editor.notice(`Couldn’t open ${value.name || 'that file'}: ${value.error}`)
    else if(typeof value?.handleId==='string') void editor.open(value)
  } else if(kind==='feed' && value?.kind==='live'){
    live=value.value && typeof value.value==='object' ? value.value : null
    editor.refreshLive()
  }
})
// The theme follows the main window (same storage, another window).
addEventListener('storage',e=>{
  if(e.key!=='soundstage.appearance.v1') return
  try { const v=JSON.parse(e.newValue ?? 'null'); if(v?.v===1) window.soundstageAppearance?.set(v) } catch { /* keep the current look */ }
})
await editor.open()
await api.editor('ready')
