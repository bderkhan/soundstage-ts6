// Channel management and member moderation for one live Session. The server
// decides every permission: requests go out as typed and refusals come back
// in plain words. Nothing here grants, assumes or caches admin rights.
import {addChannelClientPermission, addClientPermission, deleteChannelClientPermission, deleteClientPermission, listChannelClientPermissions, listClientPermissions, permissionByName} from '@honeybbq/teamspeak'
import {addClientToServerGroup, addComplaint, banClient, CommandTimeoutError, createChannel, deleteAllComplaints, deleteChannel, deleteComplaint, editChannel, editClient, ErrorCode, floodWaitMs, getClientProperties, getServerGroupsByClient, GroupType, kickClient, listChannelGroups, listComplaints, listPermissions, listServerGroups, moveChannel, moveClient, NotConnectedError, pokeClient, Reason, removeClientFromServerGroup, setClientChannelGroup, updateClient} from '@honeybbq/teamspeak'
import {getChannelDescription, muteClients, subscribeChannel, unmuteClients} from '@honeybbq/teamspeak/client'
import {randomUUID} from 'node:crypto'

const LIFETIMES=['temporary','semi','permanent']
const BAN_SECONDS=[60,600,3600,86400,604800,0]
class Refused extends Error {}
const bytes=text=>Buffer.byteLength(text)
function text(value,label,max,{required=false,limit='characters'}={}) {
  if (value===undefined || value===null) value=''
  if (typeof value!=='string') throw new Refused(`Invalid ${label}.`)
  if (required && !value.trim()) throw new Refused(`Enter a ${label}.`)
  if ((limit==='bytes' ? bytes(value) : [...value].length)>max) throw new Refused(`The ${label} is longer than ${max.toLocaleString('en-US')} ${limit}.`)
  return value
}
const lifetime=ch=>ch.isPermanent?'permanent':ch.isSemiPermanent?'semi':'temporary'
const flags=kind=>({isPermanent:kind==='permanent',isSemiPermanent:kind==='semi'})

// A channel the renderer named by ID and, for changes, by the name it showed.
function channelOf(session,id,name) {
  if (typeof id!=='string' || !/^\d{1,20}$/.test(id)) throw new Refused('Invalid channel.')
  const channel=session.client.view.channel(BigInt(id))
  if (!channel) throw new Refused('This channel no longer exists.')
  if (name!==undefined && channel.name!==name) throw new Refused('This channel changed since you opened it. Review it and try again.')
  return channel
}
function parentOf(session,id) {
  if (id==='' || id==='0' || id===undefined) return 0n
  return channelOf(session,id).id
}
// Same binding as private messages: a numeric client ID is only this person
// while the roster reference, unique ID and nickname still match.
// Yourself is allowed only where TeamSpeak allows it too (your own info and
// groups: an admin may change their own; the server decides).
function memberOf(session,{client,ref},{self=false}={}) {
  const c=session.client
  if (!Number.isSafeInteger(client) || typeof ref!=='string') throw new Refused('Invalid member.')
  const current=c.view.client(client), known=session.recipients.get(client)
  if (!current || !known || known.ref!==ref || known.uid!==current.uid || known.name!==current.nickname) throw new Refused('That person left or changed identity. Nothing was sent.')
  if (client===c.clientID && !self) throw new Refused('Choose someone else.')
  return current
}
const SELF={self:true}
const occupants=(session,id)=>[...session.client.view.clients.values()].filter(p=>p.channelID===id).length
// A channel's people limit and talk power as the server reported them.
// maxUnlimited: true / false / null (not reported). maxClients counts only
// when maxUnlimited is false. neededTalkPower null = not reported, not 0.
const limits=ch=>({
  maxUnlimited:typeof ch.isMaxClientsUnlimited==='boolean' ? ch.isMaxClientsUnlimited : null,
  maxClients:Number.isInteger(ch.maxClients) ? ch.maxClients : null,
  neededTalkPower:Number.isFinite(ch.neededTalkPower) ? ch.neededTalkPower : null})
// Create channel options: '' / undefined = not set (left out of channelcreate).
function optionalInt(value,label,min,max) {
  if (value===undefined || value===null || value==='') return undefined
  if (!Number.isInteger(value) || value<min || value>max) throw new Refused(`Enter a ${label} from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}, or leave it empty.`)
  return value
}
// What a 2568 on channelcreate means, by the permission the server named.
const CREATE_DENIED={
  b_channel_create_with_maxclients:'This server does not let you set a people limit when you create a channel.',
  b_channel_create_with_needed_talk_power:'This server does not let you set required talk power when you create a channel.',
  b_channel_create_with_password:'This server does not let you create a channel with a password.',
  b_channel_create_with_topic:'This server does not let you create a channel with a topic.',
  b_channel_create_with_description:'This server does not let you create a channel with a description.',
  b_channel_create_permanent:'This server does not let you create permanent channels.',
  b_channel_create_semi_permanent:'This server does not let you create semi-permanent channels.',
  b_channel_create_temporary:'This server does not let you create channels.',
  b_channel_create_child:'This server does not let you create a channel inside another one.',
}

