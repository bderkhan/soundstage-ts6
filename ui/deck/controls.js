// The deck's controls: what each is called and looks like. Plain data, so the
// deck window can use it too; what they do is in actions.js (app page only).
//   id     the pad's action. The same id as in Keybinds where it has a key there
//   name   in the library and the details. line: what it does
//   text   on the square while it is off (live.actions has the text of the moment)
//   hold   held down instead of pressed
//   choice what a square of it stores: args {server,id,path} for a channel,
//          {server,set,name} for a whisper set
export const CONTROLS=Object.freeze([
  {id:'mute',name:'Mute',text:'Mute mic',icon:'mic',line:'Mutes or unmutes your mic.'},
  {id:'deafen',name:'Deafen',text:'Deafen',icon:'headphones',line:'Stops all sound coming in and mutes you.'},
  {id:'away',name:'Away',text:'Away',icon:'clock',line:'Sets or clears Away.'},
  {id:'sbStop',name:'Stop all',text:'Stop all',icon:'square',line:'Stops every sound.'},
  {id:'clip',name:'Clip That',text:'Clip That',icon:'history',line:'Saves the last moments.'},
  {id:'clipKeep',name:'Keep clip',text:'Keep on my PC',icon:'hard-drive',line:'Stops a new clip from being posted.'},
  {id:'aiToggle',name:'AI',text:'Pause AI',icon:'bot',line:'Pauses or plays your AI agents.'},
  {id:'recToggle',name:'Record',text:'Record',icon:'disc-3',line:'Starts or stops recording.'},
  {id:'recPause',name:'Pause recording',text:'Pause rec',icon:'pause',line:'Pauses or resumes recording.'},
  {id:'channel',name:'Switch channel',text:'Switch channel',icon:'log-in',choice:'channel',line:'Moves you there.'},
  {id:'ptw',name:'Push-to-whisper',text:'Hold to whisper',icon:'ear',hold:true,line:'Hold it to whisper to your list.'},
  {id:'whisperSet',name:'Whisper set',text:'Whisper set',icon:'ear',hold:true,choice:'set',line:'Hold it to whisper to that set.'},
  {id:'commander',name:'Channel Commander',text:'Commander',icon:'megaphone',line:'Turns Channel Commander on or off.'},
].map(Object.freeze))
