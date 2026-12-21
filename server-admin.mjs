// Server tools for one live Session: the ban list, server and channel groups,
// privilege key redemption, privilege keys and temporary (invite) passwords,
// and the server's information and welcome message. Every request goes to the
// server when the user asks for it; the server decides each permission and
// refusals come back in plain words. Nothing here stores or assumes admin
// rights. Privilege keys and passwords pass through in memory only: they are
// never logged, written to disk or kept after the request.
import {addBan, addPrivilegeKey, addTempPassword, deleteBan, deletePrivilegeKey, deleteTempPassword, editServer, ErrorCode, floodWaitMs, getServerGroupsByClient, getServerInfo, GroupType, listBans, listChannelGroups, listPrivilegeKeys, listServerGroups, listTempPasswords, PrivilegeKeyType, usePrivilegeKey} from '@honeybbq/teamspeak'
import {getServerVariables} from '@honeybbq/teamspeak/client'
import {randomBytes} from 'node:crypto'
import {addClientToServerGroup, copyServerGroup, deleteServerGroup, listServerGroupClients, removeClientFromServerGroup, renameServerGroup} from '@honeybbq/teamspeak'
import {explain, refusalDetail} from './moderation.mjs'
import {directorySeen} from './offline-messages.mjs'

class Refused extends Error {}
const MEMBERS=32
const BAN_SECONDS=[60,600,3600,86400,604800,0]
// A TeamSpeak unique ID: base64 of a SHA-1 (TS3) or SHA-256 (TS6) digest.
const UID=/^(?:[A-Za-z0-9+/]{27}|[A-Za-z0-9+/]{43})=$/
// Per session: the bans last listed (so Unban names exactly one of them) and
// requests in flight (one of each kind at a time, never repeated by itself).
const seen=new WeakMap()
const busy=new WeakMap()
// Per session, like bans: the groups offered for a new key, and the keys and
// passwords last listed, so Delete names exactly one the user saw.
const targets=new WeakMap()
const keysSeen=new WeakMap()
const passwordsSeen=new WeakMap()
const TEMP_SECONDS=[3600,86400,604800]
const time=d=>{const t=d?.getTime?.();return Number.isFinite(t)?t:null}
const idText=id=>typeof id==='string' && /^\d{1,20}$/.test(id)
// Server facts shown in Server info: [property, field]. Only these leave here.
const FACTS=[['virtualserver_name','name'],['virtualserver_version','version'],['virtualserver_platform','platform'],['virtualserver_uptime','uptime'],
  ['virtualserver_clientsonline','clients'],['virtualserver_queryclientsonline','queryClients'],['virtualserver_maxclients','maxClients'],['virtualserver_reserved_slots','reserved'],
  ['virtualserver_channelsonline','channels'],['virtualserver_created','created'],['virtualserver_welcomemessage','welcome'],['virtualserver_hostmessage','hostMessage']]
const NUMBERS=new Set(['uptime','clients','queryClients','maxClients','reserved','channels','created'])
const options=session=>({signal:session.abort.signal,timeoutMs:8000})
const typeName=type=>type===GroupType.Template?'template':type===GroupType.Regular?'regular':type===GroupType.Query?'query':'other'
const text=(value,max)=>typeof value==='string' ? value.slice(0,max) : ''

function denied(err,what,permission) {
  // The permission it needs goes to Server details (refusalDetail), not here.
  if (err?.code===ErrorCode.PermissionsClientInsufficient) return `${what} isn’t allowed for you on this server. Ask an admin.`
  return explain(err)
}

