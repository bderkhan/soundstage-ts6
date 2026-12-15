// One spelling per TeamSpeak destination, shared by the page (saved servers)
// and the main process (server-passwords.mjs): host lower-cased without a
// trailing dot, default voice port 9987 added, IPv6 bracketed in its
// canonical form. Compares destinations, never server names. The original
// spelling still goes to the SDK (an omitted port, a raw IPv6 literal). URL
// credentials, paths and queries are refused, never parsed.
// undefined = not a valid address.
export function endpoint(address){
  if(typeof address!=='string') return
  address=address.trim()
  if(!address || address.length>256 || /[\s\p{Cc}\p{Bidi_Control}/?#@\\<>]/u.test(address)) return
  const parts=address.match(/^(?:\[([^[\]]+)\]|([^:[\]]+))(?::(\d+))?$/)
  const port=Number(parts?.[3]??9987)
  if(!Number.isInteger(port) || port<1 || port>65535) return
  let host=parts?.[1]??parts?.[2]??address
  if(host.includes(':')){
    try {host=new URL(`http://[${host}]`).hostname} catch {return}
  }else if(!parts) return
  else host=host.toLowerCase().replace(/\.$/,'')
  if(host) return `${host}:${port}`
}