// ---- User menu helpers. Only plain strings and numbers go to the renderer.
const short=(value,max)=>String(value ?? '').slice(0,max)
const number=value=>{ const n=Number(value); return Number.isFinite(n) && n>=0 ? n : null }
const regular=list=>list.filter(g=>g.type===GroupType.Regular).map(g=>({id:String(g.id),name:short(g.name,60)}))
// The group lists the view already holds (sent by the server after the
// welcome and again after any change); asked for only when not yet loaded.
async function groupLists(c,options) {
  if (c.view.groupsLoaded && c.view.serverGroups.size) return {server:[...c.view.serverGroups.values()],channel:[...c.view.channelGroups.values()]}
  return {server:await listServerGroups(c,options),channel:await listChannelGroups(c,options)}
}
// A group ID the renderer named, still listed by the server as a regular group.
function groupOf(list,id,label) {
  if (typeof id!=='string' || !/^\d{1,20}$/.test(id)) throw new Refused(`Invalid ${label}.`)
  const group=list.find(g=>g.id===BigInt(id))
  if (!group) throw new Refused(`This ${label} no longer exists.`)
  if (group.type!==GroupType.Regular) throw new Refused(`This ${label} cannot be assigned to people.`)
  return group
}
// Re-check after a slow request: the answer must still be about this person.
function stillSame(session,arg,p) {
  const now=memberOf(session,arg,SELF)
  if (now.uid!==p.uid || now.databaseID!==p.databaseID) throw new Refused('That person left or changed identity.')
  return now
}
const COMMAND={timeoutMs:6000}

