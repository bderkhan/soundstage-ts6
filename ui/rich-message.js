// Keep delimiters in the text flow for native selection and plain-text copy.
function marker(text){
  const node=document.createElement('span')
  node.className='richMark'
  node.textContent=text
  return node
}

// Web addresses only. Anything else (javascript:, file:, data:, vbscript:,
// credentials, bad hosts) stays plain text. Nothing is fetched or previewed.
export function webAddress(text){
  if(typeof text!=='string' || text.length>2048 || /[\s\x00-\x1f\x7f]/.test(text)) return null
  let url
  try {url=new URL(text)} catch {return null}
  if((url.protocol!=='https:' && url.protocol!=='http:') || url.username || url.password || !url.hostname) return null
  return url
}
const word=/[\p{L}\p{N}_]/u
// Own nickname as @nick (any case) or as an exact standalone token.
export function mentions(text,nick){
  if(typeof nick!=='string' || nick.length<2 || !text) return []
  // Case folding that changes lengths would misplace ranges: exact case then.
  const fold=text.toLowerCase().length===text.length && nick.toLowerCase().length===nick.length
  const found=[], lower=fold?text.toLowerCase():text, key=fold?nick.toLowerCase():nick
  for(let i=lower.indexOf(key);i!==-1;i=lower.indexOf(key,i+key.length)){
    const end=i+key.length, at=text[i-1]==='@' && !word.test(text[i-2]||'')
    if(word.test(text[end]||'') || (!at && (word.test(text[i-1]||'') || text[i-1]==='@' || text.slice(i,end)!==nick))) continue
    found.push([at?i-1:i,end])
  }
  return found
}
// Never inside code, markup or a web address (clickable or not).
function highlight(body,nick){
  const walk=document.createTreeWalker(body,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement.closest('code,.richMark,.richLink,.richAddr')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT})
  const nodes=[]
  while(walk.nextNode()) nodes.push(walk.currentNode)
  for(const node of nodes){
    const ranges=mentions(node.data,nick)
    for(const [start,end] of ranges.reverse()){
      const tail=node.splitText(start)
      tail.splitText(end-start)
      const mark=document.createElement('span')
      mark.className='richMention'
      tail.replaceWith(mark); mark.append(tail)
    }
    if(ranges.length) body.mentioned=true
  }
}
// Links off: the address stays plain text in a bare span, so a mention is
// never found inside it and the Links filter still knows it is there.
function plainAddress(text){
  if(!webAddress(text)) return text
  const node=document.createElement('span')
  node.className='richAddr'
  node.textContent=text
  return node
}
function link(text){
  const url=webAddress(text)
  if(!url) return text
  const node=document.createElement('span')
  node.className='richLink'
  node.setAttribute('role','link')
  node.tabIndex=0
  node.title=`Open ${url.host} in your browser (asks first)`
  node.textContent=text
  return node
}

