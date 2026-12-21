// A server refusal, explained (Wave 031 SPEC §4.6, `.dn` in ui/onair.css).
// Primary line: what didn't happen, in plain words. Second line: who decides
// or what to do. "Server details" (folded): the raw error code and the
// permission the server named, as main sent them ({code, permission, id}
// from moderation.mjs refusalDetail). Never a guess: no detail, no fold;
// a detail without a permission says the server didn't name one.
import {icon} from './icons.js'

// Error codes the page may show by name in details (beta15 wording).
const CODES={
  2568:'insufficient client permissions', 2570:'insufficient permission modify power',
  524:'client is flooding', 512:'invalid client ID', 768:'invalid channel ID', 770:'already member of channel',
  777:'channel maxclient reached', 778:'channel maxfamily reached', 779:'invalid channel order',
  1538:'invalid parameter', 2050:'file already exists', 2052:'file I/O error', 2567:'group has members',
}

// denial({title, text, detail, open}) -> element. title: the plain sentence
// (what didn't happen); text: who decides / what to do (optional).
export function denial({title, text, detail, open=false}){
  const node=document.createElement('div'), head=document.createElement('b')
  node.className='dn'; node.setAttribute('role','alert')
  head.textContent=title
  node.append(icon('alertCircle'),head)
  if(text){ const p=document.createElement('p'); p.textContent=text; node.append(p) }
  if(detail && typeof detail.code==='number'){
    const more=document.createElement('details'), summary=document.createElement('summary'), list=document.createElement('dl')
    more.open=open
    summary.append(icon('chevronRight'),'Server details')
    list.className='dn__raw'
    const row=(k,v)=>{ const dt=document.createElement('dt'), dd=document.createElement('dd'); dt.textContent=k; dd.textContent=v; list.append(dt,dd) }
    row('Error',`${detail.code}${CODES[detail.code] ? ` ${CODES[detail.code]}` : ''}`)
    if(typeof detail.permission==='string' && detail.permission) row('Missing',`${detail.permission}${Number.isInteger(detail.id) ? ` (${detail.id})` : ''}`)
    else if(Number.isInteger(detail.id)) row('Missing',`permission ${detail.id}`)
    else if(detail.code===2568) row('Missing','The server didn’t name the permission.')
    more.append(summary,list)
    node.append(more)
  }
  return node
}

// From an action result ({error, detail}) with a server name for the second
// line. Returns null when there was no error.
export function denialFrom(result,{server='This server',what}={}){
  if(!result?.error) return null
  const code=result.detail?.code
  const text=code===2568 || code===2570 ? `${server} decides who may do this. Ask an admin.`
    : code===524 ? undefined
    : code===undefined ? undefined : 'Nothing was changed.'
  return denial({title:what ? `${what}: ${result.error}` : result.error, text, detail:result.detail})
}