const operations={
  async inspect(session,{channel:id}) {
    const c=session.client, ch=channelOf(session,id)
    let description=null, descriptionError=null
    try { description=await getChannelDescription(c,ch.id) } catch (err) { descriptionError=explain(err) }
    const live=c.view.channel(ch.id) ?? ch
    return {id, name:live.name, topic:live.topic, description, descriptionError, locked:live.hasPassword,
      lifetime:lifetime(live), isDefault:live.isDefault===true, parent:String(live.parentID), ...limits(live),
      occupants:occupants(session,ch.id), children:c.view.children(ch.id).length}
  },
  // ---- Channel quick settings (right-click). Each is one channeledit the
  // server checks; the channel is named by ID and the name shown.
  async makeDefault(session,{channel:id,name}) {
    const ch=channelOf(session,id,name)
    if (ch.isDefault) throw new Refused(`${ch.name} is already the default channel.`)
    if (!ch.isPermanent) throw new Refused(plain[ErrorCode.ChannelDefaultRequirePermanent])
    await editChannel(session.client,ch.id,{isDefault:true},COMMAND)
    return {name:short(ch.name,60)}
  },
  async neededTalkPower(session,{channel:id,name,value}) {
    const ch=channelOf(session,id,name)
    if (!Number.isInteger(value) || value<0 || value>1000000) throw new Refused('Enter a talk power from 0 to 1,000,000.')
    await editChannel(session.client,ch.id,{neededTalkPower:value},COMMAND)
    return {name:short(ch.name,60),value}
  },
  // value -1 = unlimited.
  async maxClients(session,{channel:id,name,value}) {
    const ch=channelOf(session,id,name)
    if (!Number.isInteger(value) || value<-1 || value>10000) throw new Refused('Enter a limit from 0 to 10,000, or choose Unlimited.')
    await editChannel(session.client,ch.id,value===-1 ? {isMaxClientsUnlimited:true} : {maxClients:value,isMaxClientsUnlimited:false},COMMAND)
    return {name:short(ch.name,60),value}
  },
  // Everyone in your channel (or `from`) moves to `channel`, one server-checked
  // move at a time, waiting out anti-flood (524) within a 30 s budget. You stay.
  async moveAll(session,{channel:id,name,from}) {
    const c=session.client, ch=channelOf(session,id,name)
    const source=from===undefined ? c.channelID : channelOf(session,from).id
    if (source===ch.id) throw new Refused('Choose another channel than the one they are in.')
    const people=[...c.view.clients.values()].filter(p=>p.channelID===source && p.id!==c.clientID && p.type===0).slice(0,64)
    if (!people.length) throw new Refused('Nobody else is in that channel.')
    const password=session.secrets().channelPasswords.get(String(ch.id)) || undefined
    const deadline=Date.now()+30000, moved=[], failed=[]
    for (const p of people) {
      for (;;) {
        if (!session.live) throw new NotConnectedError()
        const now=c.view.client(p.id)
        if (!now || now.uid!==p.uid || now.channelID!==source) break
        try { await moveClient(c,p.id,ch.id,{...COMMAND,password}); moved.push(short(p.nickname,60)); break }
        catch (err) {
          const wait=floodWaitMs(err)
          if (wait!==undefined && Date.now()+wait+250<deadline) { await new Promise(r=>setTimeout(r,wait+250)); continue }
          failed.push({name:short(p.nickname,60),error:explain(err)})
          // A permission refusal will refuse everyone else too.
          if (err?.code===ErrorCode.PermissionsClientInsufficient || wait!==undefined) return {moved,failed,stopped:true,name:short(ch.name,60)}
          break
        }
      }
    }
    return {moved,failed,stopped:false,name:short(ch.name,60)}
  },
  async create(session,arg) {
    const name=text(arg.name,'channel name',40,{required:true}).trim()
    const topic=text(arg.topic,'topic',255,{limit:'bytes'})
    const description=text(arg.description,'description',8192,{limit:'bytes'})
    const password=text(arg.password,'password',128)
    if (!LIFETIMES.includes(arg.lifetime)) throw new Refused('Choose how long the channel lasts.')
    const parentID=parentOf(session,arg.parent)
    // Optional squad settings. Left out unless set; talk power 0 is the
    // server default, so it is not sent either. One request: a refusal
    // creates nothing and is never retried with fewer settings.
    const maxClients=optionalInt(arg.maxClients,'people limit',1,10000)
    const talk=optionalInt(arg.neededTalkPower,'required talk power',0,1000000)
    const extra={...(maxClients!==undefined && {maxClients,isMaxClientsUnlimited:false}),...(talk && {neededTalkPower:talk})}
    const c=session.client
    let id
    try { id=await createChannel(c,{name,parentID:parentID||undefined,topic:topic||undefined,description:description||undefined,password:password||undefined,...flags(arg.lifetime),...extra}) }
    catch (err) {
      const denied=err?.code===ErrorCode.PermissionsClientInsufficient && (err.failedPermission ?? session.permissionName?.(err.failedPermissionID))
      if (denied) throw new Refused(`${CREATE_DENIED[denied] ?? `Permission denied by the server (${String(denied).slice(0,60)}).`} Nothing was created.`)
      throw err
    }
    // Read back what the server keeps (its channel notification), briefly.
    let ch
    for (const end=Date.now()+2000; !(ch=c.view.channel(id)) && Date.now()<end;) await new Promise(r=>setTimeout(r,50))
    const kept=ch ? limits(ch) : null
    return {id:String(id),name,lifetime:arg.lifetime,asked:{maxClients:maxClients ?? null,neededTalkPower:talk || null},
      kept:kept && {maxClients:kept.maxUnlimited===false ? kept.maxClients : kept.maxUnlimited===true ? -1 : null,neededTalkPower:kept.neededTalkPower}}
  },
  async edit(session,arg) {
    const c=session.client, ch=channelOf(session,arg.channel,arg.name), changes=arg.changes ?? {}, settings={}
    if (changes.name!==undefined) {
      const name=text(changes.name,'channel name',40,{required:true}).trim()
      if (name!==ch.name) settings.name=name
    }
    if (changes.topic!==undefined && text(changes.topic,'topic',255,{limit:'bytes'})!==ch.topic) settings.topic=changes.topic
    if (changes.description!==undefined) settings.description=text(changes.description,'description',8192,{limit:'bytes'})
    if (changes.password==='') settings.password=''
    else if (changes.password!==undefined) settings.password=text(changes.password,'password',128,{required:true})
    if (changes.lifetime!==undefined) {
      if (!LIFETIMES.includes(changes.lifetime)) throw new Refused('Choose how long the channel lasts.')
      if (changes.lifetime!==lifetime(ch)) Object.assign(settings,flags(changes.lifetime))
    }
    if (!Object.keys(settings).length) throw new Refused('Nothing changed.')
    await editChannel(c,ch.id,settings)
    return {name:settings.name ?? ch.name}
  },
  async remove(session,{channel:id,name,force}) {
    const ch=channelOf(session,id,name)
    // Beta15 refuses deleting the default channel with 775 (invalid flags), before any permission check.
    try { await deleteChannel(session.client,ch.id,{force:force===true}) }
    catch (err) { if (err?.code===ErrorCode.ChannelInvalidFlags && ch.isDefault) throw new Refused(plain[ErrorCode.ChannelCanNotDeleteDefault]); throw err }
  },
  async relocate(session,{channel:id,name,parent}) {
    const v=session.client.view, ch=channelOf(session,id,name), target=parentOf(session,parent)
    for (let p=target; p; p=v.channel(p)?.parentID) if (p===ch.id) throw new Refused('A channel cannot move inside itself.')
    if (target===ch.parentID) throw new Refused('Nothing changed.')
    await moveChannel(session.client,ch.id,target)
  },
  async poke(session,arg) {
    const p=memberOf(session,arg)
    await pokeClient(session.client,p.id,text(arg.message,'poke message',100,{required:true}))
  },
  async move(session,arg) {
    const p=memberOf(session,arg), ch=channelOf(session,arg.channel)
    if (p.channelID===ch.id) throw new Refused(`${p.nickname} is already in ${ch.name}.`)
    await moveClient(session.client,p.id,ch.id,{password:text(arg.password,'password',128) || undefined})
  },
  async kick(session,arg) {
    const p=memberOf(session,arg)
    if (arg.scope!=='channel' && arg.scope!=='server') throw new Refused('Choose channel or server.')
    await kickClient(session.client,p.id,arg.scope==='channel'?Reason.KickChannel:Reason.KickServer,{reasonMessage:text(arg.reason,'reason',80) || undefined})
  },
  async ban(session,arg) {
    const p=memberOf(session,arg)
    if (!BAN_SECONDS.includes(arg.seconds)) throw new Refused('Choose a ban length.')
    await banClient(session.client,p.id,{durationMs:arg.seconds*1000,reason:text(arg.reason,'reason',80) || undefined})
  },
  // "Mute for me": the server stops forwarding this person's voice to us
  // (clientmute / clientunmute). Only this connection hears the difference.
  async localMute(session,arg) {
    const p=memberOf(session,arg)
    if (typeof arg.muted!=='boolean') throw new Refused('Invalid request.')
    await (arg.muted ? muteClients : unmuteClients)(session.client,[p.id],COMMAND)
    if (arg.muted) session.localMuted.add(p.id); else session.localMuted.delete(p.id)
    if (session.live) session.snapshot()
    return {muted:arg.muted}
  },
  // Live details for the User Info card and Manage Groups.
  async userInfo(session,arg) {
    const c=session.client, p=memberOf(session,arg,SELF)
    const props=await getClientProperties(c,p.id,COMMAND)
    let groups=null, groupsError=null
    try { groups=await getServerGroupsByClient(c,p.databaseID,COMMAND) }
    catch (err) { if (floodWaitMs(err)!==undefined) throw err; groupsError=explain(err) }
    const lists=await groupLists(c,COMMAND)
    const now=stillSame(session,arg,p), ch=c.view.channel(now.channelID)
    const name=id=>lists.server.find(g=>g.id===id)?.name
    // Without the live list, fall back to the IDs the view was told about.
    const mine=groups ? groups.map(g=>({id:String(g.id),name:short(g.name,60)})) : (now.serverGroups ?? []).map(id=>({id:String(id),name:short(name(id) ?? `Group ${id}`,60)}))
    const cgid=props.client_channel_group_id ?? (now.channelGroupID===undefined ? '' : String(now.channelGroupID))
    const cg=lists.channel.find(g=>String(g.id)===cgid)
    return {
      name:short(now.nickname,60), uid:short(now.uid,64),
      version:short(props.client_version,120), platform:short(props.client_platform,40),
      connectedMs:number(props.connection_connected_time), idleMs:number(props.client_idle_time ?? now.idleTimeMs),
      away:props.client_away==='1' || !!now.isAway, awayMessage:short(props.client_away_message ?? now.awayMessage,160),
      description:short(props.client_description,DESCRIPTION_MAX), country:short(props.client_country,4),
      phonetic:short(props.client_nickname_phonetic ?? now.nicknamePhonetic,PHONETIC_MAX),
      serverGroups:mine, groupsError,
      channelGroup:cg ? {id:String(cg.id),name:short(cg.name,60)} : cgid ? {id:cgid,name:`Group ${cgid}`.slice(0,30)} : null,
      channel:{id:String(now.channelID),name:short(ch?.name ?? '',60)},
      allServerGroups:regular(lists.server), allChannelGroups:regular(lists.channel),
    }
  },
  async setServerGroup(session,arg) {
    // Yourself too: an admin may drop or add their own groups. The page asks
    // before you remove one of your own (you may not get it back).
    const c=session.client, p=memberOf(session,arg,SELF)
    if (typeof arg.member!=='boolean') throw new Refused('Invalid request.')
    const group=groupOf((await groupLists(c,COMMAND)).server,arg.group,'server group')
    stillSame(session,arg,p)
    try { await (arg.member ? addClientToServerGroup : removeClientFromServerGroup)(c,group.id,p.databaseID,COMMAND) }
    catch (err) {
      if (arg.member && err?.code===ErrorCode.PermissionDuplicateEntry) throw new Refused(`${p.nickname} is already in ${group.name}.`)
      if (!arg.member && err?.code===ErrorCode.DatabaseEmptyResult) throw new Refused(`${p.nickname} is not in ${group.name}.`)
      throw err
    }
    return {group:String(group.id),name:short(group.name,60),member:arg.member}
  },
  // The channel group of this person in the channel they are in now.
  async setChannelGroup(session,arg) {
    const c=session.client, p=memberOf(session,arg,SELF)
    const group=groupOf((await groupLists(c,COMMAND)).channel,arg.group,'channel group')
    const now=stillSame(session,arg,p)
    if (typeof arg.channel==='string' && arg.channel!==String(now.channelID)) throw new Refused(`${now.nickname} moved to another channel. Review and try again.`)
    await setClientChannelGroup(c,group.id,now.channelID,now.databaseID,COMMAND)
    return {group:String(group.id),name:short(group.name,60)}
  },
  // Quick group ticks for the user menu: the regular groups the view holds
  // (no clientinfo request) and the person's announced memberships.
  async groupChoices(session,arg) {
    const c=session.client, p=memberOf(session,arg,SELF), lists=await groupLists(c,COMMAND)
    const now=stillSame(session,arg,p), mine=new Set((now.serverGroups ?? []).map(String))
    const cg=now.channelGroupID===undefined ? '' : String(now.channelGroupID)
    const sort=list=>[...list].sort((a,b)=>(Number(a.sortID)||0)-(Number(b.sortID)||0) || Number(a.id-b.id))
    return {
      server:sort(lists.server.filter(g=>g.type===GroupType.Regular)).slice(0,64).map(g=>({id:String(g.id),name:short(g.name,60),member:mine.has(String(g.id))})),
      channel:sort(lists.channel.filter(g=>g.type===GroupType.Regular)).slice(0,64).map(g=>({id:String(g.id),name:short(g.name,60),current:String(g.id)===cg})),
      channelID:String(now.channelID), channelName:short(c.view.channel(now.channelID)?.name ?? '',60), self:now.id===c.clientID,
    }
  },
  // Talk power override (client_is_talker): lets them speak in a channel
  // that needs more talk power than they have.
  async setTalker(session,arg) {
    const p=memberOf(session,arg)
    if (typeof arg.talker!=='boolean') throw new Refused('Invalid request.')
    await editClient(session.client,p.id,{isTalker:arg.talker},COMMAND)
    // The talker flag is per room: the server clears it when they move.
    return {name:short(p.nickname,60),talker:arg.talker,channel:short(session.client.view.channel(p.channelID)?.name ?? '',60)}
  },
  // Someone into the channel you are in (a channel password you joined with
  // is reused; the server checks the move).
  async moveHere(session,arg) {
    const c=session.client, p=memberOf(session,arg)
    if (p.channelID===c.channelID) throw new Refused(`${p.nickname} is already in your channel.`)
    const password=session.secrets().channelPasswords.get(String(c.channelID)) || undefined
    await moveClient(c,p.id,c.channelID,{...COMMAND,password})
    return {name:short(p.nickname,60),channel:short(c.view.channel(c.channelID)?.name ?? '',60)}
  },
  // Your own phonetic nickname and description as the server has them (the
  // view carries no description), for the profile editor.
  async myProfile(session) {
    const c=session.client, props=await getClientProperties(c,c.clientID,COMMAND)
    return {phonetic:short(props.client_nickname_phonetic ?? c.view.client(c.clientID)?.nicknamePhonetic,PHONETIC_MAX),description:short(props.client_description,DESCRIPTION_MAX)}
  },
  // ---- Profile depth. Your own phonetic nickname (client_nickname_phonetic):
  // beta15 lets guests set it, up to 30 characters (31 is refused with 1541),
  // and pushes it into everyone's view.
  async setPhonetic(session,arg) {
    const value=text(arg.phonetic,'phonetic nickname',PHONETIC_MAX).trim()
    if (/[\p{Cc}\p{Bidi_Control}]/u.test(value)) throw new Refused('Use letters, numbers and spaces only.')
    try { await updateClient(session.client,{nicknamePhonetic:value},COMMAND) }
    catch (err) { if (err?.code===ErrorCode.ParameterInvalidSize) throw new Refused(`Up to ${PHONETIC_MAX} characters.`); throw err }
    if (session.live) session.snapshot()
    return {phonetic:value}
  },
  // A description (client_description): your own ({self:true}) or another
  // person's (needs the server's modify permission). Beta15 guests get 2568
  // even for their own; that refusal is explained, never worked around.
  async setDescription(session,arg) {
    const value=text(arg.description,'description',DESCRIPTION_MAX)
    if (/[\u0000-\u0008\u000b-\u001f\u007f\p{Bidi_Control}]/u.test(value)) throw new Refused('Use plain text only.')
    const c=session.client, id=arg.self===true ? c.clientID : memberOf(session,arg).id
    try { await editClient(c,id,{description:value},COMMAND) }
    catch (err) {
      if (err?.code===ErrorCode.PermissionsClientInsufficient) throw new Refused(arg.self===true
        ? 'This server doesn’t let your groups set a description (b_client_modify_own_description).'
        : 'This server doesn’t let your groups change other people’s descriptions (b_client_modify_description).')
      if (err?.code===ErrorCode.ParameterInvalidSize) throw new Refused('This server refused a description this long.')
      throw err
    }
    return {description:value}
  },
  // ---- Complaints. Filing works for guests on beta15; listing and removing
  // need b_client_complain_list / _delete. A target with more power than you
  // is refused (2568).
  async complain(session,arg) {
    const p=memberOf(session,arg), message=text(arg.message,'reason',COMPLAINT_MAX,{required:true}).trim()
    try { await addComplaint(session.client,p.databaseID,message,COMMAND) }
    catch (err) {
      if (err?.code===ErrorCode.PermissionsClientInsufficient || err?.code===ErrorCode.PermissionsInsufficientPermissionPower || err?.code===ErrorCode.PermissionsInsufficientGroupPower)
        throw new Refused('The server didn’t accept this report. You may have already reported them, or their rank is protected.')
      if (err?.code===ErrorCode.DatabaseDuplicateEntry) throw new Refused(`You already reported ${p.nickname}.`)
      throw err
    }
    return {name:short(p.nickname,60)}
  },
  // Complaints on the server, all or only those against one person ({client,
  // ref}). Rows carry a one-use key; Dismiss names a row from this list only.
  async complaints(session,arg) {
    const c=session.client, about=arg.client===undefined ? undefined : memberOf(session,arg)
    let list
    try { list=await listComplaints(c,{...COMMAND,targetDatabaseID:about?.databaseID}) }
    catch (err) {
      if (err?.code===ErrorCode.DatabaseEmptyResult) list=[]
      else if (err?.code===ErrorCode.PermissionsClientInsufficient) throw new Refused('Your groups can’t view complaints on this server (b_client_complain_list).')
      else throw err
    }
    const seen=new Map(), online=new Map([...c.view.clients.values()].map(p=>[String(p.databaseID),p]))
    const rows=list.slice(0,200).map(x=>{
      const key=randomUUID()
      seen.set(key,{target:x.targetDatabaseID,from:x.fromDatabaseID,name:short(x.targetName,60)})
      return {key,target:short(x.targetName,60),from:short(x.fromName,60),message:short(x.message,COMPLAINT_MAX),
        at:x.createdAt instanceof Date && Number.isFinite(x.createdAt.getTime()) ? x.createdAt.getTime() : null,
        online:online.has(String(x.targetDatabaseID))}
    })
    session.complaintsSeen=seen
    return {rows}
  },
  // Dismiss one listed complaint, or ({all:true}) every complaint against its target.
  async dismissComplaint(session,{key,all}) {
    const row=typeof key==='string' ? session.complaintsSeen?.get(key) : undefined
    if (!row) throw new Refused('This list is out of date. Refresh it and try again.')
    if (all===true) await deleteAllComplaints(session.client,row.target,COMMAND)
    else await deleteComplaint(session.client,row.target,row.from,COMMAND)
    for (const [k,r] of session.complaintsSeen) if (all===true ? r.target===row.target : k===key) session.complaintsSeen.delete(k)
    return {name:row.name,all:all===true}
  },
  // ---- Wave 031 (behaviour measured on TeamSpeak 6.0.0-beta15)
  // Priority speaker: b_client_is_priority_speaker by database ID, server-wide
  // (client permission) or only while they are in one room (channel-client
  // permission). The server shows the flag to everyone and attenuates nobody.
  // Taking it away puts back exactly what was there before we set it.
  async priority(session,arg) {
    const c=session.client, p=memberOf(session,arg,SELF)
    if (typeof arg.on!=='boolean' || (arg.scope!=='server' && arg.scope!=='channel')) throw new Refused('Invalid request.')
    const perm=permissionByName('b_client_is_priority_speaker'), dbid=p.databaseID
    const room=arg.scope==='channel' ? (arg.channel===undefined ? p.channelID : channelOf(session,arg.channel).id) : undefined
    const key=`${arg.scope}:${dbid}:${room ?? ''}`
    const prior=session.priorityPrior ??= new Map()
    const read=async()=>{
      const rows=room===undefined ? await listClientPermissions(c,dbid,COMMAND) : await listChannelClientPermissions(c,room,dbid,COMMAND)
      const own=rows.find(r=>permissionName(session,r.permission)==='b_client_is_priority_speaker')
      return own ? Number(own.value) : null
    }
    if (arg.on) {
      // What was set by hand before (none = null); a list we may not read
      // stays unknown and the later removal simply deletes ours.
      if (!prior.has(key)) { try { prior.set(key,await read()) } catch (err) { if (floodWaitMs(err)!==undefined) throw err; prior.set(key,undefined) } }
      if (room===undefined) await addClientPermission(c,dbid,perm,1,COMMAND)
      else await addChannelClientPermission(c,room,dbid,perm,1,COMMAND)
    } else {
      const before=prior.get(key)
      if (typeof before==='number') {
        if (room===undefined) await addClientPermission(c,dbid,perm,before,COMMAND)
        else await addChannelClientPermission(c,room,dbid,perm,before,COMMAND)
      } else {
        try {
          if (room===undefined) await deleteClientPermission(c,dbid,perm,COMMAND)
          else await deleteChannelClientPermission(c,room,dbid,perm,COMMAND)
        } catch (err) { if (err?.code!==ErrorCode.DatabaseEmptyResult) throw err }
      }
      prior.delete(key)
    }
    return {name:short(p.nickname,60),on:arg.on,scope:arg.scope,channel:room===undefined ? null : short(c.view.channel(room)?.name ?? '',60)}
  },
  // Sibling order: after = '0' (first) or the id of a sibling it goes after.
  // beta15: channeledit channel_order (channelmove to the same parent is 770).
  async reorder(session,{channel:id,name,after}) {
    const v=session.client.view, ch=channelOf(session,id,name)
    let order=0n
    if (after!=='0' && after!=='' && after!==undefined) {
      const sib=channelOf(session,after)
      if (sib.id===ch.id || sib.parentID!==ch.parentID) throw new Refused('Choose a channel next to it.')
      order=sib.id
    }
    const siblings=v.children(ch.parentID), before=siblings[siblings.findIndex(s=>s.id===ch.id)-1]
    if ((before?.id ?? 0n)===order) throw new Refused('Nothing changed.')
    await editChannel(session.client,ch.id,{order},COMMAND)
    return {name:short(ch.name,60)}
  },
  // Room facts an admin may change in one channeledit: voice quality (0-10),
  // room + subrooms limit (-1 = no limit), delete delay of a temporary room
  // (seconds) and the phonetic name. Only changed values are sent.
  async roomSettings(session,arg) {
    const ch=channelOf(session,arg.channel,arg.name), changes=arg.changes ?? {}, settings={}
    if (changes.quality!==undefined) {
      if (!Number.isInteger(changes.quality) || changes.quality<0 || changes.quality>10) throw new Refused('Choose a voice quality from 0 to 10.')
      if (changes.quality!==ch.codecQuality) settings.codecQuality=changes.quality
    }
    if (changes.familyMax!==undefined) {
      const n=changes.familyMax
      if (!Number.isInteger(n) || n<-1 || n>10000) throw new Refused('Enter a limit from 0 to 10,000, or choose No limit.')
      Object.assign(settings,n===-1 ? {isMaxFamilyClientsUnlimited:true,isMaxFamilyClientsInherited:false} : {maxFamilyClients:n,isMaxFamilyClientsUnlimited:false,isMaxFamilyClientsInherited:false})
    }
    if (changes.deleteDelay!==undefined) {
      const s=changes.deleteDelay
      if (!Number.isInteger(s) || s<0 || s>86400) throw new Refused('Enter a delay from 0 to 86,400 seconds.')
      settings.deleteDelayMs=s*1000
    }
    if (changes.phonetic!==undefined) {
      const ph=text(changes.phonetic,'phonetic name',30)
      if (ph!==(ch.namePhonetic ?? '')) settings.namePhonetic=ph
    }
    if (!Object.keys(settings).length) throw new Refused('Nothing changed.')
    try { await editChannel(session.client,ch.id,settings,COMMAND) }
    catch (err) {
      const denied=err?.code===ErrorCode.PermissionsClientInsufficient && permissionName(session,err.failedPermissionID ?? err.failedPermission)
      if (denied==='i_channel_create_modify_with_temp_delete_delay') throw new Refused('This server doesn’t let you set a delete delay. Nothing was changed.')
      throw err
    }
    return {name:short(ch.name,60)}
  },
  // Group names and icons are not announced when they change: ask again
  // (guests may list groups), so the badge table follows.
  async refreshGroups(session) {
    await listServerGroups(session.client,COMMAND)
    await listChannelGroups(session.client,COMMAND)
    if (session.live) session.snapshot()
  },
}
const PHONETIC_MAX=30, DESCRIPTION_MAX=200, COMPLAINT_MAX=200

