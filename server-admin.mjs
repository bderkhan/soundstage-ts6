// Server tools for one live Session: the ban list, server and channel groups,
// and privilege key redemption. Every request goes to the server when the
// user asks for it; the server decides each permission and refusals come back
// in plain words. Nothing here stores or assumes admin rights.
import {addBan, deleteBan, ErrorCode, floodWaitMs, getServerGroupsByClient, GroupType, listBans, listChannelGroups, listServerGroups, usePrivilegeKey} from '@honeybbq/teamspeak'
import {explain} from './moderation.mjs'

class Refused extends Error {}
const MEMBERS=32
const BAN_SECONDS=[60,600,3600,86400,604800,0]
// A TeamSpeak unique ID: base64 of a SHA-1 (TS3) or SHA-256 (TS6) digest.
const UID=/^(?:[A-Za-z0-9+/]{27}|[A-Za-z0-9+/]{43})=$/
// Per session: the bans last listed (so Unban names exactly one of them) and
// requests in flight (one of each kind at a time, never repeated by itself).
const seen=new WeakMap()
const busy=new WeakMap()
const options=session=>({signal:session.abort.signal,timeoutMs:8000})
const typeName=type=>type===GroupType.Template?'template':type===GroupType.Regular?'regular':type===GroupType.Query?'query':'other'
const text=(value,max)=>typeof value==='string' ? value.slice(0,max) : ''

function denied(err,what,permission) {
  if (err?.code===ErrorCode.PermissionsClientInsufficient) return `Permission denied by the server. ${what} needs ${permission}.`
  return explain(err)
}

