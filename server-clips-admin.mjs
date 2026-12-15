// Admin clip sharing (IPC 'server-clips'), plan-media-studio-026 addendum
// 026b §B3. The server's permissions are the only truth; nothing here keeps
// a hidden server-side flag, and nothing is written without the admin's
// click (the preload gates every change on a live user gesture).
//
//   "Members can share clips"   i_ft_file_upload_power 25 + i_ft_directory_create_power 25
//   "Members can delete files"  i_ft_file_delete_power 25 (separate, off by default:
//                               TS6 has no file ownership, so anyone in the group
//                               can delete anyone's files)
//   "Upload limit per member"   i_ft_quota_mb_upload_per_client in MB or -1. It is
//                               NEVER deleted: without it every upload fails with
//                               2069 (verified, probe 5); it goes back to the value
//                               it had.
// Turning a switch on first records the group's exact previous rows (value,
// negated, skip, or absent) in <userData>/server-clips.json (0600, per server
// and group, no secrets); turning it off restores exactly that and re-reads
// the group to prove it. Every write is followed by a re-read.
import {createHmac, randomBytes} from 'node:crypto'
import {mkdir, open, readFile, rename, unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {addServerGroupPermission, addServerGroupPermissions, deleteServerGroupPermissions, ErrorCode, floodWaitMs, getOwnPermissions, GroupType, listServerGroupPermissions, listServerGroups} from '@honeybbq/teamspeak'
import {serverIdentity} from './protocol-handler.mjs'

const POWER=25
const SWITCHES={share:['i_ft_file_upload_power','i_ft_directory_create_power'],delete:['i_ft_file_delete_power']}
const QUOTA='i_ft_quota_mb_upload_per_client'
const NEEDED_MODIFY='i_group_needed_modify_power'
const OWN=['i_group_modify_power','i_permission_modify_power','b_permission_modify_power_ignore']
const NAMES=[...SWITCHES.share,...SWITCHES.delete,QUOTA,NEEDED_MODIFY]
const QUOTA_MAX=1048576
const FILE='server-clips.json'
class Refused extends Error {}
const options=s=>({signal:s.abort.signal,timeoutMs:8000})
const sgidText=v=>typeof v==='string' && /^\d{1,10}$/.test(v)
const text=(v,max)=>typeof v==='string' ? v.slice(0,max) : ''
const activity={reads:0,writes:0,restores:0}
export const serverClipsActivity=()=>({...activity})

function explain(err) {
  if (err instanceof Refused) return err.message
  if (err?.code===ErrorCode.PermissionsClientInsufficient || err?.code===2570) return 'Your server role can’t change this.'
  if (err?.code===ErrorCode.PermissionInvalidPermID) return 'This server doesn’t know one of these permissions. Nothing was changed.'
  const wait=floodWaitMs(err)
  if (wait!==undefined) return `TeamSpeak is limiting requests from this client. Try again in ${Math.max(1,Math.ceil(wait/1000))} s.`
  return 'The server did not answer. Check the connection and try again.'
}

export function installServerClipsAdmin({trusted,session,userData}) {
  const file=join(userData,FILE)
  let store=null      // {v, salt, servers:{key:{dismissed, groups:{sgid:{share,delete,quota}}}}}
  const ids=new WeakMap()   // session -> Map(permission id string -> name)
  const busy=new WeakSet()

  async function load() {
    if (store) return store
    try {
      const raw=JSON.parse(await readFile(file,'utf8'))
      if (raw?.v===1 && /^[0-9a-f]{64}$/.test(raw.salt) && raw.servers && typeof raw.servers==='object') store=raw
    } catch { /* none yet, or unreadable: start empty (nothing written until a change) */ }
    return store??={v:1,salt:randomBytes(32).toString('hex'),servers:{}}
  }
  async function persist() {
    await mkdir(userData,{recursive:true})
    const temp=`${file}.${randomBytes(6).toString('hex')}.tmp`
    const handle=await open(temp,'wx',0o600)
    try { await handle.writeFile(JSON.stringify(store)); await handle.sync() } finally { await handle.close() }
    await rename(temp,file).catch(async err=>{ await unlink(temp).catch(()=>{}); throw err })
  }
  async function server(s) {
    const st=await load(), who=serverIdentity(s.client)
    if (!who) throw new Refused('This server can’t be identified. Reconnect and try again.')
    const key=createHmac('sha256',Buffer.from(st.salt,'hex')).update(who).digest('hex').slice(0,32)
    return st.servers[key]??={dismissed:false,groups:{}}
  }

  // Permission ids differ between server builds: learn them by name (admins can).
  async function names(s) {
    let map=ids.get(s)
    if (map) return map
    map=new Map()
    // One name per permget: a batch fails as a whole if one row is missing.
    for (const name of NAMES) {
      try { for (const p of await getOwnPermissions(s.client,[{name}],options(s))) map.set(String(p.id),p.name) }
      catch (err) { if (err?.code===ErrorCode.PermissionsClientInsufficient || floodWaitMs(err)!==undefined) throw err }
    }
    ids.set(s,map)
    return map
  }
  // The group's full permission list, and the rows this feature manages.
  async function read(s,sgid) {
    activity.reads++
    const map=await names(s)
    const rows=await listServerGroupPermissions(s.client,BigInt(sgid),options(s))
    const all=rows.map(r=>({name:r.permission?.name ?? map.get(String(r.permission?.id)) ?? `#${r.permission?.id}`,value:r.value,negated:!!r.negated,skip:!!r.skip}))
    const row=name=>{ const r=all.find(x=>x.name===name); return r ? {value:r.value,negated:r.negated,skip:r.skip} : null }
    return {all,row}
  }
  // The caller's own modify powers. Guests get 2568 on permget: not an admin.
  async function admin(s) {
    const own={}
    for (const name of OWN) {
      try { for (const p of await getOwnPermissions(s.client,[{name}],options(s))) own[p.name]=p.value }
      catch (err) { if (err?.code===ErrorCode.PermissionsClientInsufficient) return null; if (floodWaitMs(err)!==undefined) throw err }
    }
    return own
  }
  async function groups(s) {
    const list=await listServerGroups(s.client,options(s))
    return list.filter(g=>g.type===GroupType.Regular).map(g=>({id:String(g.id),name:text(g.name,64),guest:g.name==='Guest'}))
  }
  const on=(row)=>!!row && !row.negated && row.value>=POWER
  function describe(g,row,snap,own) {
    const share=SWITCHES.share.map(row), del=row(SWITCHES.delete[0]), quota=row(QUOTA)
    const needed=row(NEEDED_MODIFY)?.value ?? 0
    const canChange=own.b_permission_modify_power_ignore===1 || ((own.i_group_modify_power ?? 0)>=needed && (own.i_permission_modify_power ?? 0)>=POWER)
    const set=share.filter(r=>r && r.value>0 && !r.negated).length
    return {
      group:g, canChange,
      share:{state:share.every(on) ? 'on' : set ? 'custom' : 'off',upload:share[0]?.value ?? null,mkdir:share[1]?.value ?? null,of:`${share.filter(on).length} of 2 set`},
      delete:{state:on(del) ? 'on' : 'off',value:del?.value ?? null},
      quota:{mb:quota?.value ?? null,previous:snap?.quota ? (snap.quota[QUOTA]?.value ?? -1) : null},
      saved:{share:!!snap?.share,delete:!!snap?.delete,quota:!!snap?.quota},
      // What "Members can share clips" would change, for the one-click card.
      changes:SWITCHES.share.filter((n,i)=>!on(share[i])).map((n,i)=>({group:g.name,permission:n,from:row(n)?.value ?? null,to:POWER})),
    }
  }
  async function state(s,arg) {
    const own=await admin(s)
    if (!own) return {admin:false,note:'Only server admins can change who shares clips.'}
    const list=await groups(s)
    const g=sgidText(arg?.sgid) ? list.find(x=>x.id===arg.sgid) : list.find(x=>x.guest) ?? list[0]
    if (!g) throw new Refused('Choose a group from the list.')
    const srv=await server(s), {row}=await read(s,g.id)
    const view=describe(g,row,srv.groups[g.id],own)
    return {admin:true,groups:list,...view,dismissed:srv.dismissed,setup:view.canChange && g.guest && view.share.state!=='on' && !srv.dismissed}
  }

  // Turn a switch on: remember the rows as they are, raise what is below 25.
  async function enable(s,sgid,key) {
    const g=await checked(s,sgid), srv=await server(s)
    const before=await read(s,g.id)
    const raise=SWITCHES[key].filter(n=>!on(before.row(n)))
    if (!raise.length) return {changed:[],...await after(s,g)}
    const snaps=srv.groups[g.id]??={}
    // Keep the oldest record: it is the group as it was before Soundstage.
    if (!snaps[key]) { snaps[key]=Object.fromEntries(SWITCHES[key].map(n=>[n,before.row(n)])); await persist() }
    activity.writes++
    await addServerGroupPermissions(s.client,BigInt(g.id),raise.map(n=>({permission:{name:n},value:POWER,negated:false,skip:before.row(n)?.skip ?? false})),options(s))
    const view=await after(s,g)
    if (!SWITCHES[key].every(n=>on(view.read.row(n)))) throw new Refused('The server did not keep the change. Reload to see the group’s permissions.')
    return {changed:raise.map(n=>({permission:n,from:before.row(n)?.value ?? null,to:POWER})),...view}
  }
  // Turn a switch off: restore the recorded rows exactly (absent rows are
  // removed, others set back with their value, negated and skip). Without a
  // record, remove only rows that hold exactly our value.
  async function disable(s,sgid,key) {
    const g=await checked(s,sgid), srv=await server(s)
    const before=await read(s,g.id), snap=srv.groups[g.id]?.[key]
    const target=Object.fromEntries(SWITCHES[key].map(n=>[n,snap ? snap[n] ?? null : (before.row(n)?.value===POWER && !before.row(n).negated ? null : before.row(n))]))
    const same=(a,b)=>(a===null && b===null) || (!!a && !!b && a.value===b.value && a.negated===b.negated && a.skip===b.skip)
    const put=SWITCHES[key].filter(n=>target[n] && !same(before.row(n),target[n]))
    const drop=SWITCHES[key].filter(n=>!target[n] && before.row(n))
    activity.writes++
    if (put.length) await addServerGroupPermissions(s.client,BigInt(g.id),put.map(n=>({permission:{name:n},value:target[n].value,negated:target[n].negated,skip:target[n].skip})),options(s))
    if (drop.length) await deleteServerGroupPermissions(s.client,BigInt(g.id),drop.map(name=>({name})),options(s))
    const check=await read(s,g.id)
    if (!SWITCHES[key].every(n=>same(check.row(n),target[n]))) throw new Refused('The server did not keep the change. Reload to see the group’s permissions.')
    // Restored exactly: the record has done its job.
    if (snap) { delete srv.groups[g.id][key]; await persist(); activity.restores++ }
    return {changed:[...put.map(n=>({permission:n,from:before.row(n)?.value ?? null,to:target[n].value})),...drop.map(n=>({permission:n,from:before.row(n)?.value ?? null,to:null}))],restored:!!snap,...await after(s,g)}
  }
  async function setQuota(s,sgid,mb) {
    if (!Number.isInteger(mb) || !(mb===-1 || (mb>=1 && mb<=QUOTA_MAX))) throw new Refused(`Enter a limit from 1 to ${QUOTA_MAX} MB, or -1 for no limit.`)
    const g=await checked(s,sgid), srv=await server(s)
    const before=await read(s,g.id), was=before.row(QUOTA)
    const snaps=srv.groups[g.id]??={}
    if (!snaps.quota) { snaps.quota={[QUOTA]:was}; await persist() }
    activity.writes++
    // Set, never delete: an absent quota refuses every upload (2069).
    await addServerGroupPermission(s.client,BigInt(g.id),{name:QUOTA},mb,{...options(s),negated:was?.negated ?? false,skip:was?.skip ?? false})
    if ((await read(s,g.id)).row(QUOTA)?.value!==mb) throw new Refused('The server did not keep the change. Reload to see the group’s permissions.')
    // Back at the value it had before Soundstage changed it: forget the record.
    const original=snaps.quota[QUOTA]?.value ?? -1
    if (mb===original) { delete snaps.quota; await persist(); activity.restores++ }
    return {changed:[{permission:QUOTA,from:was?.value ?? null,to:mb}],...await after(s,g)}
  }
  async function checked(s,sgid) {
    if (!sgidText(sgid)) throw new Refused('Choose a group from the list.')
    const own=await admin(s)
    if (!own) throw new Refused('Only server admins can change who shares clips.')
    const g=(await groups(s)).find(x=>x.id===sgid)
    if (!g) throw new Refused('Choose a group from the list.')
    const {row}=await read(s,g.id)
    const srv=await server(s)
    if (!describe(g,row,srv.groups[g.id],own).canChange) throw new Refused('Your server role can’t change this.')
    return g
  }
  // Re-read after every write: the answer is what the server now holds.
  async function after(s,g) {
    const fresh=await read(s,g.id), own=await admin(s), srv=await server(s)
    return {state:{admin:!!own,...describe(g,fresh.row,srv.groups[g.id],own ?? {})},read:fresh}
  }

  // Reads share one request per session and group: a second 'state' while
  // one is in flight gets the same answer (never a "still working" error,
  // which the page could read as "not an admin"). A read waits for a change
  // in progress, so it never reports half-written rows.
  const reading=new WeakMap(), writing=new WeakMap()
  function sharedState(s,arg) {
    const key=sgidText(arg?.sgid) ? arg.sgid : ''
    let flights=reading.get(s)
    if (!flights) reading.set(s,flights=new Map())
    let flight=flights.get(key)
    if (!flight) {
      flight=(async()=>{
        await writing.get(s)?.catch(()=>{})
        if (!s.live) return {error:'Not connected.'}
        try { return {value:await state(s,arg)} } catch (err) { return {error:explain(err)} }
      })().finally(()=>{ if (flights.get(key)===flight) flights.delete(key) })
      flights.set(key,flight)
    }
    return flight
  }
  async function handle(e,op,arg) {
    if (!trusted(e)) return {error:'Unavailable'}
    const s=session()
    if (!s?.live) return {error:'Not connected.'}
    if (op==='state') return sharedState(s,arg)
    if (busy.has(s)) return {error:'Still working on the previous change.'}
    busy.add(s)
    let done
    writing.set(s,new Promise(r=>{done=r}))
    try {
      let out
      switch (op) {
        case 'enable': out=await enable(s,arg?.sgid,'share'); break
        case 'disable': out=await disable(s,arg?.sgid,'share'); break
        case 'setDelete': out=arg?.on===true ? await enable(s,arg?.sgid,'delete') : arg?.on===false ? await disable(s,arg?.sgid,'delete') : null; break
        case 'setQuota': out=await setQuota(s,arg?.sgid,arg?.mb); break
        case 'dismiss': { const srv=await server(s); srv.dismissed=arg!==false; await persist(); return {value:{dismissed:srv.dismissed}} }
        default: return {error:'Unavailable'}
      }
      if (!out) return {error:'Choose on or off.'}
      const {read:_read,...rest}=out
      return {value:rest}
    } catch (err) { return {error:explain(err)} }
    finally { busy.delete(s); writing.delete(s); done() }
  }
  return {handle,activity:serverClipsActivity}
}