const plain={
  [ErrorCode.ClientInvalidID]:'That person is no longer connected.',
  [ErrorCode.ChannelInvalidID]:'This channel no longer exists.',
  [ErrorCode.ChannelAlreadyIn]:'They are already in that channel.',
  [ErrorCode.ChannelNameInUse]:'A channel with this name already exists here.',
  [ErrorCode.ChannelNotEmpty]:'This channel or one of its sub-channels has people in it.',
  [ErrorCode.ChannelCanNotDeleteDefault]:'The default channel cannot be deleted.',
  [ErrorCode.ChannelDefaultRequirePermanent]:'The default channel must stay permanent.',
  [ErrorCode.ChannelInvalidFlags]:'The server does not allow these channel settings here. The default channel must stay permanent and cannot be deleted.',
  [ErrorCode.ChannelParentNotPermanent]:'This parent channel does not allow that lifetime. Choose a permanent parent or a shorter lifetime.',
  [ErrorCode.ChannelMaxClientsReached]:'That channel is full.',
  [ErrorCode.ChannelMaxFamilyReached]:'That channel group is full.',
  [ErrorCode.ChannelInvalidPassword]:'Incorrect channel password.',
  [ErrorCode.PermissionInvalidGroupID]:'That group no longer exists.',
  [ErrorCode.PermissionDefaultGroupForbidden]:'The server default group cannot be added or removed by hand.',
}
// A permission as a listing row ({permission:{id|name}}), an id or a name -> its name.
export function permissionName(session,value) {
  const p=value?.permission ?? value
  if (typeof p==='string' && !/^\d+$/.test(p)) return p
  const id=typeof p==='object' && p!==null ? (p.name ?? p.id) : p
  if (typeof id==='string' && !/^\d+$/.test(id)) return id
  return id===undefined || id===null ? undefined : session?.permissionName?.(String(id))
}
// What a refusal means, in plain words, by the permission the server named
// (2568 carries failedPermissionID; guests may read permissionlist on beta15,
// so the name is known). Unknown names keep the generic sentence; the raw id
// and name travel separately as details (moderate().detail).
const NEEDS={
  b_client_ban_list:'see the ban list', b_client_ban_create:'ban people', b_client_kick_from_server:'kick people from the server',
  b_client_kick_from_channel:'kick people from a channel', b_client_move:'move people', b_client_poke:'poke people',
  b_client_use_channel_commander:'be Channel Commander', b_client_delete_dbproperties:'delete saved users',
  b_virtualserver_client_dblist:'list everyone who has ever connected', b_virtualserver_client_dbsearch:'search everyone who has ever connected',
  b_virtualserver_client_dbinfo:'see saved details about a user', b_virtualserver_servergroup_create:'create or copy server groups',
  b_virtualserver_servergroup_client_list:'see who is in a server group', b_virtualserver_permission_find:'look up permissions',
  b_client_permissionoverview_view:'see someone’s permissions', b_client_permissionoverview_own:'see your own permissions',
  b_channel_create_child:'create or reorder channels inside another one', b_channel_modify_sortorder:'reorder channels',
  i_channel_needed_subscribe_power:'see who is in that room', i_channel_create_modify_with_temp_delete_delay:'set a delete delay',
  b_client_offline_textmessage_send:'send offline messages', b_virtualserver_modify_name:'rename the server',
  i_ft_needed_file_upload_power:'upload files here', i_ft_needed_file_delete_power:'delete files here',
  i_ft_needed_file_rename_power:'move or rename files here', i_ft_needed_directory_create_power:'create folders here',
  i_ft_needed_file_browse_power:'browse files here', i_client_needed_whisper_power:'whisper to them',
  i_client_needed_permission_modify_power:'change their permissions', i_client_permission_modify_power:'change permissions',
  b_channel_modify_codec_quality:'change the voice quality', b_channel_modify_maxfamilyclients:'change the room and subrooms limit',
  b_channel_modify_name_phonetic:'change how the name is spoken', b_channel_modify_temp_delete_delay:'change the delete delay',
  b_client_set_flag_talker:'let people talk', b_channel_join_permanent:'join this room',
}
export function explainDenied(session,err) {
  const name=permissionName(session,err?.failedPermissionID ?? err?.failedPermission) ?? (/failed on (\w+)/.exec(String(err?.serverMessage ?? err?.message ?? ''))?.[1])
  const id=err?.failedPermissionID ?? null
  return {text:NEEDS[name] ? `This server doesn’t let you ${NEEDS[name]}.` : 'Permission denied by the server.', detail:{code:err?.code ?? null, permission:name ?? null, id:id===null ? null : Number(id)}}
}
// The raw refusal for a folded "Server details" line (ui/denial.js): code,
// permission name and id when the server named one. undefined when the
// error is not a server answer (the plain sentence is then all there is).
export function refusalDetail(session,err) {
  const e=err?.cause?.code!==undefined && err?.code===undefined ? err.cause : err
  if (typeof e?.code!=='number') return undefined
  if (e.code===ErrorCode.PermissionsClientInsufficient) return explainDenied(session,e).detail
  const named=/failed on (\w+)/.exec(String(e.serverMessage ?? e.message ?? ''))?.[1]
  return {code:e.code,permission:named ?? null,id:null}
}
export function explain(err,session) {
  if (err instanceof Refused) return err.message
  const wait=floodWaitMs(err)
  if (wait!==undefined) return `TeamSpeak is limiting requests. Try again in ${Math.max(1,Math.ceil(wait/1000))} s.`
  // The voice protocol reports only a numeric permission ID; the per-connection
  // permissionlist (watchRights) names it.
  if (err?.code===ErrorCode.PermissionsClientInsufficient) return explainDenied(session,err).text
  if (err?.code===ErrorCode.PermissionsInsufficientGroupPower || err?.code===ErrorCode.PermissionsInsufficientPermissionPower) return 'Permission denied by the server: your permission power is too low for this person or setting.'
  if (plain[err?.code]) return plain[err.code]
  if (err instanceof CommandTimeoutError) return 'The server did not answer in time. The action may still have taken effect.'
  if (err instanceof NotConnectedError) return 'Not connected.'
  if (typeof err?.code==='number' && typeof err?.serverMessage==='string') return `The server refused this request (${err.code}: ${err.serverMessage.slice(0,120)}).`
  return 'Request failed. Check your connection.'
}

