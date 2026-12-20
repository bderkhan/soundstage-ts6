// The slate's words and its four steps. updater.mjs calls showStage() with
// {stage, from, to?, received?, total?, updated?, current?, later?}; all of it
// is shown as text only. A slow download offers "Open now".
'use strict'
const $=id=>document.getElementById(id)
const VERSION=/^[0-9A-Za-z.-]{1,64}$/
// A restarted AppImage names the theme (it can't read page storage yet).
const named=/^\?theme=(dark|onyx|ash)$/.exec(location.search)
if(named) document.documentElement.dataset.theme=named[1]
// "Open now" after this long, when this much is still to come.
const OFFER_MS=8000, OFFER_LEFT=30
const steps=[...$('usRun').children]
let began=0, first=0, offered=false
const num=text=>{ const n=document.createElement('span'); n.className='num'; n.textContent=text; return n }
const size=(bytes,total)=>(bytes/1048576).toFixed(total<10485760 ? 1 : 0)
function left(seconds){
  if(!Number.isFinite(seconds)) return ''
  if(seconds>=90) return ` · about ${Math.round(seconds/60)} minutes left`
  const s=seconds<10 ? Math.max(1,Math.ceil(seconds)) : Math.round(seconds/5)*5
  return ` · about ${s} second${s===1 ? '' : 's'} left`
}
// now: the step in progress. fill: how much of it (null slides while nothing
// can be measured). skip: steps that did not happen.
function run(now,fill,skip=[]){
  steps.forEach((step,i)=>{
    const skipped=skip.includes(i)
    step.className=skipped ? 'is-skip' : i<now ? 'is-done' : i===now ? fill===null ? 'is-now is-wait' : 'is-now' : ''
    step.querySelector('em').style.width=i===now && fill!==null ? fill+'%' : ''
  })
}
function showStage({stage,from,to,received=0,total=0,updated=false,current=false,later=false}){
  const now=VERSION.test(from ?? '') ? from : '', next=VERSION.test(to ?? '') ? to : ''
  $('usVer').textContent=next ? `${now} → ${next}` : now
  $('us').classList.toggle('is-fail',stage==='failed')
  const loading=stage==='downloading'
  let title='Starting Soundstage', line=[]
  if(stage==='checking'){ title='Checking for updates'; line=['Gives up after 4 seconds and opens Soundstage.']; run(0,null) }
  else if(loading){
    title='Downloading update'
    if(!began){ began=performance.now(); first=received }
    const took=(performance.now()-began)/1000, rate=took>1 ? (received-first)/took : 0
    const seconds=rate>0 ? (total-received)/rate : Infinity
    line=[num(size(received,total)),' of ',num(`${size(total,total)} MB`),left(seconds)]
    run(1,total ? Math.floor(received*100/total) : 0)
    offered||=took*1000>=OFFER_MS && seconds>OFFER_LEFT
  }
  else if(stage==='verifying'){ title='Downloading update'; line=['Checking the download…']; run(1,100) }
  else if(stage==='installing'){ title='Installing update'; line=['Your settings, servers and identity stay as they are.']; run(2,64) }
  // The picture Setup holds while files are swapped (5-20 s): nothing in it
  // may look stuck, so Install is current with an empty track and no motion.
  else if(stage==='handover'){ title='Installing update'; line=['Soundstage closes and reopens by itself. This takes a few seconds.']; run(2,0) }
  else if(stage==='failed'){ title='Opening your current version'; line=['The update didn’t install. Details are in Settings, Behavior.']; run(3,50,[2]) }
  else {
    line=[updated ? `Updated to ${now}.` : later ? 'The update finishes in the background and installs next time.' : current ? 'You have the newest version.' : '']
    run(3,80,updated ? [] : [1,2])
  }
  // Set only on a change, so a screen reader hears each stage once.
  if($('usTitle').textContent!==title) $('usTitle').textContent=title
  $('usLine').setAttribute('aria-hidden',String(loading))
  $('usLine').replaceChildren(...line)
  $('usOpen').hidden=!(loading && offered)
}
