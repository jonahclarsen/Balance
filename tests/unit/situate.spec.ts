import { test, expect } from '@playwright/test'
import { choosesLength, defaults, forwardsCodes, regenerate, reminderWindow, epoch, enableMode, endPass, grant, isActive, backOn, headsUp, nextChange, sitePasses, questions, quizProgress, validate, matches, sunset, sunsetLocation, followTimeZone, upgradePresets, timeZoneLocation, type Reminder } from '../../src/lib/situate/core'
import { reconcileRules, sharedRules } from '../../src/lib/situate/sharing'
const date = (day:number,hour:number,minute=0) => new Date(2026,9,17+day,hour,minute).getTime()
// Clock times only: sunset would otherwise follow the machine's time zone.
const fixture = (now=date(0,12)) => regenerate(defaults(now), now, null)
test('default modes, reset clocks and device scope', () => {
  const d=fixture();validate(d)
  expect(d.settings.wakeMinutes).toBe(420)
  expect(isActive(d,d.modes[0],'mac',date(0,12))).toBe(true)
  expect(isActive(d,d.modes.find(m=>m.id==='discord')!,'android',date(0,12))).toBe(false)
  expect(isActive(enableMode(d,'discord',date(0,12)),d.modes.find(m=>m.id==='discord')!,'android',date(0,12))).toBe(true)
  expect(isActive(enableMode(d,'discord',date(0,12)),d.modes.find(m=>m.id==='discord')!,'mac',date(0,12))).toBe(true)
})
test('dolo requires a yes and cannot bypass missing answers', () => {
  const now=date(0,12);const d=enableMode(fixture(),'touch-grass',now)
  expect(() => grant(d,'dolo',{},now,now)).toThrow('Complete')
  expect(() => grant(d,'dolo',{thrust:false},now,now)).toThrow('Complete')
  const allowed=grant(d,'dolo',{thrust:true},now,now)
  expect(isActive(allowed,d.modes[0],'mac',now)).toBe(false)
  expect(isActive(allowed,d.modes[1],'mac',now)).toBe(true)
  expect(isActive(allowed,d.modes[0],'mac',date(0,21,30))).toBe(true)
})
test('an evening-only mode turns off by day without questions, until evening', () => {
  const now=date(0,12);const d=enableMode(fixture(),'touch-grass',now)
  // Rules saved with day questions ignore them too.
  d.modes[1].dayQuiz=[{id:'planned',text:'Have you planned tomorrow?',required:true}]
  expect(questions(d,d.modes[1],now)).toEqual([])
  expect(questions(d,d.modes[1],date(0,21,30)).map(q=>q.id)).toEqual(['peed','bed'])
  expect(questions(d,{ ...d.modes[1], eveningOnly:false },now).map(q=>q.id)).toEqual(['planned'])
  const allowed=grant(d,'touch-grass',{},now,now)
  expect(isActive(allowed,d.modes[1],'mac',date(0,21,29))).toBe(false)
  expect(isActive(allowed,d.modes[1],'mac',date(0,21,30))).toBe(true)
  expect(() => grant(d,'touch-grass',{},now,date(0,21,30))).toThrow('changed')
})
test('touch grass turns on only at evening, with heads-ups, and a daytime turn-on lasts until morning', () => {
  const d=fixture();const tg=d.modes[1]
  expect(isActive(d,tg,'mac',date(0,12))).toBe(false)
  expect(isActive(d,tg,'mac',date(0,21,30))).toBe(true)
  expect(isActive(d,tg,'mac',date(1,8))).toBe(false)
  expect(backOn(d,tg,date(0,12))).toBe(date(0,21,30))
  expect([date(0,21,14),date(0,21,15),date(0,21,25),date(0,21,30)].map(t=>headsUp(d,tg,'mac',t))).toEqual([null,15,5,null])
  const night=grant(d,'touch-grass',{peed:true,bed:true},date(0,23),date(0,23))
  expect(headsUp(night,tg,'mac',date(0,23,35))).toBe(15)
  const nightDolo=grant(d,'dolo',{thrust:true},date(0,23),date(0,23))
  expect(backOn(nightDolo,d.modes[0],date(0,23))).toBe(date(1,7))
  const manual=enableMode(d,'touch-grass',date(0,12))
  expect(isActive(manual,tg,'mac',date(0,12))).toBe(true)
  expect(isActive(manual,tg,'mac',date(1,8))).toBe(false)
  const legacy=upgradePresets({ ...d, presets:8, modes:d.modes.map(({ eveningOnly:_e, headsUp:_h, ...m })=>m) })
  expect(legacy.modes[1]).toMatchObject({ eveningOnly:true, headsUp:[15,5] })
  expect(() => validate({ ...d, modes:[{ ...tg, headsUp:[0] }] })).toThrow('Heads-ups')
})
test('next change within the hour, on or off', () => {
  const d=fixture();const [dolo,tg]=d.modes;const ap=d.modes.find(m=>m.id==='active-projects')!
  expect(nextChange(d,tg,'mac',date(0,21))).toBe(date(0,21,30))
  expect(nextChange(d,tg,'mac',date(0,20,29))).toBeNull()
  expect(nextChange(d,dolo,'mac',date(0,21))).toBeNull()
  expect(nextChange(d,ap,'mac',date(0,19))).toBe(date(0,19,30))
  expect(nextChange(d,tg,'mac',date(1,6,30))).toBe(date(1,7))
  const passed=grant(d,'dolo',{thrust:true},date(0,23),date(0,23))
  expect(nextChange(passed,dolo,'mac',date(1,6,30))).toBe(date(1,7))
  expect(nextChange(d,tg,'windows',date(0,21))).toBeNull()
})
test('night passes last 50 minutes, drop to 25 at the late boundary, and never cross wake time', () => {
  const d=fixture();const answers={peed:true,bed:true}
  // Late night starts at 2:30am.
  for(const [now,duration] of [[date(0,23),50],[date(1,2),50],[date(1,2,10),45],[date(1,2,20),35],[date(1,2,30),25],[date(1,6,50),10]]) {
    const allowed=grant(d,'touch-grass',answers,now,now)
    expect(allowed.grants[0].until-now).toBe(duration*60000)
    // Touch grass turns on only at evening, so a pass that reaches wake time leaves it off.
    expect(isActive(allowed,d.modes[1],'mac',now+duration*60000)).toBe(now+duration*60000<date(1,7))
  }
})
test('old default night passes shorten to 50 and 25 minutes, custom ones stay', () => {
  const d=fixture()
  expect(upgradePresets({ ...d, presets:11, settings:{ ...d.settings, nightMinutes:60, lateNightMinutes:30 } }).settings).toMatchObject({ nightMinutes:50, lateNightMinutes:25 })
  expect(upgradePresets({ ...d, presets:11, settings:{ ...d.settings, nightMinutes:65, lateNightMinutes:30 } }).settings).toMatchObject({ nightMinutes:65, lateNightMinutes:30 })
})
test('VLC V2.0 is blocked with entertainment, by default and after upgrading', () => {
  const d=fixture();const id='app:org.jonah.vlc-race'
  const blocking=(doc:typeof d)=>doc.modes.filter(m=>m.targets.some(t=>t.id===id)).map(m=>m.id)
  expect(blocking(d)).toEqual(['dolo','touch-grass'])
  expect(blocking(upgradePresets({ ...d, presets:13, modes:d.modes.map(m=>({ ...m, targets:m.targets.filter(t=>t.id!==id) })) }))).toEqual(['dolo','touch-grass'])
  const removed=upgradePresets({ ...d, modes:d.modes.map(m=>({ ...m, targets:m.targets.filter(t=>t.id!==id) })) })
  expect(blocking(removed)).toEqual([])
})
test('Discord reaches desktop with its Mac app after upgrading, keeping edits', () => {
  const d=fixture();const mac='app:com.hnc.Discord'
  const phoneOnly=(edit:object={})=>({ ...d, presets:16, modes:d.modes.map(m=>m.id==='discord' ? { ...m, platforms:['android' as const], description:'Discord on your phone.', targets:m.targets.filter(t=>t.id!==mac), ...edit } : m) })
  const discord=(doc:typeof d)=>doc.modes.find(m=>m.id==='discord')!
  expect(discord(upgradePresets(phoneOnly()))).toMatchObject({ platforms:['android','mac'], description:'The Discord app and website.' })
  expect(discord(upgradePresets(phoneOnly())).targets.map(t=>t.id)).toContain(mac)
  expect(discord(upgradePresets(phoneOnly({ description:'Mine' }))).description).toBe('Mine')
  const removed=upgradePresets({ ...d, modes:d.modes.map(m=>m.id==='discord' ? { ...m, platforms:['android' as const], targets:m.targets.filter(t=>t.id!==mac) } : m) })
  expect(discord(removed)).toMatchObject({ platforms:['android'] })
  expect(discord(removed).targets.map(t=>t.id)).not.toContain(mac)
})
test('entertainment branches allow work or permitted care only, scoped to one target in every mode', () => {
  const now=date(0,12);const d=enableMode(fixture(),'touch-grass',now);const target='domain:youtube.com'
  expect(quizProgress(questions(d,d.modes[0],now,target),{visual:true}).next?.id).toBe('care')
  expect(() => grant(d,'dolo',{visual:true,care:false},now,now,target)).toThrow('Complete')
  for(const answers of [{visual:false},{visual:true,care:true}]) {
    expect(() => grant(d,'dolo',answers,now,now,target)).toThrow('how long')
    const allowed=grant(d,'dolo',answers,now,now,target,15)
    expect(isActive(allowed,d.modes[0],'mac',now,target)).toBe(false)
    expect(isActive(allowed,d.modes[0],'mac',now,'domain:reddit.com')).toBe(true)
    expect(isActive(allowed,d.modes[1],'mac',now,target)).toBe(false)
    expect(isActive(allowed,d.modes[1],'mac',now,'domain:claude.ai')).toBe(true)
    expect(isActive(allowed,d.modes[0],'mac',now+15*60000,target)).toBe(true)
  }
  expect(grant(d,'dolo',{visual:false},now,now,target,60).grants[0].until-now).toBe(60*60000)
  expect(() => questions(d,d.modes[0],now,'domain:reddit.com')).toThrow('mode quiz')
  const passed=grant(d,'dolo',{visual:false},now,now,target,15)
  expect(sitePasses(passed,'mac',now).map(p=>[p.target.id,p.until])).toEqual([[target,now+15*60000]])
  expect(sitePasses(passed,'mac',now+15*60000)).toEqual([])
  expect(sitePasses(grant(d,'dolo',{visual:false},now,now,target,60),'mac',now,30*60000)).toEqual([])
  expect(sitePasses(passed,'windows',now)).toEqual([])
  const ended=endPass(passed,target)
  expect(sitePasses(ended,'mac',now)).toEqual([])
  expect(isActive(ended,d.modes[0],'mac',now,target)).toBe(true)
  expect(isActive(ended,d.modes[1],'mac',now,target)).toBe(true)
})
test('modes need a color and at least one device', () => {
  const d=fixture()
  expect(() => validate({ ...d, modes:[{ ...d.modes[0], platforms:[] }] })).toThrow('device')
  expect(() => validate({ ...d, modes:[{ ...d.modes[0], color:'red' }] })).toThrow('color')
})
test('manual reactivation invalidates a quiz in progress and old grants', () => {
  const now=date(0,12);const d=fixture();const allowed=grant(d,'dolo',{thrust:true},now,now)
  const activated=enableMode(allowed,'dolo',now+1)
  expect(isActive(activated,d.modes[0],'mac',now+1)).toBe(true)
  expect(() => grant(activated,'dolo',{thrust:true},now,now+2)).toThrow('changed')
})
test('a mode pass can last a chosen length, and only when nothing else sets it', () => {
  const now=date(0,12);const d=enableMode(fixture(),'discord',now)
  const [dolo,touchGrass,discord]=['dolo','touch-grass','discord'].map(id=>d.modes.find(m=>m.id===id)!)
  expect(choosesLength(d,dolo,{thrust:true},now)).toBe(true)
  expect(choosesLength(d,touchGrass,{},now)).toBe(true)
  expect(choosesLength(d,touchGrass,{peed:true,bed:true},date(0,23))).toBe(false)
  expect(() => grant(d,'dolo',{thrust:true},now,now,'',7)).toThrow('how long')
  const timed=grant(d,'dolo',{thrust:true},now,now,'',5)
  expect(isActive(timed,dolo,'mac',now+5*60000-1)).toBe(false)
  expect(isActive(timed,dolo,'mac',now+5*60000)).toBe(true)
  expect(backOn(timed,dolo,now)).toBe(now+5*60000)
  // A scheduled mode's pass still ends when its period does; a by-hand mode's does not.
  const late=date(0,21);const evening=date(0,21,30)
  expect(grant(d,'dolo',{thrust:true},late,late,'',60).grants.find(g=>g.mode==='dolo')!.until).toBe(evening)
  const discordPass=grant(d,'discord',{intentional:true},late,late,'',60)
  expect(isActive(discordPass,discord,'android',date(0,21,45))).toBe(false)
  expect(isActive(discordPass,discord,'android',date(0,22))).toBe(true)
})
test('manual-only mode stays off until explicitly turned on again', () => {
  const now=date(0,12);let d=enableMode(fixture(),'discord',now)
  d=grant(d,'discord',{intentional:true},now,now)
  expect(isActive(d,d.modes.find(m=>m.id==='discord')!,'android',date(1,12))).toBe(false)
  d=enableMode(d,'discord',date(1,12))
  expect(isActive(d,d.modes.find(m=>m.id==='discord')!,'android',date(1,12))).toBe(true)
})
test('conditions may refer only to earlier questions and required no is honored', () => {
  const d=fixture();d.modes[0].dayQuiz=[{id:'a',text:'Working?',required:false},{id:'b',text:'Ready?',required:true,when:{id:'a',answer:false}}]
  validate(d)
  expect(quizProgress(d.modes[0].dayQuiz,{a:true}).denied).toBe(true)
  expect(quizProgress(d.modes[0].dayQuiz,{a:false}).next?.id).toBe('b')
  d.modes[0].dayQuiz[0].when={id:'b',answer:true}
  expect(()=>validate(d)).toThrow('earlier')
})
test('domains use label boundaries, app identifiers use exact equality', () => {
  const t=fixture().modes[0].targets.find(t=>t.value==='reddit.com')!
  expect(matches(t,'domain','old.reddit.com')).toBe(true)
  expect(matches(t,'domain','NOTREDDIT.com')).toBe(false)
  expect(matches(t,'domain','reddit.com.evil.test')).toBe(false)
  expect(matches(t,'app','reddit.com')).toBe(false)
  const fb=fixture().modes[0].targets.find(t=>t.value==='facebook.com')!
  expect(matches(fb,'domain','www.facebook.com')).toBe(true)
  for (const host of ['business.facebook.com','adsmanager.facebook.com','developers.facebook.com']) expect(matches(fb,'domain',host)).toBe(false)
  const yt=fixture().modes[0].targets.find(t=>t.value==='youtube.com')!
  expect(matches(yt,'domain','www.youtube.com')).toBe(true)
  expect(matches(yt,'domain','studio.youtube.com')).toBe(false)
  expect(matches({...fb,value:'business.facebook.com'},'domain','business.facebook.com')).toBe(true)
})
test('polar sunset absence uses clock fallback', () => {
  expect(sunset(new Date(2026,5,21),89,0)).toBeNull()
  const projected=regenerate(fixture(),new Date(2026,5,21,12).getTime(),{ name:'Pole', zone:'UTC', latitude:89, longitude:0 })
  expect(new Date(epoch(projected,new Date(2026,5,21,12).getTime())!.end).getHours()).toBe(21)
})
test('sunset location is the largest Canadian city sharing the time zone', () => {
  expect(timeZoneLocation('America/Vancouver',2026)?.name).toBe('Vancouver')
  expect(timeZoneLocation('America/Los_Angeles',2026)?.name).toBe('Vancouver')
  expect(timeZoneLocation('America/New_York',2026)?.name).toBe('Toronto')
  expect(timeZoneLocation('America/Phoenix',2026)?.name).toBe('Whitehorse')
  expect(timeZoneLocation('America/Moncton',2026)?.name).toBe('Halifax')
  expect(timeZoneLocation('Europe/London',2026)).toBeNull()
  expect(timeZoneLocation('Not/AZone',2026)).toBeNull()
})
test('sunset is plausible for Vancouver and later-of rule is respected', () => {
  const day=new Date('2026-10-17T19:00:00Z')
  const actual=sunset(day,49.28,-123.12)!
  expect(new Date(actual).toISOString()).toMatch(/^2026-10-18T01:/)
  const p=regenerate(fixture(),day.getTime(),timeZoneLocation('America/Vancouver'));const e=epoch(p,day.getTime())!
  expect(Math.abs(e.end-(actual+240*60000))).toBeLessThanOrEqual(450_000)
  expect(new Date(e.end).getMinutes()%15).toBe(0)
})
test('a stale schedule fails closed and regeneration preserves unexpired grants', () => {
  const now=date(0,12);let d=grant(fixture(),'dolo',{thrust:true},now,now)
  d=regenerate(d,now+1);expect(isActive(d,d.modes[0],'mac',now+1)).toBe(false)
  d.epochs=[];d.grants=[];expect(isActive(d,d.modes[0],'mac',now)).toBe(true)
})
test('DST wake resets use local clock dates rather than fixed 24-hour intervals', () => {
  const previous=process.env.TZ
  try {
    process.env.TZ='America/New_York'
    const now=new Date(2025,10,1,22).getTime()
    const d=regenerate(defaults(now),now,null)
    const night=epoch(d,now)!
    expect(new Date(night.end).getHours()).toBe(7)
    expect(night.end-night.at).toBe(10.5*3600000)
    const spring=regenerate(defaults(new Date(2025,2,8,22).getTime()),new Date(2025,2,8,22).getTime(),null)
    const springNight=epoch(spring,new Date(2025,2,8,22).getTime())!
    expect(new Date(springNight.end).getHours()).toBe(7)
    expect(springNight.end-springNight.at).toBe(8.5*3600000)
  } finally { if(previous===undefined) delete process.env.TZ;else process.env.TZ=previous }
})
test('older rules gain messaging apps and colors once, keeping Dolo\'s entertainment quiz for every mode', () => {
  const d=fixture();const [dolo,touch]=d.modes
  const doloQuiz=[{ id:'mine', text:'Mine?', required:true }]
  const { accessQuiz:_accessQuiz, ...unshared }=d
  const legacy={ ...unshared, presets:undefined, enabled:true, settings:{ ...d.settings, accessMinutes:15, latitude:49, longitude:-123 }, grants:[{ mode:'dolo', epoch:1, until:2 }],
    modes:[{ ...dolo, color:undefined, description:undefined, accessQuiz:doloQuiz, categories:['social'], targets:dolo.targets.filter(t=>t.value!=='com.whatsapp'&&t.value!=='org.thoughtcrime.securesms') }, { ...touch, accessQuiz:[{ id:'other', text:'Other?', required:true }] }, ...d.modes.slice(2)] } as unknown as typeof d
  const upgraded=upgradePresets(legacy)
  validate(upgraded)
  expect(upgraded.modes[0].targets.filter(t=>t.value==='com.whatsapp')).toHaveLength(1)
  expect(upgraded.modes[0].targets).toHaveLength(dolo.targets.length)
  expect(upgraded.modes[1].targets.some(t=>t.value==='com.whatsapp')).toBe(false)
  expect(upgraded.modes[0].color).toBe(dolo.color)
  expect(upgraded.accessQuiz).toEqual(doloQuiz)
  expect(upgraded.modes.some(m=>'accessQuiz' in m)).toBe(false)
  expect(upgradePresets({ ...legacy, modes:legacy.modes.map(m=>({ ...m, accessQuiz:undefined })) } as typeof d).accessQuiz).toEqual(d.accessQuiz)
  expect(upgraded.modes[0]).not.toHaveProperty('categories')
  expect(upgraded).not.toHaveProperty('enabled')
  expect(upgraded.settings).not.toHaveProperty('accessMinutes')
  expect(upgraded.modes[0].description).toBe(dolo.description)
  expect(upgraded.settings).not.toHaveProperty('latitude')
  expect(upgraded.grants).toEqual([{ mode:'dolo', target:'', epoch:1, until:2 }])
  expect(upgradePresets(upgraded)).toBe(upgraded)
})
test('reminders follow their hours and Active Projects can start by hand', () => {
  const d=fixture();const active=d.modes.find(m=>m.id==='active-projects')!
  expect(isActive(d,active,'mac',date(0,12))).toBe(true)
  expect(isActive(d,active,'mac',date(0,19,29))).toBe(true)
  expect(isActive(d,active,'mac',date(0,19,30))).toBe(false)
  expect(active.targets).toEqual([])
  const enabled=enableMode(d,'active-projects',date(0,23,30))
  expect(isActive(enabled,active,'mac',date(0,23,30))).toBe(true)
  expect(nextChange(enabled,active,'mac',date(0,23,30))).toBe(date(1,0,30))
  expect(isActive(enabled,active,'android',date(1,0,29))).toBe(true)
  expect(isActive(enabled,active,'android',date(1,0,30))).toBe(false)
  const overlapping=enableMode(d,'active-projects',date(0,19,15))
  expect(nextChange(overlapping,active,'mac',date(0,19,15))).toBe(date(0,20,15))
  expect(() => enableMode({ ...d, modes:[...d.modes,{ ...active, id:'custom-reminder' }] },'custom-reminder')).toThrow('hours')
  const legacy={ ...d, presets:6, modes:d.modes.filter(m=>!m.reminder) }
  const upgraded=upgradePresets(legacy)
  expect(upgraded.modes.filter(m=>m.reminder).map(m=>m.id)).toEqual(['active-projects'])
  expect(upgradePresets({ ...upgraded, presets:6 }).modes.filter(m=>m.reminder)).toHaveLength(1)
})
test('reminder times follow sunset when it is later, across midnight', () => {
  const vancouver=timeZoneLocation('America/Vancouver')!
  const day=new Date(2026,5,21,12)
  const sun=sunset(day,vancouver.latitude,vancouver.longitude)!
  const hour=3_600_000
  const quarter=(t:number)=>{ const d=new Date(t); d.setMinutes(Math.round(d.getMinutes()/15)*15,0,0); return d.getTime() }
  expect(new Date(reminderWindow({ from:420,until:420,fromSunset:0 },day,vancouver).at).getMinutes()%15).toBe(0)
  expect(reminderWindow({ from:420,until:1170,untilSunset:120 },day,vancouver).end).toBe(Math.max(new Date(2026,5,21,19,30).getTime(),quarter(sun+2*hour)))
  const winter=new Date(2026,11,21,12)
  const winterSun=sunset(winter,vancouver.latitude,vancouver.longitude)!
  expect(reminderWindow({ from:420,until:1170,untilSunset:0 },winter,vancouver).end).toBe(Math.max(new Date(2026,11,21,19,30).getTime(),quarter(winterSun)))
  // A start past midnight stays on the same night and still ends the following morning.
  const late=reminderWindow({ from:1110,until:420,fromSunset:360 },day,vancouver)
  expect(late.at).toBe(quarter(sun+6*hour))
  expect(late.end).toBe(new Date(2026,5,22,7).getTime())
  // A clock time after midnight is measured from the previous evening's sunset.
  expect(reminderWindow({ from:1200,until:60,untilSunset:360 },day,vancouver).end).toBe(Math.max(new Date(2026,5,22,1).getTime(),quarter(sun+6*hour)))
  // A next-morning end measures from the sunset of the day it started, not the next evening.
  expect(reminderWindow({ from:1110,until:420,untilSunset:120 },day,vancouver).end).toBe(Math.max(new Date(2026,5,22,7).getTime(),quarter(sun+2*hour)))
  // Without a location the rule falls back to the clock time.
  expect(reminderWindow({ from:1110,until:420,fromSunset:180 },day,null).at).toBe(new Date(2026,5,21,18,30).getTime())
})
test('a reminder whose start passes its end has no hours that day', () => {
  const location=timeZoneLocation('America/Vancouver')!
  const now=new Date(2026,5,21,12).getTime()
  const base=defaults(now)
  const windows=(reminder:Reminder)=>regenerate({ ...base, modes:base.modes.map(m=>m.id==='active-projects' ? { ...m, reminder } : m) },now,location).windows.filter(w=>w.mode==='active-projects')
  expect(windows({ from:1200,until:1260 }).length).toBeGreaterThan(0)
  // Sunset + 24 hours is past a same-day end in any host time zone.
  expect(windows({ from:1200,until:1260,fromSunset:1440 })).toEqual([])
})
test('reminder upgrades keep edited hours and delete retired modes even when synced from an old device', () => {
  const d=fixture()
  const active=d.modes.find(m=>m.id==='active-projects')!
  const retired=['no-active-project','high-friction-project'].map(id=>({ ...active, id }))
  const old=(until:number,presets=12)=>({
    ...d,
    presets,
    modes:[...d.modes.map(m=>m.id==='active-projects' ? { ...m, reminder:{from:420,until} } : m),...retired],
    manual:Object.fromEntries(retired.map(m=>[m.id,date(0,12)])),
    windows:[...d.windows,...retired.map(m=>({mode:m.id,at:date(0,12),end:date(0,13)}))],
    grants:retired.map(m=>({mode:m.id,target:'',epoch:date(0,12),until:date(0,13)})),
  })
  const upgraded=upgradePresets(old(1200))
  expect(upgraded.modes.find(m=>m.id==='active-projects')!.reminder).toEqual({ from:420,until:1170,untilSunset:120 })
  expect(upgradePresets(old(1080)).modes.find(m=>m.id==='active-projects')!.reminder).toEqual({ from:420,until:1080 })
  for(const saved of [old(1200),old(1170,17),old(1170,18)]) {
    const next=upgradePresets(saved)
    validate(next)
    for(const {id} of retired) expect(JSON.stringify(next)).not.toContain(id)
    expect(next.modes.filter(m=>m.reminder).map(m=>m.id)).toEqual(['active-projects'])
  }
  // A synced device still on the old presets re-adding the mode loses it again.
  const reconciled=reconcileRules(d,sharedRules(old(1200,17)),'android',date(0,12))!
  for(const {id} of retired) expect(JSON.stringify(reconciled)).not.toContain(id)
  expect(reconciled.document.modes.map(m=>m.id)).toEqual(d.modes.map(m=>m.id))
  expect(() => validate({ ...d, modes:d.modes.map(m=>({ ...m, description:'x'.repeat(450) })) })).not.toThrow()
  expect(() => validate({ ...d, modes:d.modes.map(m=>({ ...m, description:'x'.repeat(451) })) })).toThrow('450')
  expect(() => validate({ ...d, modes:d.modes.map(m=>m.reminder ? { ...m, reminder:{ ...m.reminder, fromSunset:-1445 } } : m) })).toThrow('Sunset offsets')
})
const sharedFixture = () => { const d=fixture(); return {...d, syncBase: sharedRules(d)} }
test('a Mac starts the shared rules from customized rules, but untouched defaults and phones do not', () => {
  const d=fixture(), edited={...d,modes:d.modes.map(m=>m.id==='dolo'?{...m,description:'Mine'}:m)}
  expect(reconcileRules(d,null,'mac',date(0,12))).toBeNull()
  expect(reconcileRules(edited,null,'android',date(0,12))).toBeNull()
  const seeded=reconcileRules(edited,null,'mac',date(0,12))!
  expect((seeded.publish!.modes.find(m=>m.id==='dolo'))!.description).toBe('Mine')
  expect(reconcileRules(seeded.document,seeded.publish,'mac',date(0,12))).toBeNull()
})
test('a phone without shared history adopts the Mac rules, on/off state and passes', () => {
  const mac=fixture(), rules=sharedRules(grant(enableMode({...mac,modes:mac.modes.map(m=>m.id==='dolo'?{...m,description:'Mine'}:m)},'discord',date(0,12)),'dolo',{thrust:true},date(0,12),date(0,12)))
  const phone={...fixture(),modes:fixture().modes.map(m=>m.id==='dolo'?{...m,description:'Old phone text'}:m)}
  const result=reconcileRules(phone,rules,'android',date(0,12))!
  expect(result.publish).toBeNull()
  expect(result.document.modes.find(m=>m.id==='dolo')!.description).toBe('Mine')
  expect(result.document.manual.discord).toBe(date(0,12))
  expect(isActive(result.document,result.document.modes[0],'android',date(0,12))).toBe(false)
  expect(result.document.grants[0]).not.toHaveProperty('id')
  expect(result.document.epochs.length).toBeGreaterThan(0)
  expect(reconcileRules(result.document,rules,'android',date(0,12))).toBeNull()
})
test('concurrent device edits merge by field and record', () => {
  const start=sharedFixture(), remote=structuredClone(start.syncBase)
  remote.modes.find(m=>m.id==='dolo')!.description='From phone'
  remote.modes.find(m=>m.id==='discord')!.color='#000000'
  const local={...start,settings:{...start.settings,nightMinutes:40},modes:start.modes.filter(m=>m.id!=='discord').map(m=>m.id==='dolo'?{...m,name:'From Mac'}:m)}
  const {document:merged,publish}=reconcileRules(local,remote,'mac',date(0,12))!
  const dolo=merged.modes.find(m=>m.id==='dolo')!
  expect([dolo.name,dolo.description]).toEqual(['From Mac','From phone'])
  expect(merged.settings.nightMinutes).toBe(40)
  // Both sides changed Discord, so this device's removal wins.
  expect(merged.modes.some(m=>m.id==='discord')).toBe(false)
  expect(publish!.settings.nightMinutes).toBe(40)
  expect(reconcileRules(merged,publish,'mac',date(0,12))).toBeNull()
})
test('two devices passes merge, and a pass that expires is removed for everyone', () => {
  const start=sharedFixture(), now=date(0,12)
  const local=grant(start,'dolo',{thrust:true},now,now)
  const remote=sharedRules(enableMode(start,'discord',now))
  remote.grants=[{mode:'touch-grass',target:'',epoch:now,until:now+60_000,id:'touch-grass|'}]
  const {document:merged,publish}=reconcileRules(local,remote,'mac',now)!
  expect(merged.grants.map(g=>g.mode).sort()).toEqual(['dolo','touch-grass'])
  expect(merged.manual.discord).toBe(now)
  const later=now+120_000
  const expired=regenerate(merged,later,null)
  expect(expired.grants.map(g=>g.mode)).toEqual(['dolo'])
  const pruned=reconcileRules(expired,publish,'mac',later)!
  expect(pruned.publish!.grants.map(g=>g.mode)).toEqual(['dolo'])
})
test('fields from a newer client survive an older client editing the rules', () => {
  const start=sharedFixture()
  const remote={...structuredClone(start.syncBase),future:{kept:true},modes:start.syncBase.modes.map(m=>m.id==='dolo'?{...m,futureField:1}:m)}
  const adopted=reconcileRules(start,remote,'mac',date(0,12))!.document
  const edited={...adopted,modes:adopted.modes.map(m=>m.id==='dolo'?{...m,description:'Edit'}:m)}
  const {publish}=reconcileRules(edited,remote,'mac',date(0,12))!
  expect(publish!.future).toEqual({kept:true})
  expect(publish!.modes.find(m=>m.id==='dolo')).toMatchObject({description:'Edit',futureField:1})
})
test('devices reporting different time zones share one sunset, so a pass counts on both', () => {
  const now=date(0,12), untouched=defaults(now)
  // 5 hours after sunset is past the 9:30 p.m. minimum, so the evening follows the city.
  const local={...untouched,settings:{...untouched.settings,sunsetOffset:300}}
  const open=(doc:typeof local,platform:'mac'|'android',zone:string)=>regenerate(followTimeZone(doc,platform,zone),now)
  const mac=open(local,'mac','America/Vancouver'), alone=open(local,'android','America/Whitehorse')
  expect(sunsetLocation(mac)?.name).toBe('Vancouver')
  expect(alone.sunsetZone).toBeUndefined()
  const seeded=reconcileRules(mac,null,'mac',now)!
  const phone=reconcileRules(alone,seeded.publish,'android',now)!
  expect(phone.publish).toBeNull()
  expect(phone.document.epochs).toEqual(seeded.document.epochs)
  // Reopening in the same zone keeps the shared city.
  expect(sunsetLocation(open(phone.document,'android','America/Whitehorse'))?.name).toBe('Vancouver')
  const evening=epoch(seeded.document,date(0,23,30))!
  const passed=reconcileRules(grant(seeded.document,'touch-grass',{peed:true,bed:true},evening.at,evening.at),seeded.publish,'mac',evening.at)!
  const received=reconcileRules(phone.document,passed.publish,'android',evening.at)!.document
  expect(isActive(received,received.modes.find(m=>m.id==='touch-grass')!,'android',evening.at)).toBe(false)
})
test('the device that moves to another time zone sets the shared sunset', () => {
  const now=date(0,12)
  const mac=reconcileRules({...followTimeZone(fixture(),'mac','America/Vancouver'),accessQuiz:[]},null,'mac',now)!
  const phone=reconcileRules(followTimeZone(fixture(),'android','America/Vancouver'),mac.publish,'android',now)!.document
  const toronto=reconcileRules(followTimeZone(phone,'android','America/Toronto'),mac.publish,'android',now)!
  expect(toronto.publish!.sunsetZone).toBe('America/Toronto')
  // The computer left at home takes it instead of switching it back.
  const home=reconcileRules(followTimeZone(mac.document,'mac','America/Vancouver'),toronto.publish,'mac',now)!
  expect(home.publish).toBeNull()
  expect(sunsetLocation(followTimeZone(home.document,'mac','America/Vancouver'))?.name).toBe('Toronto')
  expect(sunsetLocation(followTimeZone(phone,'android','Europe/London'))).toBeNull()
})
test('a city that arrived before this version takes effect after updating', () => {
  const start=sharedFixture()
  const old={...start,syncBase:{...start.syncBase,sunsetZone:'America/Toronto'}}
  expect(sunsetLocation(followTimeZone(old,'mac','America/Vancouver'))?.name).toBe('Toronto')
})
test('discord and signal forward no sign-in codes unless turned on', () => {
  const app=(value:string,codes?:boolean)=>({ id:`app:${value}`, category:'social' as const, kind:'app' as const, value, codes })
  for (const value of ['com.discord','org.thoughtcrime.securesms']) {
    expect(forwardsCodes(app(value))).toBe(false)
    expect(forwardsCodes(app(value,true))).toBe(true)
  }
  expect(forwardsCodes(app('com.whatsapp'))).toBe(true)
  expect(forwardsCodes(app('com.whatsapp',false))).toBe(false)
})
