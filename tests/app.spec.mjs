import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
const report=JSON.parse(fs.readFileSync('tests/report.json'));
async function start(page,route,tasks=[]){
 await page.addInitScript(({report,route,tasks})=>{
 const widget=route==='widget'||route==='mini'||route==='cat-mini'||route==='jarvis-mini';
 const settings={theme:'light',widget:{jarvis:route==='jarvis-mini',voice:true,inactivity:true,cat:route==='cat-mini',mini:route.endsWith("mini"),visible:true,transparent:true,pinned:true},toastSeconds:20,streakThreshold:100,freezeDaysPerMonth:0,window:{}};
 const state={status:['setup','missing','corrupt'].includes(route)?route:'ready',backups:[],configuredRoot:'D:/Missing',dataRoot:'D:/Tracker',defaultRoot:'D:/Default',reason:'Folder missing',detail:'Integrity check failed'};
 window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
 window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:widget?'widget':'main'}},transformCallback:()=>1,invoke:async (cmd,args)=>{
   if(cmd==='jarvis_listen') {window.usedMic=true;return window.command??0}
   if(cmd==='jarvis_status') window.statusRequested=true;
   if(cmd==='update_settings'){
     for(const key of ['Cat','Jarvis','Voice','Inactivity']){
       const value=args.patch['widget'+key];
       if(value!==undefined)settings.widget[key.toLowerCase()]=value;
     }
     if(args.patch.widgetCat)settings.widget.jarvis=false;
     if(args.patch.widgetJarvis)settings.widget.cat=false;
     return structuredClone(settings);
   }
   if(cmd==='toggle_task_completion'){
     if(window.failSave) throw new Error('Cannot save task');
     return tasks.find(t=>t.id===args.taskId);
   }
   return ({get_bootstrap_state:state,list_tasks:tasks,get_settings:structuredClone(settings),get_analytics:report,sample_status:0,list_backups:[],legacy:null}[cmd]??null);
 }}
 },{report,route,tasks});
 await page.goto('/#/'+route);
 await page.waitForTimeout(450);
 await expect(page.locator('body')).not.toContainText("could not load");
}
for(const route of ['today','upcoming','overdue','all','completed','category/Work','analytics','settings','help','setup','missing','corrupt','widget','editor']){
 test(route,async({page})=>{
 await start(page,route==='editor'?'today':route);
 if(route==='editor')await page.getByTitle('New task (N)').click();
 expect((await page.locator('body').innerText()).length).toBeGreaterThan(20);
 const {violations}=await new AxeBuilder({page}).analyze();
 expect(violations.filter(v=>['critical','serious'].includes(v.impact)).map(v=>[v.id,v.nodes.slice(0,4).map(n=>n.target)])).toEqual([])
 })
}
for(const scale of [1,1.25,1.5,2]){
 test('layout '+scale,async({browser})=>{
 const page=await browser.newPage({viewport:{width:900,height:720},deviceScaleFactor:scale});
 await start(page,'today');
 await page.keyboard.press('Tab');
 await expect(page.locator(':focus-visible')).toHaveCount(1);
 await page.getByTitle('New task (N)').click();
 await expect(page.locator('#editor-time')).toBeEnabled();
 await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'Settings',exact:true}).click();
 await expect(page.locator('h1')).toHaveText('Settings');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(900);
 await page.close()
 })
}

for(const scale of [1,1.25,1.5,2]){
 test('completed widget ring '+scale,async({browser})=>{
  const page=await browser.newPage({viewport:{width:320,height:420},deviceScaleFactor:scale,timezoneId:'UTC'});
  await page.clock.setFixedTime(new Date('2026-03-10T12:00:00Z'));
  await start(page,'widget',[{
   id:'walk',title:'Evening walk',dueDate:'2026-03-10',priority:'medium',
   recurrence:{kind:'none'},completedAt:'2026-03-10T11:00:00Z',subtasks:[]
  }]);
  const ring=page.getByRole('img',{name:'Progress: 100%'});
  await expect(ring.locator('.ring-value')).toHaveText('100%');
  const margin=await ring.evaluate(root=>{
   const label=root.querySelector('.ring-value').getBoundingClientRect();
   const circle=root.querySelector('.ring-fill.complete');
   const rect=circle.getBoundingClientRect();
   const innerRadius=rect.width/2-Number(circle.getAttribute('stroke-width'))/2;
   const dx=Math.max(Math.abs(label.left-rect.x-rect.width/2),Math.abs(label.right-rect.x-rect.width/2));
   const dy=Math.max(Math.abs(label.top-rect.y-rect.height/2),Math.abs(label.bottom-rect.y-rect.height/2));
   return innerRadius-Math.hypot(dx,dy);
  });
  expect(margin).toBeGreaterThan(1);
  await page.close();
 });

 test('mini widget '+scale,async({browser})=>{
  const page=await browser.newPage({viewport:{width:160,height:80},deviceScaleFactor:scale});
  await start(page,'mini');
  await expect(page.locator('.widget-mini-sub')).toHaveText('None due');
  for(const [streak,subtitle] of [['0 days','None due'],['999 days','99/99 done'],['20000 d','100% done']]){
    const fits=await page.evaluate(([a,b])=>{
      const rows=[...document.querySelectorAll('.widget-mini-info > div')];
      rows[0].textContent=a;rows[1].textContent=b;
      return rows.every(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<document.querySelector('.widget-mini-expand').getBoundingClientRect().left)
    },[streak,subtitle]);
    expect(fits).toBe(true)
  }
  await page.close()
 })
}

