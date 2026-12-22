// The deck's controls and sounds, run in the app page.
//   app: {$, api, state, voice, inVoice, whisper, clipThat, recorder, userPop,
//         aiAgents, server, choose, joinVoice, unmute, undeafen, back}
export function createDeckActions({engine,app}){
  const watchers=new Set()
  return {
    // Every control: [{id, name, line, icon, hold?, choice?:'channel'|'set'}].
    list:[],
    live:()=>({connected:!!app.state(),reason:null,playing:[],levels:{channel:engine.settings.broadcast,mine:engine.settings.monitor},actions:{}}),
    on(fn){ watchers.add(fn); return ()=>watchers.delete(fn) },
    // After every roster update.
    update(){},
    // {pad?, sound} | {pad, action, args}, down, forced?, key?
    async press(){ return {refused:'gone'} },
    async strip(){ return {error:'Unavailable'} },
    async preview(){ return {error:'Unavailable'} },
    async level(){ return {error:'Unavailable'} },
    // Decode-checks new sounds: {value:{ok:[id], refused:[{name,reason}]}}.
    async analyse(){ return {error:'Unavailable'} },
  }
}
