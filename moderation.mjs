// Channel management and member moderation for one live Session. The server
// decides every permission: requests go out as typed and refusals come back
// in plain words. Nothing here grants, assumes or caches admin rights.
import {banClient, CommandTimeoutError, createChannel, deleteChannel, editChannel, ErrorCode, floodWaitMs, kickClient, moveChannel, moveClient, NotConnectedError, pokeClient, Reason} from '@honeybbq/teamspeak'
import {getChannelDescription, subscribeChannel} from '@honeybbq/teamspeak/client'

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
function memberOf(session,{client,ref}) {
  const c=session.client
  if (!Number.isSafeInteger(client) || typeof ref!=='string') throw new Refused('Invalid member.')
  const current=c.view.client(client), known=session.recipients.get(client)
  if (!current || !known || known.ref!==ref || known.uid!==current.uid || known.name!==current.nickname) throw new Refused('That person left or changed identity. Nothing was sent.')
  if (client===c.clientID) throw new Refused('Choose someone else.')
  return current
}
const occupants=(session,id)=>[...session.client.view.clients.values()].filter(p=>p.channelID===id).length

const operations={
  async inspect(session,{channel:id}) {
    const c=session.client, ch=channelOf(session,id)
    let description=null, descriptionError=null
    try { description=await getChannelDescription(c,ch.id) } catch (err) { descriptionError=explain(err) }
    const live=c.view.channel(ch.id) ?? ch
    return {id, name:live.name, topic:live.topic, description, descriptionError, locked:live.hasPassword,
      lifetime:lifetime(live), isDefault:live.isDefault, maxClients:live.maxClients, parent:String(live.parentID),
      occupants:occupants(session,ch.id), children:c.view.children(ch.id).length}
  },
  async create(session,arg) {
    const name=text(arg.name,'channel name',40,{required:true}).trim()
    const topic=text(arg.topic,'topic',255,{limit:'bytes'})
    const description=text(arg.description,'description',8192,{limit:'bytes'})
    const password=text(arg.password,'password',128)
    if (!LIFETIMES.includes(arg.lifetime)) throw new Refused('Choose how long the channel lasts.')
    const parentID=parentOf(session,arg.parent)
    const id=await createChannel(session.client,{name,parentID:parentID||undefined,topic:topic||undefined,description:description||undefined,password:password||undefined,...flags(arg.lifetime)})
    return {id:String(id),name}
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
}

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
}
export function explain(err) {
  if (err instanceof Refused) return err.message
  const wait=floodWaitMs(err)
  if (wait!==undefined) return `TeamSpeak is limiting requests. Try again in ${Math.max(1,Math.ceil(wait/1000))} s.`
  // The voice protocol reports only a numeric permission ID; WebQuery names it.
  if (err?.code===ErrorCode.PermissionsClientInsufficient) return `Permission denied by the server${typeof err.failedPermission==='string'?` (${err.failedPermission.slice(0,60)})`:''}.`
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
  try { return {value:await run(session,arg) ?? null} }
  catch (err) { return {error:explain(err)} }
}

// Incoming moderation events for this session only. Names and texts are the
// server's; the renderer shows them as text.
export function watchModeration(session) {
  const c=session.client, name=id=>c.view.channel(id)?.name ?? 'another channel'
  c.on('poked',e=>session.emit('moderation',{type:'poke',from:e.invokerName,text:e.message}))
  // A forced delete reports everyone inside as kicked, including the deleter.
  c.on('kicked',e=>e.invokerID!==c.clientID && session.emit('moderation',{type:e.reason===Reason.KickChannel?'kickChannel':e.reason===Reason.KickServerBan?'ban':'kickServer',
    by:e.invokerName,reason:e.reasonMessage,seconds:e.banDurationMs===undefined?undefined:Math.round(e.banDurationMs/1000)}))
  c.on('clientMoved',e=>{
    if (e.clientID===c.clientID && e.reason===Reason.Moved && e.invokerID!==c.clientID) session.emit('moderation',{type:'moved',by:e.invokerName,channel:name(e.targetChannelID)})
  })
  c.on('channelDescriptionChanged',e=>session.emit('moderation',{type:'description',channel:String(e.channelID)}))
  // The connect-time subscribe-all does not cover channels made later (beta15):
  // follow them too, so people inside stay visible. A refusal leaves the
  // channel listed without its occupants, as before.
  c.on('channelCreated',e=>{ if (session.live) subscribeChannel(c,e.channelID).catch(()=>{}) })
}
