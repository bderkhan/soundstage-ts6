// Words for the mic check (ui/mic-test.js), as pure functions of the state:
// what each choice will do before the press, and what is happening during it.
// They must be true in every state. "Hears you" is only what the app knows:
// your microphone is on, how it transmits, and whether the server lets you
// speak in this room (talk power). It never claims that someone heard you.
//   s = {connected, inVoice, muted, deaf, ptt, listen, room, paused}
export const isLive=s=>!!(s.connected && s.inVoice && !s.muted && !s.deaf)
const inRoom=s=>!!(s.connected && s.inVoice)
// Each choice's explanation: [text, the words that matter most, text].
export function privateChoice(s){
  if(!s.connected) return ['Plays your voice back only to you. You aren’t connected, so ','nothing is sent','.']
  if(!s.inVoice) return ['Plays your voice back only to you. Your voice is off here, so ','nothing is sent','.']
  return ['Stops sending your voice, then plays it back only to you. You stay muted when it ends.','','']
}
export function liveChoice(s){
  if(!inRoom(s)) return ['For when you’re in voice with your mic on.','','']
  const first=isLive(s)?'Plays your mic back to you. ':'Needs your mic on. '
  if(s.listen) return [first+'You’re listen only: ',`${s.room} can’t hear you`,'.']
  return [first,`${s.room} still hears you`,s.ptt?' while you hold your key.':' when your mic is open.']
}
// While it runs: {title, text}.
function hearing(s,hear){
  if(s.deaf) return 'You’re deafened, so you won’t hear it. Watch the meter.'
  if(s.paused) return 'Your speakers are paused, so you won’t hear it. Watch the meter.'
  return hear?'':'Say something and watch the meter.'
}
export function duringPrivate(s,hear){
  return {title:inRoom(s)?`Private check · ${s.room} can’t hear you`:'Private check · Nothing is sent',
    text:(hearing(s,hear) || 'Say something. You’ll hear it about a second later. Use headphones to avoid an echo.')
      +(inRoom(s)?' Whispers, sounds and Push-to-Ask are stopped too.':'')}
}
export function duringLive(s,hear){
  return {title:s.listen?`Listen only · ${s.room} can’t hear you`:`Mic on · ${s.room} hears you${s.ptt?' while you hold your key':''}`,
    text:hearing(s,hear) || 'You hear your own mic as you talk. Use headphones to avoid feedback.'}
}
