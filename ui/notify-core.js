// One notification decision (Wave 030, audit §1 "Game in focus"). Pure: no
// DOM, storage or IPC, so the whole table runs in Node. Every incoming
// message and poke passes through decide() once, at arrival, and gets at
// most one sound and one visual alert. Nothing is queued: a message that
// came in while a conversation was snoozed, or Quiet mode was on, stays
// unread and never alerts later.

export const MODES=Object.freeze(['all','mentions','off'])
export const SNOOZES=Object.freeze(['1h','8h','tomorrow','open'])
export const OPEN_ENDED=8.64e15  // 'open': until you turn it back on (the last valid date)

// When a snooze chosen at `now` ends. Tomorrow is the next calendar day at
// 8:00 local time.
export function snoozeUntil(kind,now=Date.now()){
  if(kind==='1h') return now+3600000
  if(kind==='8h') return now+8*3600000
  if(kind==='open') return OPEN_ENDED
  if(kind!=='tomorrow') return 0
  const d=new Date(now)
  return new Date(d.getFullYear(),d.getMonth(),d.getDate()+1,8).getTime()
}

// A conversation's setting at this moment: {mode, until} -> what applies.
export function roomMode(pref,now=Date.now()){
  if(pref?.until>now) return 'snoozed'
  return MODES.includes(pref?.mode) ? pref.mode : 'all'
}

// event: {kind:'dm'|'channel'|'server'|'poke', mention, own}
// room:  'all' | 'mentions' | 'off' | 'snoozed' (roomMode; pokes have no room)
// s:     quiet       Quiet mode / do not disturb
//        sounds      notification sounds can play (on, not deafened, not muted
//                    by Streamer Mode)
//        reading     this conversation is in front of you, at its newest message
//        onScreen    this conversation is on screen in the focused window
//        focused     the Soundstage window has focus
//        modal       a dialog covers the window (an in-app toast is unreachable)
//        toasts      message alerts inside Soundstage are on
//        overlay     the overlay is open with chat toasts on
//        native      desktop notifications are on and supported
//        armed       Streamer Mode is on
//        hideDM      Streamer Mode is on and hides direct message text
//        streaming   Streamer Mode is armed, or you are sharing your screen
//        hideText    desktop notifications are set to hide names and text
//        overlayText the overlay is set to show message text
// Returns {sound:null|'dm'|'mention'|'server'|'poke',
//          visual:null|'toast'|'overlay'|'native',
//          show:'full'|'author'|'none', why}
// show is how much may leave this page: 'none' = no author and no text.
export function decide(event,room,s){
  const none=why=>({sound:null,visual:null,show:'none',why})
  const {kind,mention=false}=event
  if(event.own) return none('own')
  if(s.quiet) return none('quiet')
  if(kind!=='poke'){
    if(room==='snoozed') return none('snoozed')
    if(room==='off') return none('off')
    if(room==='mentions' && !mention) return none('mentions only')
    if(s.reading) return none('reading')
  }
  // A channel message that does not name you shows, but makes no sound.
  const sound=!s.sounds ? null : kind==='dm' || kind==='poke' ? kind : mention ? 'mention' : kind==='server' ? 'server' : null
  let visual=null
  if(kind==='poke'){
    // The poke dialog is the in-app alert, always shown (ui/moderation.js).
    if(!s.focused) visual=s.overlay ? 'overlay' : s.native ? 'native' : null
  }else if(!s.onScreen){
    // In the app, a channel message that is not for you only counts as unread.
    const direct=kind!=='channel' || mention
    if(s.focused) visual=s.toasts && direct && !s.modal ? 'toast' : s.overlay ? 'overlay' : null
    else visual=s.overlay ? 'overlay' : s.native ? 'native' : null
  }
  return {sound,visual,show:visual ? reveal(kind,visual,s) : 'none',why:'alert'}
}
// What an alert may carry. The main process checks the same rules again
// (overlay.mjs, notifications.mjs).
function reveal(kind,visual,s){
  const secret=kind==='dm' || kind==='poke'
  if(visual==='native') return s.streaming || s.hideDM || s.hideText ? 'none' : 'full'
  // Over the game or stream, Streamer Mode always hides names and words. In
  // this window private messages carry nothing, room messages who wrote.
  if(visual==='overlay' && s.armed) return 'none'
  if(s.hideDM) return secret ? 'none' : 'author'
  return visual==='overlay' && !s.overlayText ? 'author' : 'full'
}
