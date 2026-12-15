// "Updating vA to vB": versions come from this page's own query string
// (set by updater.mjs), shown as text only.
import {icon} from './icons.js'
const VERSION=/^[0-9A-Za-z.-]{1,64}$/
const q=new URLSearchParams(location.search), from=q.get('from'), to=q.get('to')
const line=document.getElementById('usVersion')
if(VERSION.test(from ?? '') && VERSION.test(to ?? '')){
  const next=document.createElement('b')
  next.textContent=`v${to}`
  line.append(`v${from} to `,next)
}
for(const li of document.querySelectorAll('.sh-steps li[data-icon]')){
  const svg=icon(li.dataset.icon)
  svg.setAttribute('class','icon ic')
  svg.setAttribute('aria-hidden','true')
  li.prepend(svg)
}
