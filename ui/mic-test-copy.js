// Words for the microphone test (ui/mic-test.js), as pure functions of the
// state: what will happen before the press, and what is happening during it.
// They must be true in every state. "Live" is only what the app knows: your
// microphone is on, how it transmits, and whether the server lets you speak
// in this room (talk power). It never claims that someone heard you.
//   s = {connected, inVoice, muted, deaf, ptt, listen, room, paused}
export const isLive=s=>!!(s.connected && s.inVoice && !s.muted && !s.deaf)
function who(s){
  if(s.listen) return `You are listen only in ${s.room}: people there can’t hear you.`
  return s.ptt ? `You are live in ${s.room} with push to talk: people there hear you while you hold your key.`
    : `You are live in ${s.room}: people there hear you when you speak.`
}
export function beforeTest(s){
  if(!s.connected) return 'The test is private. You aren’t connected, so nothing is sent. The microphone opens only while testing.'
  if(!s.inVoice) return 'The test is private. Your voice is off here, so nothing is sent. The microphone opens only while testing.'
  if(!isLive(s)) return 'The test is private. Nothing is sent, and you stay muted when it ends.'
  return `${who(s)} Test privately mutes you first, sends nothing and leaves you muted. Monitor live mic changes nothing about what you send.`
}
function hearing(s,hear){
  if(!hear) return ''
  if(s.deaf) return ' You are deafened, so you won’t hear yourself.'
  if(s.paused) return ' Your speakers are paused, so you won’t hear yourself.'
  return ' Use headphones to avoid feedback.'
}
export function duringPrivate(s,hear){
  return (s.connected && s.inVoice ? 'Private test. Nothing is sent: voice, push to talk, whispers, sounds and Push-to-Ask are stopped. You stay muted when it ends.'
    : 'Private test. Nothing is sent.')+hearing(s,hear)
}
export function duringLive(s,hear){
  return `Monitoring. ${who(s)}`+hearing(s,hear)
}