const operations={
  async bans(session) {
    let list
    try { list=await listBans(session.client,options(session)) }
    catch (err) { throw new Refused(denied(err,'Viewing the ban list','b_client_ban_list'),{cause:err}) }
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
      throw new Refused(denied(err,'Removing a ban','b_client_ban_delete'),{cause:err})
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
    catch (err) { throw new Refused(denied(err,'Adding a ban','b_client_ban_create'),{cause:err}) }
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
      if (err?.code===ErrorCode.PermissionsClientInsufficient) throw new Refused(denied(err,'Using a privilege key'),{cause:err})
      if (typeof err?.code==='number' && floodWaitMs(err)===undefined) throw new Refused(`The server did not accept this privilege key (error ${err.code}).`)
      throw new Refused(explain(err))
    }
    let groups=null
    const self=c.view.self
    if (self?.databaseID) groups=await getServerGroupsByClient(c,self.databaseID,options(session)).then(list=>list.map(g=>text(g.name,64)),()=>null)
    return {groups}
  },

  // ---- Privilege keys (admin): what a new key can grant, the keys, create, delete.
  async keyTargets(session) {
    const c=session.client, out={serverGroups:null, channelGroups:null, channels:[], errors:{}}
    let sg, cg
    try { sg=await listServerGroups(c,options(session)) } catch (err) { if (floodWaitMs(err)!==undefined) throw err; out.errors.serverGroups=denied(err,'Listing server groups','b_virtualserver_servergroup_list') }
    try { cg=await listChannelGroups(c,options(session)) } catch (err) { if (floodWaitMs(err)!==undefined) throw err; out.errors.channelGroups=denied(err,'Listing channel groups','b_virtualserver_channelgroup_list') }
    // Regular groups only: templates and ServerQuery groups cannot be granted to a voice client.
    const regular=list=>list?.filter(g=>g.type===GroupType.Regular).map(g=>({id:String(g.id), name:text(g.name,64)}))
    out.serverGroups=regular(sg) ?? null
    out.channelGroups=regular(cg) ?? null
    out.channels=channelList(session)
    targets.set(session,{server:new Map((out.serverGroups ?? []).map(g=>[g.id,g.name])),channel:new Map((out.channelGroups ?? []).map(g=>[g.id,g.name]))})
    return out
  },
  async privilegeKeys(session) {
    let list
    try { list=await listPrivilegeKeys(session.client,options(session)) }
    catch (err) {
      // An empty key list is answered as "no result" by some servers.
      if (err?.code===ErrorCode.DatabaseEmptyResult) list=[]
      else throw new Refused(denied(err,'Viewing privilege keys','b_virtualserver_token_list'),{cause:err})
    }
    const v=session.client.view, names=targets.get(session)
    const keys=list.slice(0,200).map(k=>{
      const server=k.type===PrivilegeKeyType.ServerGroup, sgid=k.serverGroupID!==undefined?String(k.serverGroupID):null, cgid=k.channelGroupID!==undefined?String(k.channelGroupID):null
      const group=server ? names?.server.get(sgid) ?? v.serverGroups.get(k.serverGroupID)?.name : names?.channel.get(cgid) ?? v.channelGroups.get(k.channelGroupID)?.name
      return {token:text(k.token,128), kind:server?'server':k.type===PrivilegeKeyType.ChannelGroup?'channel':'other', group:text(group ?? `Group ${sgid ?? cgid ?? '?'}`,64),
        channel:!server && k.channelID!==undefined ? text(v.channel(k.channelID)?.name ?? `Channel ${k.channelID}`,64) : null,
        description:text(k.description,200), created:time(k.createdAt)}
    })
    keysSeen.set(session,new Set(keys.map(k=>k.token)))
    return {keys, total:list.length, at:Date.now()}
  },
  async addPrivilegeKey(session,{kind,group,channel,description}) {
    const known=targets.get(session)
    if (description!==undefined && (typeof description!=='string' || [...description].length>200)) throw new Refused('The description is longer than 200 characters.')
    let key
    if (kind==='server') {
      if (!idText(group) || !known?.server.has(group)) throw new Refused('Choose a server group from the list.')
      key={serverGroupID:BigInt(group), description:description?.trim() || undefined}
    } else if (kind==='channel') {
      if (!idText(group) || !known?.channel.has(group)) throw new Refused('Choose a channel group from the list.')
      if (!idText(channel) || !session.client.view.channel(BigInt(channel))) throw new Refused('Choose the channel this key grants the group in.')
      key={channelGroupID:BigInt(group), channelID:BigInt(channel), description:description?.trim() || undefined}
    } else throw new Refused('Choose a server group or a channel group.')
    let token
    try { token=await addPrivilegeKey(session.client,key,options(session)) }
    catch (err) { throw new Refused(denied(err,'Creating a privilege key','b_virtualserver_token_add'),{cause:err}) }
    if (typeof token!=='string' || !token) throw new Refused('The server created no key. Refresh the list to check.')
    keysSeen.get(session)?.add(token)
    return {token}
  },
  async deletePrivilegeKey(session,{token}) {
    if (typeof token!=='string' || !keysSeen.get(session)?.has(token)) throw new Refused('This key changed since the list loaded. Refresh and try again.')
    try { await deletePrivilegeKey(session.client,token,options(session)) }
    catch (err) {
      if (err?.code===ErrorCode.PrivilegeKeyInvalid || err?.code===ErrorCode.DatabaseEmptyResult) throw new Refused('This key no longer exists. Refresh the list.')
      throw new Refused(denied(err,'Deleting a privilege key','b_virtualserver_token_delete'),{cause:err})
    }
    keysSeen.get(session)?.delete(token)
    return {}
  },

  // ---- Temporary server passwords (invites).
  async tempPasswords(session) {
    let list
    try { list=await listTempPasswords(session.client,options(session)) }
    catch (err) {
      if (err?.code===ErrorCode.DatabaseEmptyResult) list=[]
      else throw new Refused(denied(err,'Viewing temporary passwords','b_virtualserver_modify_password'),{cause:err})
    }
    const v=session.client.view
    // The target channel's own password (tcpw) never leaves the main process.
    const passwords=list.slice(0,200).map(p=>({password:text(p.password,128), description:text(p.description,200), creator:text(p.creatorNickname,64),
      starts:time(p.startsAt), ends:time(p.endsAt), channel:p.targetChannelID ? text(v.channel(p.targetChannelID)?.name ?? `Channel ${p.targetChannelID}`,64) : null}))
    passwordsSeen.set(session,new Set(passwords.map(p=>p.password)))
    return {passwords, channels:channelList(session), total:list.length, at:Date.now()}
  },
  async addTempPassword(session,{password,seconds,description,channel}) {
    if (!TEMP_SECONDS.includes(seconds)) throw new Refused('Choose how long the password works.')
    if (typeof description!=='string' || !description.trim()) throw new Refused('Describe who this password is for.')
    if ([...description].length>200) throw new Refused('The description is longer than 200 characters.')
    let chosen=typeof password==='string' ? password.trim() : ''
    if (chosen && (chosen.length<6 || chosen.length>64 || /[\s\x00-\x1f\x7f]/.test(chosen))) throw new Refused('A chosen password needs 6 to 64 characters and no spaces.')
    // Unless one is chosen: 96 random bits, URL-safe, easy to paste.
    chosen ||= randomBytes(12).toString('base64url')
    let target
    if (channel!==undefined && channel!=='' && channel!=='0') {
      const ch=idText(channel) && session.client.view.channel(BigInt(channel))
      if (!ch) throw new Refused('That channel no longer exists.')
      if (ch.hasPassword) throw new Refused('Invite passwords cannot carry a channel password. Choose an unprotected channel or the default channel.')
      target=ch.id
    }
    try { await addTempPassword(session.client,{password:chosen,description:description.trim(),durationMs:seconds*1000,targetChannelID:target},options(session)) }
    catch (err) { throw new Refused(denied(err,'Creating a temporary password','b_virtualserver_modify_password'),{cause:err}) }
    passwordsSeen.get(session)?.add(chosen)
    return {password:chosen, ends:Date.now()+seconds*1000}
  },
  async deleteTempPassword(session,{password}) {
    if (typeof password!=='string' || !passwordsSeen.get(session)?.has(password)) throw new Refused('This password changed since the list loaded. Refresh and try again.')
    try { await deleteTempPassword(session.client,password,options(session)) }
    catch (err) {
      if (err?.code===ErrorCode.DatabaseEmptyResult || err?.code===ErrorCode.ParameterInvalid) throw new Refused('This password no longer exists. Refresh the list.')
      throw new Refused(denied(err,'Deleting a temporary password','b_virtualserver_modify_password'),{cause:err})
    }
    passwordsSeen.get(session)?.delete(password)
    return {}
  },

  // ---- Wave 031: server group lifecycle (admin). Copy a group with its
  // permissions (beta15: copying Guest keeps guest rights for members, an
  // empty new group would strip them), rename, delete (a group with members
  // needs force: 2567 otherwise), list members, add or remove someone by the
  // database ID of a directory row (offline people too).
  // One selected person, not one member-list scan per group. Include the
  // regular choices for Add; the session's join-time list can be stale.
  async personGroups(session,{dbid,uid}) {
    checkPerson(session,dbid,uid)
    const c=session.client, o=options(session)
    const row=g=>({id:String(g.id),name:text(g.name,64)})
    const groups=(await getServerGroupsByClient(c,BigInt(dbid),o)).map(row)
    const available=(await listServerGroups(c,o)).filter(g=>g.type===GroupType.Regular).map(row)
    return {groups,available}
  },
  async groupMembers(session,{group}) {
    const g=await regularServerGroup(session,group)
    let list
    try { list=await listServerGroupClients(session.client,g.id,{...options(session),names:true}) }
    catch (err) { if (err?.code===ErrorCode.DatabaseEmptyResult) list=[]; else throw new Refused(denied(err,'Listing group members','b_virtualserver_servergroup_client_list'),{cause:err}) }
    // beta15 answers an empty group with one row {databaseID 0, no name, no
    // uid} instead of an empty list: database ID 0 is never a member.
    const members=list.filter(m=>String(m.databaseID)!=='0').map(m=>({dbid:String(m.databaseID),name:text(m.nickname ?? '',64),uid:text(m.uid ?? '',64)}))
    const known=directorySeen.get(session) ?? new Map()
    for (const m of members) if (m.uid) known.set(m.dbid,m.uid)
    directorySeen.set(session,known)
    return {group:String(g.id),name:text(g.name,64),members,total:members.length}
  },
  async copyGroup(session,{from,name}) {
    const source=await regularServerGroup(session,from)
    if (typeof name!=='string' || !name.trim() || [...name.trim()].length>30) throw new Refused('Enter a group name (up to 30 characters).')
    if (source.name===name.trim()) throw new Refused('A group with this name already exists.')
    try { await copyServerGroup(session.client,source.id,0n,name.trim(),GroupType.Regular,options(session)) }
    catch (err) { throw new Refused(denied(err,'Creating a group','b_virtualserver_servergroup_create'),{cause:err}) }
    return {name:name.trim(),from:text(source.name,64)}
  },
  async renameGroup(session,{group,name}) {
    const g=await regularServerGroup(session,group)
    if (typeof name!=='string' || !name.trim() || [...name.trim()].length>30) throw new Refused('Enter a group name (up to 30 characters).')
    if (name.trim()===g.name) throw new Refused('Nothing changed.')
    try { await renameServerGroup(session.client,g.id,name.trim(),options(session)) }
    catch (err) { throw new Refused(denied(err,'Renaming a group','b_virtualserver_servergroup_rename'),{cause:err}) }
    return {name:name.trim()}
  },
  async deleteGroup(session,{group,name,force}) {
    const g=await regularServerGroup(session,group)
    if (name!==g.name) throw new Refused('This group changed since you opened it. Review it and try again.')
    try { await deleteServerGroup(session.client,g.id,{...options(session),force:force===true}) }
    catch (err) {
      if (err?.code===2567) throw new Refused(`${text(g.name,64)} still has members. Delete it anyway to remove them from it.`,{cause:err})
      throw new Refused(denied(err,'Deleting a group','b_virtualserver_servergroup_delete'),{cause:err})
    }
    return {name:text(g.name,64)}
  },
  async groupMember(session,{group,dbid,uid,member}) {
    checkPerson(session,dbid,uid)
    if (typeof member!=='boolean') throw new Refused('Invalid request.')
    const g=await regularServerGroup(session,group)
    try { await (member ? addClientToServerGroup : removeClientFromServerGroup)(session.client,g.id,BigInt(dbid),options(session)) }
    catch (err) {
      if (member && err?.code===ErrorCode.PermissionDuplicateEntry) throw new Refused('They are already in this group.')
      if (!member && err?.code===ErrorCode.DatabaseEmptyResult) throw new Refused('They are not in this group.')
      throw new Refused(denied(err,'Changing group members',member ? 'i_group_member_add_power' : 'i_group_member_remove_power'),{cause:err})
    }
    return {member}
  },

  // ---- Server information, and the name and welcome message.
  async serverInfo(session) {
    const c=session.client, out={source:null, notes:[]}
    let raw
    try { raw=await getServerInfo(c,options(session)); out.source='serverinfo' }
    catch (err) {
      if (floodWaitMs(err)!==undefined) throw err
      out.notes.push(`Some details are not shown here. ${denied(err,'Viewing server info','b_virtualserver_info_view')}`)
    }
    // Counters (uptime, people online) come with the server variables.
    if (!raw?.virtualserver_uptime) {
      try { raw={...await getServerVariables(c,options(session)),...raw}; out.source??='servervariables' }
      catch (err) { if (floodWaitMs(err)!==undefined && !raw) throw err }
    }
    const s=c.view.server
    raw??={virtualserver_name:s.name, virtualserver_welcomemessage:s.welcomeMessage, virtualserver_maxclients:s.maxClients}
    for (const [prop,field] of FACTS) {
      const value=raw[prop]
      if (value===undefined || value===null || value==='') continue
      out[field]=NUMBERS.has(field) ? (Number.isFinite(Number(value)) ? Number(value) : null) : text(String(value),field==='welcome' || field==='hostMessage' ? 2048 : 128)
    }
    out.name??=text(s.name,128)
    out.welcome??=text(s.welcomeMessage,2048)
    out.version??=text(c.serverCapabilities.version,128)
    out.source??='announced'
    out.at=Date.now()
    return out
  },
  async editServer(session,{name,welcome}) {
    const s=session.client.view.server, settings={}
    if (name!==undefined) {
      if (typeof name!=='string' || !name.trim()) throw new Refused('Enter a server name.')
      if ([...name.trim()].length>64) throw new Refused('The server name is longer than 64 characters.')
      if (name.trim()!==s.name) settings.virtualserver_name=name.trim()
    }
    if (welcome!==undefined) {
      if (typeof welcome!=='string') throw new Refused('Invalid welcome message.')
      if (Buffer.byteLength(welcome)>1024) throw new Refused('The welcome message is longer than 1,024 bytes.')
      if (welcome!==s.welcomeMessage) settings.virtualserver_welcomemessage=welcome
    }
    if (!Object.keys(settings).length) throw new Refused('Nothing changed.')
    try { await editServer(session.client,settings,options(session)) }
    catch (err) {
      const need=[settings.virtualserver_name!==undefined && 'b_virtualserver_modify_name',settings.virtualserver_welcomemessage!==undefined && 'b_virtualserver_modify_welcomemessage'].filter(Boolean).join(' and ')
      throw new Refused(denied(err,'Changing server settings',need),{cause:err})
    }
    return {changed:Object.keys(settings).map(k=>k==='virtualserver_name'?'name':'welcome')}
  },
}