export async function moderate(session,arg) {
  if (!session?.live) return {error:'Not connected.'}
  const run=Object.hasOwn(operations,arg?.op) && operations[arg.op]
  if (!run) return {error:'Invalid request.'}
  // Honour TeamSpeak's named anti-flood wait (524): beta15 lengthens it for
  // every command refused meanwhile, so nothing is sent until it has passed.
  const wait=(session.floodUntil ?? 0)-Date.now()
  if (wait>0) return {error:`TeamSpeak is limiting requests. Try again in ${Math.max(1,Math.ceil(wait/1000))} s.`}
  try { return {value:await run(session,arg) ?? null} }
  catch (err) {
    const named=floodWaitMs(err)
    if (named!==undefined) session.floodUntil=Math.max(session.floodUntil ?? 0,Date.now()+named+250)
    const detail=refusalDetail(session,err)
    return {error:explain(err,session),...(detail && {detail})}
  }
}

// Incoming moderation events for this session only. Names and texts are the
// server's; the renderer shows them as text.
export function watchModeration(session) {
  const c=session.client, name=id=>c.view.channel(id)?.name ?? 'another channel'
  // Who poked, exactly: client id + UID + this roster entry's ref, so Reply
  // never goes by nickname (a client id can be reused, a name copied).
  c.on('poked',e=>{
    const entry=session.recipients?.get(e.invokerID), uid=String(e.invokerUID ?? '')
    session.emit('moderation',{type:'poke',from:e.invokerName,text:e.message,id:Number(e.invokerID) || 0,uid,ref:uid && entry?.uid===uid ? entry.ref : ''})
  })
  // A forced delete reports everyone inside as kicked, including the deleter.
  c.on('kicked',e=>e.invokerID!==c.clientID && session.emit('moderation',{type:e.reason===Reason.KickChannel?'kickChannel':e.reason===Reason.KickServerBan?'ban':'kickServer',
    by:e.invokerName,reason:e.reasonMessage,seconds:e.banDurationMs===undefined?undefined:Math.round(e.banDurationMs/1000)}))
  // Creating a temporary channel moves you in (beta15: as a server move, not
  // your own): that is not someone moving you, so no "moved you" notice.
  const madeByMe=new Set()
  c.on('channelCreated',e=>{ if (e.invokerID===c.clientID) { madeByMe.add(e.channelID); if (madeByMe.size>32) madeByMe.delete(madeByMe.values().next().value) } })
  c.on('clientMoved',e=>{
    if (e.clientID===c.clientID && e.reason===Reason.Moved && e.invokerID!==c.clientID && !madeByMe.has(e.targetChannelID)) session.emit('moderation',{type:'moved',by:e.invokerName,channel:name(e.targetChannelID)})
  })
  c.on('channelDescriptionChanged',e=>session.emit('moderation',{type:'description',channel:String(e.channelID)}))
  // The connect-time subscribe-all does not cover channels made later (beta15):
  // follow them too, so people inside stay visible. A refusal leaves the
  // channel listed without its occupants, as before.
  c.on('channelCreated',e=>{ if (session.live) subscribeChannel(c,e.channelID).catch(()=>{}) })
  watchRights(session)
}