const operations={
  async bans(session) {
    let list
    try { list=await listBans(session.client,options(session)) }
    catch (err) { throw new Refused(denied(err,'Viewing the ban list','b_client_ban_list')) }
    const now=Date.now(), bans=list.slice(0,500).map(b=>{
      const created=b.createdAt?.getTime()
      return {id:String(b.id), uid:text(b.uid,64), ip:text(b.ip,128), name:text(b.name,128), mytsid:text(b.mytsid,64),
        lastNickname:text(b.lastNickname,64), reason:text(b.reason,200), invoker:text(b.invokerName,64), invokerUID:text(b.invokerUID,64),
        created:Number.isFinite(created) ? created : null, permanent:b.durationMs===0,
        ends:b.durationMs>0 && Number.isFinite(created) ? created+b.durationMs : null, enforcements:b.enforcements}
    })
    seen.set(session,new Map(bans.map(b=>[b.id,b])))
    return {bans, at:now, total:list.length}
  },
  async unban(session,{id,uid,ip,name}) {
    const known=typeof id==='string' && seen.get(session)?.get(id)
    if (!known || known.uid!==uid || known.ip!==ip || known.name!==name) throw new Refused('This ban changed since the list loaded. Refresh and try again.')
    try { await deleteBan(session.client,BigInt(id),options(session)) }
    catch (err) {
      if (err?.code===ErrorCode.BanInvalidID || err?.code===ErrorCode.DatabaseEmptyResult) throw new Refused('This ban no longer exists. Refresh the list.')
      throw new Refused(denied(err,'Removing a ban','b_client_ban_delete'))
    }
    seen.get(session)?.delete(id)
    return {id}
  },
  // Identity-only: never an address or nickname pattern, so nobody else who
  // shares a network or name is caught by it.
  async banUID(session,{uid,seconds,reason}) {
    if (typeof uid!=='string' || !UID.test(uid.trim())) throw new Refused('Enter a TeamSpeak unique ID (28 or 44 characters ending in =).')
    if (!BAN_SECONDS.includes(seconds)) throw new Refused('Choose a ban length.')
    if (reason!==undefined && (typeof reason!=='string' || [...reason].length>80)) throw new Refused('The reason is longer than 80 characters.')
    if (uid.trim()===session.client.view.self?.uid) throw new Refused('That is your own unique ID.')
    try { await addBan(session.client,{uid:uid.trim(),durationMs:seconds*1000,reason:reason || undefined},options(session)) }
    catch (err) { throw new Refused(denied(err,'Adding a ban','b_client_ban_create')) }
    return {uid:uid.trim()}
  },
  async groups(session) {
    const c=session.client, out={serverGroups:null, channelGroups:null, members:[], errors:{}, notes:[], at:Date.now()}
    let sg, cg
    try { sg=await listServerGroups(c,options(session)) } catch (err) { if (floodWaitMs(err)!==undefined) throw err; out.errors.serverGroups=denied(err,'Listing server groups','b_virtualserver_servergroup_list') }
    try { cg=await listChannelGroups(c,options(session)) } catch (err) { if (floodWaitMs(err)!==undefined) throw err; out.errors.channelGroups=denied(err,'Listing channel groups','b_virtualserver_channelgroup_list') }
    const group=g=>({id:String(g.id), name:text(g.name,64), type:typeName(g.type), saved:!!g.savedInDatabase})
    if (sg) out.serverGroups=sg.map(group)
    if (cg) out.channelGroups=cg.map(group)
    // Names for IDs: this answer first, then the list the server pushed on join.
    const v=c.view
    const sgName=id=>sg?.find(g=>g.id===id)?.name ?? v.serverGroups.get(id)?.name
    const cgName=id=>cg?.find(g=>g.id===id)?.name ?? v.channelGroups.get(id)?.name
    // People in the roster now, asked one at a time. A refusal or a flood wait
    // stops further asks; the rest show the groups the server announced.
    const people=[...v.clients.values()].filter(p=>p.type===0)
    people.sort((a,b)=>(b.id===c.clientID)-(a.id===c.clientID) || a.nickname.localeCompare(b.nickname))
    let ask=true
    for (const p of people.slice(0,MEMBERS)) {
      if (!session.live) break
      let names=null, source='announced'
      if (ask && p.databaseID) {
        try { names=(await getServerGroupsByClient(c,p.databaseID,options(session))).map(g=>text(g.name,64)); source='server' }
        catch (err) {
          ask=false
          out.notes.push(floodWaitMs(err)!==undefined ? 'TeamSpeak is limiting requests; remaining people show the groups announced when they joined.'
            : `Per-person lookup refused (${denied(err,'Looking up a person’s groups','b_virtualserver_servergroup_client_list')}). Showing the groups announced when they joined.`)
        }
      }
      names ??= (p.serverGroups ?? []).map(id=>text(sgName(id) ?? `Group ${id}`,64))
      out.members.push({id:p.id, name:text(p.nickname,64), self:p.id===c.clientID, groups:names, source,
        channelGroup:p.channelGroupID!==undefined ? text(cgName(p.channelGroupID) ?? `Group ${p.channelGroupID}`,64) : null,
        channel:text(v.channel(p.channelID)?.name ?? '',64)})
    }
    if (people.length>MEMBERS) out.notes.push(`Showing the first ${MEMBERS} of ${people.length} people.`)
    return out
  },
  async redeem(session,{token}) {
    // The key is used once and dropped: never logged, stored or echoed back.
    if (typeof token!=='string' || !token.trim()) throw new Refused('Paste a privilege key.')
    if (token.length>256 || /[\s\x00-\x1f\x7f]/.test(token.trim())) throw new Refused('That does not look like a privilege key.')
    const c=session.client
    try { await usePrivilegeKey(c,token.trim(),options(session)) }
    catch (err) {
      if (err?.code===ErrorCode.PrivilegeKeyInvalid || err?.code===ErrorCode.ParameterInvalid || err?.code===ErrorCode.DatabaseEmptyResult) throw new Refused('The server did not accept this privilege key. It may be mistyped, expired or already used.')
      if (err?.code===ErrorCode.PermissionsClientInsufficient) throw new Refused('Permission denied by the server. Using a privilege key needs b_virtualserver_token_use.')
      if (typeof err?.code==='number' && floodWaitMs(err)===undefined) throw new Refused(`The server did not accept this privilege key (error ${err.code}).`)
      throw new Refused(explain(err))
    }
    let groups=null
    const self=c.view.self
    if (self?.databaseID) groups=await getServerGroupsByClient(c,self.databaseID,options(session)).then(list=>list.map(g=>text(g.name,64)),()=>null)
    return {groups}
  },
}

export async function administer(session,arg) {
  if (!session?.live) return {error:'Not connected.'}
  const op=arg?.op, run=Object.hasOwn(operations,op) && operations[op]
  if (!run) return {error:'Invalid request.'}
  const key=op==='unban' || op==='banUID' ? 'change' : op
  const mine=busy.get(session) ?? new Set()
  busy.set(session,mine)
  if (mine.has(key)) return {error:'Still working on the previous request.'}
  mine.add(key)
  try { return {value:await run(session,arg)} }
  catch (err) { return {error:err instanceof Refused ? err.message : explain(err)} }
  finally { mine.delete(key) }
}