test('Settings switch enables and disables the black cat with a pointer',async({page})=>{
 await start(page,'settings');
 const toggle=page.getByRole('checkbox',{name:'Black cat companion'});
 await toggle.click();
 await expect(toggle).toBeChecked();
 await toggle.click();
 await expect(toggle).not.toBeChecked();
});

test('black cat reacts to pets and successful completions only',async({page})=>{
 await page.setViewportSize({width:320,height:420});
 await page.clock.setFixedTime(new Date(2026,2,10,12));
 const task={title:'Walk',id:'one',createdAt:'2026-03-10T08:00:00Z',priority:'medium',recurrence:{kind:'none'},dueDate:'2026-03-10',completedAt:null};
 await start(page,'widget',[task,{...task,id:'two',title:'Study',completedAt:'2026-03-10T09:00:00Z'}]);
 const toggle=page.getByRole('button',{name:'Black cat companion'});
 const cat=page.getByRole('button',{name:'Pet the black cat'});
 await expect(cat).toHaveCount(0);
 await toggle.click();
 await expect(cat.locator('canvas')).toHaveAttribute('data-mood','idle');
 const frame=()=>cat.locator('canvas').evaluate(canvas=>canvas.toDataURL());
 const idle=await frame();
 await expect.poll(frame).not.toBe(idle);
 await cat.press('Enter');
 await expect(cat.locator('canvas')).toHaveAttribute('data-mood','pet');
 await expect(cat.locator('svg')).toHaveCount(0);
 await expect(cat.locator('canvas')).toHaveAttribute('data-mood','idle');
 await page.getByText('Study',{exact:true}).click();
 await expect(cat.locator('canvas')).toHaveAttribute('data-mood','idle');
 await page.evaluate(()=>window.failSave=true);
 await page.getByText('Walk',{exact:true}).click();
 await expect(page.getByText(/Cannot save task/)).toBeVisible();
 await expect(cat.locator('canvas')).toHaveAttribute('data-mood','idle');
 await page.evaluate(()=>window.failSave=false);
 await page.getByRole('checkbox',{name:'Mark Walk as done'}).click();
 await expect(cat.locator('canvas')).toHaveAttribute('data-mood','celebrate');
 const paw=await frame();
 await expect.poll(frame).not.toBe(paw);
 await expect(cat.locator('canvas')).toHaveAttribute('data-mood','idle');
 await toggle.click();
 await expect(cat).toHaveCount(0);
 await expect(page.locator('.widget-ring')).toBeVisible();
});

test('cat mini respects reduced motion and keeps the expand button accessible',async({page})=>{
 await page.setViewportSize({width:160,height:80});
 await page.emulateMedia({reducedMotion:'reduce'});
 await start(page,'cat-mini');
 const cat=page.getByRole('button',{name:'Pet the black cat'});
 await cat.click();
 const canvas=cat.locator('canvas');
 await expect(canvas).toHaveAttribute('data-mood','pet');
 const still=await canvas.evaluate(el=>el.toDataURL());
 await page.waitForTimeout(350);
 expect(await canvas.evaluate(el=>el.toDataURL())).toBe(still);
 await page.getByRole('button',{name:'Expand widget'}).click({trial:true});
});

