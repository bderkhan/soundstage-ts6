const paths={
  folder:'M2 6a2 2 0 0 1 2-2h6l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z M2 10h20',
  file:'M5 3h9l5 5v13H5z M13 3v6h6M9 13h6M9 17h4',
  refresh:'M20 9a8 8 0 0 0-14-3L3 9m0-6v6h6M4 15a8 8 0 0 0 14 3l3-3m0 6v-6h-6',
  upload:'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  download:'M12 3v13m-5-5 5 5 5-5M4 15v5h16v-5',
  share:'M4 16H2V4h20v12h-2M12 21V9m-5 5 5-5 5 5',
  speaker:'M3 9h4l5-5v16l-5-5H3z M16 8a6 6 0 0 1 0 8 M19 5a10 10 0 0 1 0 14',
  speakerOff:'M3 9h4l5-5v16l-5-5H3z M16 9l6 6M22 9l-6 6',
  hash:'M9 3 5 21M19 3l-4 18M3 9h18M2 15h18',
  lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3',
  down:'m6 9 6 6 6-6',
  mic:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 10v1a7 7 0 0 0 14 0v-1M12 18v4',
  mute:'M9 5a3 3 0 0 1 6 0v5M9 9v2a3 3 0 0 0 4 3M5 10v1a7 7 0 0 0 11 6M19 12v-2M12 18v4M2 2l20 20',
  headphones:'M3 16v-4a9 9 0 0 1 18 0v4M3 14h4v7H5a2 2 0 0 1-2-2zM21 14h-4v7h2a2 2 0 0 0 2-2z',
  settings:'M10 2h4l1 3 3 1 3-1 2 4-3 2v3l2 2-2 3-3-1-2 1-1 3h-4l-1-3-3-1-2 1-2-3 2-2v-3L1 9l2-4 3 1 3-1zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  people:'M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 21v-1a6 5 0 0 1 6-5h4a6 5 0 0 1 6 5v1M18 5a4 4 0 0 1 0 7M19 15q3 1 3 5',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  chat:'M3 4h18v13H9l-6 4zM7 9h10M7 12h6',
  phone:'M2 15q10-9 20 0l-2 4-5-2v-3H9v3l-5 2zM9 3l6 6M15 3 9 9',
  send:'M3 3l19 9-19 9 3-9z M6 12h15',
  bars:'M4 20v-3M9 20v-7M14 20V9M19 20V5',
  megaphone:'M3 10v4a1 1 0 0 0 1 1h3l7 5V4L7 9H4a1 1 0 0 0-1 1zM18 9a3 3 0 0 1 0 6M7 15l1.5 5h3L10 16',
  close:'M6 6l12 12M18 6 6 18',
  copy:'M9 9h11v11H9zM5 15H4V4h11v1',
  quote:'M10 6H4v6h5q0 4-5 6M20 6h-6v6h5q0 4-5 6',
  plus:'M12 5v14M5 12h14'
}
export function icon(name){
  const ns='http://www.w3.org/2000/svg'
  const svg=document.createElementNS(ns,'svg'), path=document.createElementNS(ns,'path')
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true')
  svg.setAttribute('class','icon'); path.setAttribute('d',paths[name]);svg.append(path)
  return svg
}
// Update a button's icon in place. Replacing the <svg> between a press and its
// release would drop the click (the pressed node leaves the document).
export function glyph(button,name,label){
  const svg=button.childNodes.length===1 ? button.firstElementChild : null
  const path=svg?.getAttribute('class')==='icon' ? svg.firstElementChild : null
  if(path){ if(path.getAttribute('d')!==paths[name]) path.setAttribute('d',paths[name]) }
  else button.replaceChildren(icon(name))
  if(button.title!==label) button.title=label
  if(button.getAttribute('aria-label')!==label) button.setAttribute('aria-label',label)
}
