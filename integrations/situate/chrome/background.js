import { effectiveStatus, blockedBy, settle, staleSince } from './policy.js'
let snapshot
let pending
let since = null
// Discord tabs ask the host to refresh Frank thread IDs, so Frank's server is contacted only while Discord is open.
const isDiscord = url => { try { return /(^|\.)discord\.com$/.test(new URL(url).hostname) } catch { return false } }
async function status(discord = false) {
  if (!pending) pending = chrome.runtime.sendNativeMessage('app.balance.situate', discord ? { type:'status', discord:true } : { type:'status' })
    .then(async value => { if(value.version !== 1) throw new Error('Invalid status'); snapshot=value; await chrome.storage.local.set({ situate:value }); return value })
    .catch(async () => { snapshot ??= (await chrome.storage.local.get('situate')).situate; return snapshot })
    .finally(() => { pending=null })
  const value = await pending
  since = staleSince(value, since)
  return effectiveStatus(settle(value, since))
}
chrome.runtime.onMessage.addListener((message,sender,reply) => {
  if (message.type === 'status' && !sender.tab) { status().then(s => reply(s ?? { error:'Open Balance and install the Situate native host.' })); return true }
  if (message.type !== 'check' || !sender.tab || !sender.url) return false
  // Only the sender's own browser-provided URL is inspected, never an arbitrary URL from a page.
  // The page may only name a thread's parent channel, which can add a block but never lift one.
  status(isDiscord(sender.url)).then(s => reply({ blocked:blockedBy(s,sender.url,typeof message.parent === 'string' ? message.parent : '',sender.frameId ? sender.tab.url ?? '' : ''), stale:!!s?.stale, ready:!!s }))
  return true
})