// ---- Your own server-level rights, for display only (the header's Admin
// bug, Become admin…). The server pushes notifyclientneededpermissions to
// every voice client: its own values of a fixed set of permissions a client
// UI uses, at join and again as changes (0 = taken away) whenever its groups
// or their permissions change. beta15 (lab, wave029 lane chan): a guest gets
// 16 rows, the Server Admin group (even renamed) adds b_virtualserver_modify_*
// and the group/permission powers; Channel Admin of your own room adds only
// channel-level rights; a powerless group named "Admin…" adds nothing.
// Permission ids differ between server builds: their names come from one
// permissionlist read per connection (guests may read it on beta15). No
// polling, no permget. Unknown (list refused, nothing pushed) = {known:false}
// and the renderer falls back to group names. The server still decides every
// action and its refusals stay as they are.
const SERVER_RIGHT=/^b_virtualserver_modify_|^b_virtualserver_servergroup_(create|delete)$|^b_virtualserver_token_add$|^i_permission_modify_power$/
function watchRights(session) {
  const c=session.client, values=new Map()
  // rev: bumped whenever a pushed value changes, so the page can re-check
  // things the summary below does not carry (e.g. file rights for pins).
  let names=null, asked=false, timer=null, rev=0
  const changed=()=>{ if (!timer) timer=setTimeout(()=>{ timer=null; if (session.live) session.snapshot() },60) }
  c.on('notification',({name,params})=>{
    if (name!=='notifyclientneededpermissions') return
    const id=params?.permid, value=Number(params?.permvalue)
    if (typeof id!=='string' || !/^\d{1,6}$/.test(id) || !Number.isFinite(value)) return
    if (values.get(id)!==value) rev++
    if (values.size<4096 || values.has(id)) values.set(id,value)
    if (names) changed()
  })
  async function load() {
    for (let attempt=0; attempt<2 && session.live; attempt++) {
      try {
        const list=await listPermissions(c,{timeoutMs:8000})
        names=new Map(list.slice(0,4096).map(p=>[String(p.id),String(p.name ?? '')]))
        return changed()
      } catch (err) {
        const wait=floodWaitMs(err)
        if (wait===undefined || wait>15000) return
        await new Promise(r=>setTimeout(r,wait+250))
      }
    }
  }
  session.permissionName=id=>names?.get(String(id))
  session.rights=()=>{
    if (!asked && session.live) { asked=true; void load() }
    if (!names || !values.size) return {known:false}
    // Pushed UI rights the page offers controls for (Wave 031). The server
    // pushes the permissions you hold (beta15: a guest's set has no
    // b_client_use_channel_commander and clientupdate then answers 2568), so
    // absent from a known set = not granted.
    const pushed=name=>{ for (const [id,value] of values) if (names.get(id)===name) return value>0; return false }
    const extra={commander:pushed('b_client_use_channel_commander'),rev}
    for (const [id,value] of values) if (value>0 && SERVER_RIGHT.test(names.get(id) ?? '')) return {known:true,admin:true,...extra}
    return {known:true,admin:false,...extra}
  }
}
