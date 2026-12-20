// Recording choices (soundstage.recording.v1), written only when the user
// changes one. tracks: the mix plus a file per person, else one file.
// ask: REC asks first; the Record key never does.
// The folder is main's (recording.mjs): this page never sees a path.
const ENTRY='soundstage.recording.v1'
const clean=v=>({tracks:v?.tracks!==false,ask:v?.ask!==false})
let current=clean(null)
try { const v=JSON.parse(localStorage.getItem(ENTRY) ?? 'null'); if(v?.v===1) current=clean(v) } catch { /* defaults */ }
const watchers=new Set()
export const recPrefs={
  get:()=>({...current}),
  set(changes){
    current=clean({...current,...changes})
    try { localStorage.setItem(ENTRY,JSON.stringify({v:1,...current})) } catch { /* this run only */ }
    for(const fn of watchers) fn(recPrefs.get())
  },
  watch(fn){ watchers.add(fn) },
}
// 03:12, 1:02:40
export const clock=ms=>{
  const s=Math.max(0,Math.floor(ms/1000)), h=Math.floor(s/3600), m=Math.floor(s/60)%60, two=n=>String(n).padStart(2,'0')
  return (h?`${h}:${two(m)}`:two(m))+':'+two(s%60)
}
export const size=bytes=>bytes<1048576?`${Math.max(1,Math.round(bytes/1024))} KB`:bytes<1073741824?`${(bytes/1048576).toFixed(bytes<104857600?1:0)} MB`:`${(bytes/1073741824).toFixed(1)} GB`
// A length rather than a position: 0:41, 12:05
export const span=ms=>clock(ms).replace(/^0(?=\d:)/,'')
// "Downloads/Soundstage Recordings" as main names it -> Downloads › Soundstage Recordings
export const shownPath=text=>String(text).split(/[\\/]+/).join(' › ')
