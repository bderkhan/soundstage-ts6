// Pop-outs brought here from a screen that went away (detached.mjs). Shown in
// the app's one toast stack (ui/clip-that.js), so notices never overlap.
const NS='http://www.w3.org/2000/svg'
const el=(tag,name,text='')=>{ const node=document.createElement(tag); node.className=name; node.textContent=text; return node }
function mark(d){
  const svg=document.createElementNS(NS,'svg'), path=document.createElementNS(NS,'path')
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('class','icon ic'); svg.setAttribute('aria-hidden','true')
  path.setAttribute('d',d); svg.append(path)
  return svg
}
let drop=()=>{}
function show(count){
  drop()
  const one=count===1, node=el('div','oa-toast'), head=el('div','oa-toast__hd'), close=el('button','oa-icbtn x')
  let timer=0
  const done=drop=()=>{ clearTimeout(timer); node.remove() }
  const arm=()=>{ clearTimeout(timer); timer=setTimeout(()=>{ if(node.matches(':hover,:focus-within')) arm(); else done() },6000) }
  node.setAttribute('role','status')
  close.type='button'; close.title='Dismiss'; close.setAttribute('aria-label','Dismiss')
  close.append(mark('M18 6 6 18M6 6l12 12'))
  close.onclick=done
  head.append(mark('M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 21h8M12 17v4'),
    el('span','ct-title',`${count} pop-out${one?' was':'s were'} on a screen that’s gone`),close)
  node.append(head,el('p','',one?'It’s back on this screen. Plug the screen in again to put it back where it was.'
    :'They’re back on this screen. Plug the screen in again to put them back where they were.'))
  node.addEventListener('mouseleave',arm); node.addEventListener('focusout',arm)
  node.addEventListener('keydown',e=>{ if(e.key==='Escape'){ e.stopPropagation(); done() } })
  let stack=document.querySelector('.ct-toasts')
  if(!stack){ document.body.append(stack=el('div','ct-toasts')); stack.setAttribute('aria-live','polite') }
  stack.append(node)
  // The stack finds its corner beside the call strip on resize.
  dispatchEvent(new Event('resize'))
  arm()
}
window.stage.popoutsEvents?.(({orphaned}={})=>{ if(orphaned===0) drop(); else if(Number.isSafeInteger(orphaned) && orphaned>0) show(orphaned) })
