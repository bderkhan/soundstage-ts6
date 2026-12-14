// Persistent "Speakers paused" cue while the chosen speakers are lost.
// One copy sits in the voice dock; a second sits in the call bar for layouts
// that hide the channel sidebar (CSS shows exactly one). Both open Voice
// settings on the Speakers list. Voice connection, mute and deafen state are
// never changed or implied here; only a confirmed explicit speaker choice in
// output.js clears the cue.
import {output} from './output.js'
import {icon} from './icons.js'
const $=id=>document.getElementById(id)
const cues=[]
function cue(id){
  const node=document.createElement('button')
  node.type='button'; node.id=id; node.className='speakerCue'; node.hidden=true
  node.setAttribute('aria-haspopup','dialog')
  node.append(icon('speaker'),Object.assign(document.createElement('span'),{textContent:'Speakers paused'}))
  node.onclick=()=>{
    $('prefs').click()
    // Voice settings opens on the microphone; start on the list that resumes playback.
    if($('settings').open) $('output').focus()
  }
  cues.push(node)
  return node
}
function update(){
  const paused=output.paused, {label}=output.chosen
  const detail=`${label} unavailable. Voice and stream audio are paused. Choose speakers in Voice settings.`
  for(const node of cues){
    node.hidden=!paused
    node.title=paused?detail:''
    node.setAttribute('aria-label',paused?`Speakers paused: ${detail}`:'Speakers paused')
  }
}
const dock=document.querySelector('#sidebar footer .row')
dock?.before(cue('speakerCue'))
$('callBar')?.prepend(cue('callSpeakerCue'))
output.watch(update)
update()
