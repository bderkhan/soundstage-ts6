// Ways for a Windows pop-up to leave: which window is active afterwards? (Wine and real Windows)
const {app,BrowserWindow,globalShortcut}=require('electron'),fs=require('fs'),path=require('path'),os=require('os'),{spawn}=require('child_process')
const txt=process.env.OUT.replace(/json$/,'txt'); const say=s=>{console.log(s);fs.appendFileSync(txt,s+'\n')}
for(const f of [txt,process.env.OUT]) fs.rmSync(f,{force:true})
app.setPath('userData',fs.mkdtempSync(path.join(os.tmpdir(),'leave-'))); app.on('window-all-closed',()=>{})
const sleep=ms=>new Promise(r=>setTimeout(r,ms)), answers=[]; let text=''
const io=spawn(process.env.GAME,['input'],{stdio:['pipe','pipe','ignore']})
io.stdout.on('data',d=>{text+=d;for(let i;(i=text.indexOf('\n'))>=0;text=text.slice(i+1))answers.shift()?.(text.slice(0,i).trim())})
const send=l=>new Promise(r=>{answers.push(r);io.stdin.write(l+'\n')}), active=async()=>(await send('active 1')).replace(/class=|pid=\d+ /g,'')
const ways={
  hide:w=>w.hide(),
  minHide:w=>{w.setOpacity(0);w.minimize();w.hide()},
  minWaitHide:async w=>{w.setOpacity(0);w.minimize();await sleep(80);w.hide()},
  minOnly:w=>{w.setOpacity(0);w.minimize()},
  blurHide:w=>{w.setOpacity(0);w.blur();w.hide()},
  blurOnly:w=>{w.setOpacity(0);w.blur()},
  lowBlurHide:w=>{w.setOpacity(0);w.setAlwaysOnTop(false);w.blur();w.hide()},
  lowHide:w=>{w.setOpacity(0);w.setAlwaysOnTop(false);w.hide()},
  lowMinHide:w=>{w.setOpacity(0);w.setAlwaysOnTop(false);w.minimize();w.hide()},
  noFocusHide:w=>{w.setOpacity(0);w.setFocusable(false);w.hide();w.setFocusable(true)},
  destroy:w=>w.destroy(),
  giveBack:w=>{w.setOpacity(0);w.minimize();const still=w.isFocused();let layer=false
    if(still){w.restore();w.setAlwaysOnTop(false);w.blur()
      if(BrowserWindow.getFocusedWindow()){ layer=true; w.setAlwaysOnTop(true,'screen-saver'); w.focus()
        for(let x=w,i=0;x&&x.getTitle()!=='APP'&&i<4;i++){ x.blur(); const next=BrowserWindow.getFocusedWindow(); if(next===x) break; x=next } }}
    w.hide();return layer?'through the top layer':still?'by blur':'by minimise'}, // as in deck-window.mjs,
}
app.whenReady().then(async()=>{
  const log=path.join(os.tmpdir(),'leave-game.log'); fs.rmSync(log,{force:true})
  const main=new BrowserWindow({x:60,y:60,width:700,height:500,title:'APP'}); await main.loadURL('data:text/html,<title>APP</title>'); await sleep(300)
  for(const top of [false,true]) {
  const game=spawn(process.env.GAME,['game',log,...(top?['top']:[])],{stdio:'ignore'}); await sleep(1500)
  await send('move 40 700'); await send('click 1 0 1'); await sleep(300); say((top?'ALWAYS-ON-TOP GAME: ':'NORMAL GAME: ')+await active())
  for(const overlay of [false,true]) {
    let o; if(overlay){ o=new BrowserWindow({x:10,y:10,width:200,height:60,show:false,frame:false,focusable:false,alwaysOnTop:true,skipTaskbar:true,title:'OVL'}); o.setIgnoreMouseEvents(true); o.showInactive(); o.setAlwaysOnTop(true,'screen-saver'); await sleep(200) }
    for(const [name,way] of Object.entries(ways)) {
      const got=[]
      for(let i=0;i<3;i++){
        const w=new BrowserWindow({x:500,y:300,width:536,height:360,show:false,frame:false,alwaysOnTop:true,skipTaskbar:true,title:'DECK'})
        await w.loadURL('data:text/html,<title>DECK</title>'); 
        // Inside a hotkey's handler, the way hotkeys.mjs comeForward does it: else Windows keeps the game in front.
        const show=()=>{ w.show(); w.setAlwaysOnTop(true,'screen-saver'); w.focus() }
        await new Promise(done=>{ if(!globalShortcut.register('F20',()=>{ show(); setImmediate(done) })) { show(); return done() } setTimeout(done,600); void send('keydown 131').then(()=>send('keyup 131')) })
        globalShortcut.unregister('F20'); await sleep(200)
        const before=await active(); const how=await way(w); await sleep(300)
        got.push((/^DECK/.test(before)?'':'(open: '+before+') ')+await active()+(how?' '+how:'')); if(!w.isDestroyed()) w.destroy(); await sleep(100)
        await send('move 40 700'); await send('click 1 0 1'); await sleep(200)
      }
      say(`${overlay?'overlay':'plain'} ${name}: ${[...new Set(got)].join(' | ')}`)
    }
    o?.destroy()
  }
  game.kill(); await sleep(500)
  }
  fs.writeFileSync(process.env.OUT,'[1]'); io.kill(); app.exit(0)
}).catch(e=>say(String(e.stack)))
