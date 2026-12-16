// Channel facts: what to know about a room before joining it, as short plain
// strings. One source for the voice row's hover/focus detail, Channel info
// and the Ctrl+K switcher results.
//
// Input: a channel from the session snapshot (session.mjs): maxClients,
// maxUnlimited (true / false / missing), neededTalkPower (missing = not
// reported), isDefault, lifetime ('temporary' | 'semi' | 'permanent').
// Rules (TS6 audit §1): a people limit is shown only when the server says the
// room is limited ("Limit 4"), never as "2 of 4": the visible in-voice count
// is not the server's count of who holds a slot (Browse clients and hidden
// people occupy one too). Missing data gives no fact: never "unlimited",
// "open", "empty" or "anyone can talk" by inference. The password lock is the
// row's own glyph, so it is not repeated here.

const n=v=>Number(v).toLocaleString('en-US')

// ['Limit 4','Talk power 50','Default','Temporary'] (only the ones that apply).
export function factsOf(channel){
  const c=channel ?? {}, out=[]
  if(c.maxUnlimited===false && Number.isInteger(c.maxClients) && c.maxClients>=0) out.push(`Limit ${n(c.maxClients)}`)
  if(Number.isFinite(c.neededTalkPower) && c.neededTalkPower>0) out.push(`Talk power ${n(c.neededTalkPower)}`)
  if(c.isDefault===true) out.push('Default')
  if(c.lifetime==='temporary') out.push('Temporary')
  return out
}

// The server's placeholder topic for the built-in default channel.
export const topicOf=channel=>{
  const t=typeof channel?.topic==='string' ? channel.topic.trim() : ''
  return t==='Default Channel has no topic' ? '' : t
}

// One line of detail for a row's tooltip / accessible description:
// "Ranked tonight · Limit 4 · Talk power 50". '' when there is nothing to add.
export const detailOf=channel=>[topicOf(channel),...factsOf(channel)].filter(Boolean).join(' · ')

// Channel info rows (label, value) from an inspect answer (moderation.mjs):
// people limit, who may speak, lifetime. Unknown says so.
export function infoRows(d){
  const limit=d.maxUnlimited===true ? 'No limit'
    : d.maxUnlimited===false && Number.isInteger(d.maxClients) && d.maxClients>=0 ? `${n(d.maxClients)} ${d.maxClients===1?'person':'people'}`
    : 'Not reported'
  const talk=!Number.isFinite(d.neededTalkPower) ? 'Not reported'
    : d.neededTalkPower>0 ? `Talk power ${n(d.neededTalkPower)} or more · others can listen`
    : 'Anyone who can join'
  const life=({temporary:'Temporary · removed when the last person leaves',semi:'Semi-permanent · kept until the server restarts',permanent:'Permanent'})[d.lifetime] ?? 'Not reported'
  return [['People limit',limit],['Who can talk',talk],['Lifetime',life+(d.isDefault===true?' · default channel (new people land here)':'')]]
}