const styles={'**':'strong','***':'strong','*':'em','_':'em','~~':'s'}
function inline(parent,line,links){
  // A matching backtick run consumes its entire span before we look for emphasis.
  // A web address is consumed whole; trailing punctuation stays outside it.
  const tokens=/\\[\\`*_~]|(`{1,3})(?!`)(.+?)(?<!`)\1(?!`)|(?<![\w@:/.-])(https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?*_~)\]}])|`+|\*+|_+|~+/gi
  const open=[]
  let start=0
  for(const match of line.matchAll(tokens)){
    const [token,ticks,literal,address]=match, i=match.index, end=i+token.length
    if(address){
      parent.append(line.slice(start,i),links?link(address):plainAddress(address))
      start=end
      continue
    }
    if(ticks){
      const code=document.createElement('code')
      code.textContent=literal
      parent.append(line.slice(start,i),marker(ticks),code,marker(ticks))
      start=end
      continue
    }
    if(!styles[token]) continue
    // Only replace a literal opener once it has a closer. At most one open
    // delimiter per style token; unmatched or crossing marks stay plain text.
    const before=line[i-1]||'', after=line[end]||''
    const index=open.findIndex(entry=>entry.token===token)
    if(index!==-1 && /\S/.test(before) && !(token==='_' && /\w/.test(after))){
      parent.append(line.slice(start,i))
      const opener=open[index].node, formatted=document.createElement(styles[token])
      if(token==='***') formatted.append(document.createElement('em'))
      const content=formatted.firstChild || formatted
      while(opener.nextSibling) content.append(opener.nextSibling)
      opener.replaceWith(marker(token),formatted,marker(token))
      open.length=index
    }else if(index===-1 && /\S/.test(after) && !(token==='_' && /\w/.test(before))){
      const node=document.createTextNode(token)
      parent.append(line.slice(start,i),node)
      open.push({token,node})
    }else continue
    start=end
  }
  parent.append(line.slice(start))
}

function fence(lines,start,end){
  const block=document.createElement('span'), code=document.createElement('code')
  const content=lines.slice(start+2,end)
  const newline=content.pop() || ''
  block.className='richBlock'
  code.className='richFence'
  code.textContent=content.join('')
  block.append(marker(lines[start]+lines[start+1]),code,marker(newline+lines[end]))
  return block
}

// Message decorators (e.g. ui/clip-card.js): fn(body, {text, message, links,
// mention}) runs on every rendered message after formatting and may add DOM
// nodes built with createElement/textContent only (never markup strings). It
// should leave the original text in place (selectable, copyable). A decorator
// that throws is skipped for that message. Returns an unregister function.
const decorators=new Set()
export function registerDecorator(fn){
  if(typeof fn!=='function') throw new TypeError('A decorator is a function')
  decorators.add(fn)
  return ()=>{decorators.delete(fn)}
}

// options.links: clickable web addresses; options.mention: own nickname to
// highlight (sets body.mentioned). Both only wrap text, never change it.
// options.message: the chat message being rendered, for decorators.
export function richMessage(text,{links=false,mention,message}={}){
  const body=format(text,links)
  if(mention) highlight(body,mention)
  for(const fn of [...decorators]){
    try { fn(body,{text,message,links,mention}) } catch { /* the message renders without it */ }
  }
  return body
}
// What a received message holds for the reader, decided once at arrival so
// the highlight, the Mentions me filter and the mention sound agree (Wave
// 029): mention = the given nickname outside code, markup and web addresses,
// exactly where richMessage would highlight it; links = parsed http(s)
// addresses outside code, whether or not links are clickable. Nothing is
// fetched; decorators do not run.
export function analyze(text,nick){
  if(typeof text!=='string' || !text) return {mention:false,links:false}
  const body=format(text,false)
  if(nick) highlight(body,nick)
  return {mention:!!body.mentioned,links:!!body.querySelector('.richAddr')}
}
function format(text,links){
  const body=document.createElement('p')
  body.className='richMessage'
  // Keep the separators themselves, including CRLF and trailing blank lines.
  const lines=text.split(/(\r\n?|\n)/)
  let quoting=false
  for(let i=0;i<lines.length;i+=2){
    if(i) body.append(lines[i-1])
    const line=lines[i]
    if(/^```[ \t]*[\w#+.-]*[ \t]*$/.test(line)){
      let end=i+2
      while(end<lines.length && !/^```[ \t]*$/.test(lines[end])) end+=2
      if(end>=lines.length){
        body.append(lines.slice(i).join(''))
        break
      }
      body.append(fence(lines,i,end))
      i=end
      continue
    }
    const prefix=line.match(/^(>>>|>)(?:[ \t]|$)/)
    if(prefix?.[1]==='>>>') quoting=true
    if(prefix || quoting){
      const quote=document.createElement('span')
      quote.className='richQuote'
      if(prefix) quote.append(marker(prefix[0]))
      inline(quote,line.slice(prefix?.[0].length),links)
      body.append(quote)
    }else inline(body,line,links)
  }
  return body
}
