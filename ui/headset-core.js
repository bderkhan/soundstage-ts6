// Pairing a headset's microphone and speakers, as pure functions of an
// enumerateDevices() list (ui/headset.js applies the result). Same groupId
// first (Chromium: the same physical device), then the device's own name in
// the labels. A pair found by name only, or with more than one equally good
// speaker entry, is marked sure:false and the page says so.
const PSEUDO=new Set(['default','communications'])
export const real=d=>!!d.deviceId && !PSEUDO.has(d.deviceId)
const HANDS_FREE=/hands-?free|\bhfp\b|\bhsp\b|headset head unit/i
const TAIL=/\s+(?:analog|digital|stereo|mono|surround[\s\d.]*|iec958|\(iec958\)|multichannel|input|output|source|sink|hands-?free(?:\s+ag\s+audio)?|ag\s+audio)$/i
// "Headset Microphone (2- Jabra Evolve2 65) (0b0e:24c7)" -> "Jabra Evolve2 65";
// "USB Headset Analog Stereo" -> "USB Headset".
export function deviceName(label){
  let name=String(label??'').replace(/^(?:default|communications)\s+-\s+/i,'').replace(/\s*\((?:[0-9a-f]{4}:[0-9a-f]{4}|bluetooth)\)\s*$/i,'').trim()
  const inside=/^[^(]*?\s*\((.+)\)$/.exec(name)
  if(inside) name=inside[1].trim()
  name=name.replace(/^\d+-\s*/,'')
  for(let was; was!==name && name;){ was=name; name=name.replace(TAIL,'').trim() }
  return name
}
const ROLE=new Set(['microphone','mic','headset','headphones','headphone','earphone','earphones','speaker','speakers','line','in','out','chat','game','default','system'])
const words=label=>deviceName(label).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
// A name that only says what it is ("Microphone", "Speakers") identifies nothing.
export function sameName(a,b){
  const own=list=>list.filter(w=>!ROLE.has(w)).join(' ')
  const x=own(words(a)), y=own(words(b))
  return !!x && x===y
}
function fit(mic,speaker){
  return (HANDS_FREE.test(mic.label)===HANDS_FREE.test(speaker.label) ? 2 : 0)+(sameName(mic.label,speaker.label) ? 1 : 0)
}
// [{key, name, sure, input:{id,label}, output:{id,label}}]
export function pairs(devices){
  const mics=devices.filter(d=>d.kind==='audioinput' && real(d)), speakers=devices.filter(d=>d.kind==='audiooutput' && real(d))
  const found=[], taken=new Set()
  const add=(mic,speaker,sure)=>{
    taken.add(speaker.deviceId)
    found.push({key:mic.deviceId+'|'+speaker.deviceId,name:deviceName(mic.label) || deviceName(speaker.label) || 'Headset',sure,
      input:{id:mic.deviceId,label:mic.label},output:{id:speaker.deviceId,label:speaker.label}})
  }
  const rest=[]
  for(const mic of mics){
    const group=mic.groupId ? speakers.filter(s=>s.groupId===mic.groupId).map(s=>[fit(mic,s),s]).sort((a,b)=>b[0]-a[0]) : []
    if(group.length) add(mic,group[0][1],group.length===1 || group[0][0]>group[1][0])
    else rest.push(mic)
  }
  for(const mic of rest){
    const same=speakers.filter(s=>!taken.has(s.deviceId) && sameName(mic.label,s.label))
    if(same.length===1 && rest.filter(m=>sameName(m.label,same[0].label)).length===1) add(mic,same[0],false)
  }
  // Two microphones on one device: tell them apart by their full labels.
  for(const p of found) if(found.some(q=>q!==p && q.name===p.name)) p.option=`${p.name} · ${p.input.label}`
  return found
}
// The device the system default really is, or null when the system does not say.
export function systemDefault(devices,kind){
  const d=devices.find(d=>d.kind===kind && d.deviceId==='default')
  if(!d) return null
  const named=/^default\s+-\s+(.+)$/i.exec(d.label)?.[1]
  const match=devices.filter(x=>x.kind===kind && real(x) && (named ? x.label===named : d.groupId && x.groupId===d.groupId))
  return match.length===1 ? match[0].label : named ?? null
}
// Which of the three answers describes the current choice.
export function routeOf({strict,separate,input,output}){
  if(strict) return 'headset'
  return separate || input.id || output.id ? 'separate' : 'system'
}
// A lost route's own device is listed again: {input?, output?} to offer, else
// null. Only offered, never applied by itself. A strict headset that came
// back under new ids is recognised by its name when exactly one pair has it.
export function returned(devices,{input,output,strict}){
  const at=(kind,route)=>route.ready ? null : route.id ? devices.find(d=>d.kind===kind && d.deviceId===route.id) ?? null : devices.some(d=>d.kind===kind) ? {deviceId:'',label:'System default'} : null
  const pick=d=>d && {id:d.deviceId,label:d.label}
  const back={input:pick(at('audioinput',input)),output:pick(at('audiooutput',output))}
  if(strict && ((!input.ready && !back.input) || (!output.ready && !back.output))){
    const same=pairs(devices).filter(p=>p.name===strict.name)
    if(same.length===1) return {input:same[0].input,output:same[0].output,name:strict.name}
  }
  if(!back.input && !back.output) return null
  return {...(back.input && {input:back.input}),...(back.output && {output:back.output}),name:strict?.name ?? deviceName((back.input ?? back.output).label)}
}
