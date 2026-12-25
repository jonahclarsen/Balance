import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blockedBy, effectiveStatus, settle, staleSince, SETTLE_MS } from './policy.js'
const target={id:'yt',kind:'domain',value:'youtube.com',category:'entertainment'}
const fixture=()=>({version:1,enabled:true,refreshAt:Date.now()+100000,modes:[{id:'dolo',name:'Dolo',active:true,targets:[target],allTargets:[target]}]})
test('domain matching prevents suffix bypasses without blocking unrelated domains',()=>{
 const d=fixture();assert.deepEqual(blockedBy(d,'https://www.youtube.com/watch?v=private'),[{mode:'dolo',name:'Dolo',target:'yt'}])
 for(const url of ['https://notyoutube.com/','https://youtube.com.evil.test/','https://example.com/?url=youtube.com','file:///youtube.com']) assert.deepEqual(blockedBy(d,url),[])
})
test('YouTube Studio stays open while youtube.com is blocked',()=>{
 const d=fixture()
 for(const url of ['https://www.youtube.com/','https://music.youtube.com/']) assert.equal(blockedBy(d,url).length,1)
 assert.deepEqual(blockedBy(d,'https://studio.youtube.com/channel/x'),[])
 assert.deepEqual(blockedBy(d,'https://www.youtube.com/embed/x','','https://studio.youtube.com/'),[])
})
test('Facebook work tools stay open while facebook.com is blocked',()=>{
 const d=fixture();d.modes[0].targets=[{id:'fb',kind:'domain',value:'facebook.com',category:'social'}]
 assert.equal(blockedBy(d,'https://www.facebook.com/').length,1)
 for(const url of ['https://business.facebook.com/events_manager2','https://adsmanager.facebook.com/','https://developers.facebook.com/docs']) assert.deepEqual(blockedBy(d,url),[])
 assert.deepEqual(blockedBy(d,'https://www.facebook.com/plugins/x','','https://business.facebook.com/latest'),[])
 assert.equal(blockedBy(d,'https://www.facebook.com/plugins/x','','https://example.com/').length,1)
 d.modes[0].targets.push({id:'biz',kind:'domain',value:'business.facebook.com',category:'custom'})
 assert.equal(blockedBy(d,'https://business.facebook.com/').length,1)
})
test('Claude settings stay open while claude.ai is blocked',()=>{
 const d=fixture();d.modes[0].targets=[{id:'claude',kind:'domain',value:'claude.ai',category:'ai'}]
 for(const url of ['https://claude.ai/new#settings/usage','https://claude.ai/#settings','https://claude.ai/settings/usage','https://claude.ai/settings']) assert.deepEqual(blockedBy(d,url),[])
 for(const url of ['https://claude.ai/new','https://claude.ai/chat/abc#settings/usage','https://claude.ai/settingsx','https://claude.ai/new#settingsx','https://evil.claude.ai/settings/usage']) assert.equal(blockedBy(d,url).length,1)
})
test('ChatGPT settings stay open while chatgpt.com is blocked',()=>{
 const d=fixture();d.modes[0].targets=[{id:'chatgpt',kind:'domain',value:'chatgpt.com',category:'ai'}]
 for(const url of ['https://chatgpt.com/settings/usage?tab=overview','https://chatgpt.com/settings','https://chatgpt.com/#settings/Usage']) assert.deepEqual(blockedBy(d,url),[])
 for(const url of ['https://chatgpt.com/','https://chatgpt.com/c/abc#settings/usage','https://chatgpt.com/settingsx','https://chatgpt.com/?next=/settings/usage','https://evil.chatgpt.com/settings/usage']) assert.equal(blockedBy(d,url).length,1)
})
test('a stale unlocked snapshot restores targets instead of extending a pass',()=>{
 const d=fixture();d.modes[0].targets=[];d.modes[0].active=false;d.refreshAt=1
 assert.equal(effectiveStatus(d).aiBlocked,true);assert.equal(blockedBy(d,'https://youtube.com').length,1)
})
test('a feed just found stale keeps its rules until it stays stale',()=>{
 const d=fixture(),now=Date.now();d.modes[0].targets=[];d.modes[0].active=false
 assert.equal(staleSince(d,null,now),null);assert.equal(settle(d,null,now),d)
 d.refreshAt=now-3600000
 const since=staleSince(d,null,now);assert.equal(since,now)
 assert.equal(effectiveStatus(settle(d,since,now),now).stale,undefined)
 const later=now+SETTLE_MS;assert.equal(staleSince(d,since,later),now)
 assert.equal(effectiveStatus(settle(d,since,later),later).stale,true)
 d.refreshAt=later+60000;assert.equal(staleSince(d,since,later),null)
})
test('a chosen Discord channel blocks only its threads',()=>{
 const d=fixture();d.modes[0].targets=d.modes[0].allTargets=[{id:'frank',kind:'discord',value:'456',category:'ai'}]
 assert.deepEqual(blockedBy(d,'https://discord.com/channels/123/456/threads/789'),[{mode:'dolo',name:'Dolo',target:''}])
 for(const url of ['https://discord.com/channels/123/456','https://discord.com/channels/123/456/789','https://discord.com/channels/123/999/threads/789','https://discord.com.evil.test/channels/123/456/threads/789']) assert.deepEqual(blockedBy(d,url),[])
 const parent='111111111111111111'
 d.modes[0].targets.push({id:'main',kind:'discord',value:parent,category:'ai'})
 assert.equal(blockedBy(d,'https://discord.com/channels/123/222222222222222222',parent).length,1)
 assert.deepEqual(blockedBy(d,`https://discord.com/channels/123/${parent}`,parent),[])
 assert.deepEqual(blockedBy(d,'https://discord.com/channels/123/222222222222222222','333333333333333333'),[])
 d.refreshAt=1;assert.equal(blockedBy(d,'https://discord.com/channels/123/456/threads/789').length,1)
})

test('Frank IDs gate only touch-grass conversations, including stale passes', () => {
  const now=Date.now();
  const status={version:1,enabled:true,refreshAt:now+60000,frankThreads:['123456789012345678'],modes:[{id:'touch-grass',name:'Touch grass',active:true,targets:[],allTargets:[]}]};
  const url='https://discord.com/channels/999999999999999999/123456789012345678';
  assert.equal(blockedBy(status,url).length,1);
  assert.equal(blockedBy(status,'https://discord.com/channels/999999999999999999/222222222222222222').length,0);
  status.modes[0].active=false;assert.equal(blockedBy(status,url).length,0);
  status.refreshAt=now-1;assert.equal(blockedBy(status,url).length,1);
});