test('cat layout stays usable in short windows and at high DPI',async({browser})=>{
 const context=await browser.newContext({viewport:{width:320,height:420},deviceScaleFactor:2});
 const page=await context.newPage();
 await start(page,'widget');
 await page.getByRole('button',{name:'Black cat companion'}).click();
 const {violations}=await new AxeBuilder({page}).analyze();
 expect(violations.filter(v=>['critical','serious'].includes(v.impact)).map(v=>v.id)).toEqual([]);
 for(const [width,height] of [[220,120],[220,271],[320,420],[480,700]]){
  await page.setViewportSize({width,height});
  await page.getByRole('button',{name:'Pet the black cat'}).click({trial:true});
  await page.getByRole('button',{name:'Black cat companion'}).click({trial:true});
  expect(await page.locator('.widget-card').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 }
 await context.close();
});

test('midnight and missed timer after resume',async({browser})=>{
 const page=await browser.newPage({timezoneId:'America/New_York',viewport:{width:1200,height:740}});
 await page.clock.install({time:new Date('2026-03-08T04:59:55Z')});
 await start(page,'today');
 await expect(page.locator('body')).toContainText('March 7, 2026');
 await page.clock.fastForward(9000);
 await expect(page.locator('body')).toContainText('March 8, 2026');
 await page.clock.setSystemTime(new Date('2026-03-10T14:30:00Z'));
 await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
 await expect(page.locator('body')).toContainText('March 10, 2026');
 await page.clock.setSystemTime(new Date('2026-03-09T14:30:00Z'));
 await page.clock.fastForward(31000);
 await expect(page.locator('body')).toContainText('March 9, 2026');
 await page.close()
})


test('JARVIS settings preserve voice choices across companion switches',async({page})=>{
 await start(page,'settings');
 const jarvis=page.getByRole('checkbox',{name:'JARVIS companion'});
 const cat=page.getByRole('checkbox',{name:'Black cat companion'});
 const spoken=page.getByRole('checkbox',{name:'Spoken updates'});
 const reminder=page.getByRole('checkbox',{name:'Four-hour reminder'});
 await expect(spoken).toHaveCount(0);
 await cat.click();
 await jarvis.click();
 await expect(cat).not.toBeChecked();
 await expect(spoken).toBeChecked();
 await reminder.click();
 await spoken.click();
 await cat.click();
 await expect(jarvis).not.toBeChecked();
 await jarvis.click();
 await expect(spoken).not.toBeChecked();
 await expect(reminder).not.toBeChecked();
});

test('JARVIS draws new frames, reports on demand and only listens when clicked',async({page})=>{
 await page.setViewportSize({width:320,height:420});
 await page.clock.setFixedTime(new Date(2026,2,10,12));
 const task={title:'Walk',id:'one',createdAt:'2026-03-10T08:00:00Z',priority:'medium',recurrence:{kind:'none'},dueDate:'2026-03-10',completedAt:null};
 await start(page,'widget',[task,{...task,id:'two',title:'Study',completedAt:'2026-03-10T09:00:00Z'}]);
 const toggle=page.getByRole('button',{name:'JARVIS companion'});
 await toggle.click();
 const sphere=page.getByRole('button',{name:'Speak today’s status'});
 await expect(page.locator('.jarvis-caption')).toHaveText("1 of 2 complete");
 const frame=()=>sphere.locator('canvas').evaluate(canvas=>canvas.toDataURL());
 const a=await frame();
 await expect.poll(frame,{timeout:2000}).not.toBe(a);
 await page.screenshot({path:'.verify/jarvis-test.png'});
 await sphere.click();
 expect(await page.evaluate(()=>window.statusRequested && !window.usedMic)).toBe(true);
 const mic=page.getByRole('button',{name:'Listen for a command'});
 await page.evaluate(()=>window.command=7);
 await mic.click();
 await expect(page.getByRole('button',{name:'Unmute voice'})).toBeVisible();
 await page.evaluate(()=>window.command=-2);
 await mic.click();
 await expect(page.locator('.jarvis-caption')).toHaveText("Check microphone access");
 await page.getByRole('button',{name:'Unmute voice'}).click();
 const {violations}=await new AxeBuilder({page}).analyze();
 expect(violations.filter(v=>['critical','serious'].includes(v.impact)).map(v=>[v.id,v.nodes.map(n=>n.target)])).toEqual([]);
 for(const [width,height] of [[220,120],[220,271],[320,420],[480,700]]){
   await page.setViewportSize({width,height});
   await sphere.click({trial:true});
   await mic.click({trial:true});
   await page.getByRole('checkbox',{name:'Mark Walk as done'}).click({trial:true});
   expect(await page.locator('.widget-card').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 }
 await toggle.click();
 await expect(page.locator('.widget-ring')).toBeVisible();
});

test('JARVIS mini respects reduced motion and leaves room to expand',async({page})=>{
 await page.setViewportSize({width:160,height:80});
 await page.emulateMedia({reducedMotion:'reduce'});
 await start(page,'jarvis-mini');
 const canvas=page.locator('.orb canvas');
 const still=await canvas.evaluate(el=>el.toDataURL());
 await page.waitForTimeout(350);
 expect(await canvas.evaluate(el=>el.toDataURL())).toBe(still);
 await page.getByRole('button',{name:'Expand widget'}).click({trial:true});
 await page.screenshot({path:'.verify/jarvis-mini-test.png'});
});

test('JARVIS fits four rows at 125% display scaling',async({browser})=>{
 const page=await browser.newPage({viewport:{width:320,height:420},deviceScaleFactor:1.25});
 await page.clock.setFixedTime(new Date(2026,2,10,12));
 const tasks=['Finish the prototype','Review project notes','Take a walk','Read a chapter'].map((title,i)=>({
   title,id:String(i),createdAt:'2026-03-10T08:00:00Z',priority:'medium',
   recurrence:{kind:'none'},dueDate:'2026-03-10',completedAt:null,
 }));
 await start(page,'widget',tasks);
 await page.getByRole('button',{name:'JARVIS companion'}).click();
 await expect(page.locator('.jarvis-caption')).toHaveText('0 of 4 complete');
 await expect(page.getByRole('checkbox')).toHaveCount(4);
 expect(await page.locator('.widget-body').evaluate(el=>el.scrollHeight<=el.clientHeight)).toBe(true);
 await page.close();
});