function checkPerson(session,dbid,uid) {
  if (!idText(dbid) || typeof uid!=='string' || !UID.test(uid) || directorySeen.get(session)?.get(dbid)!==uid) throw new Refused('Choose someone from the list again.')
}
// Check the current list: a copied/renamed group may not be in the join view.
async function regularServerGroup(session,id) {
  if (!idText(id)) throw new Refused('Invalid group.')
  const g=(await listServerGroups(session.client,options(session))).find(group=>String(group.id)===id)
  if (!g) throw new Refused('This group no longer exists.')
  if (g.type!==GroupType.Regular) throw new Refused('Only regular groups can be changed here.')
  return g
}
// Channels as the page may name them for keys and invites.
function channelList(session) {
  const v=session.client.view, out=[]
  const visit=(list,depth)=>{ for (const ch of list) { if (out.length>=500) return; out.push({id:String(ch.id), name:text(ch.name,64), depth, locked:!!ch.hasPassword}); if (depth<16) visit(v.children(ch.id),depth+1) } }
  visit(v.children(),0)
  return out
}
const CHANGES={copyGroup:'groupChange',renameGroup:'groupChange',deleteGroup:'groupChange',groupMember:'groupChange',unban:'change',banUID:'change',addPrivilegeKey:'keyChange',deletePrivilegeKey:'keyChange',addTempPassword:'tempChange',deleteTempPassword:'tempChange'}

export async function administer(session,arg) {
  if (!session?.live) return {error:'Not connected.'}
  const op=arg?.op, run=Object.hasOwn(operations,op) && operations[op]
  if (!run) return {error:'Invalid request.'}
  const key=CHANGES[op] ?? op
  const mine=busy.get(session) ?? new Set()
  busy.set(session,mine)
  if (mine.has(key)) return {error:'Still working on the previous request.'}
  mine.add(key)
  try { return {value:await run(session,arg)} }
  catch (err) { const detail=refusalDetail(session,err); return {error:err instanceof Refused ? err.message : explain(err,session),...(detail && {detail})} }
  finally { mine.delete(key) }
}
