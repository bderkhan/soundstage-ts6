// Persistent "Microphone lost" cue while the chosen microphone is lost (after
// the warning toast is gone). One copy sits in the voice dock, a second in the
// call bar for layouts that hide the channel sidebar (CSS shows one). Both
// only open Voice settings on the Microphone list: choosing a microphone keeps
// you muted, and nothing here unmutes. Independent of the Speakers paused cue.
import {icon} from './icons.js'
const $=id=>document.getElementById(id)
const cues=[]
function cue(id){
  const node=document.createElement('button')
  node.type='button'; node.id=id; node.className='micCue'; node.hidden=true
  node.setAttribute('aria-haspopup','dialog')
  node.append(icon('mute'),Object.assign(document.createElement('span'),{textContent:'Microphone lost'}))
  node.onclick=()=>{
    $('prefs').click()
    if(!$('settings').open) return
    // Plugged in again: start on the offer to use it (ui/headset.js).
    ;($('headsetUse')?.checkVisibility() ? $('headsetUse') : $('input')).focus()
  }
  cues.push(node)
  return node
}
// lost: the chosen microphone is gone and a new explicit choice is required.
export function micCue(lost,label,remedy='Choose a microphone in Voice settings, then unmute.'){
  const detail=`${label} is disconnected or blocked. You are muted. ${remedy}`
  for(const node of cues){
    if(node.hidden===!lost && node.title===(lost?detail:'')) continue
    node.hidden=!lost
    node.title=lost?detail:''
    node.setAttribute('aria-label',lost?`Microphone lost: ${detail}`:'Microphone lost')
  }
}
document.querySelector('#sidebar footer .row')?.before(cue('micCue'))
$('callBar')?.append(cue('callMicCue'))
