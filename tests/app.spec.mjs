import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
const report=JSON.parse(fs.readFileSync('tests/report.json'));
async function start(page,route,tasks=[]){
 await page.addInitScript(({report,route,tasks})=>{
 const widget=route==='widget'||route==='mini';
 const settings={theme:'light',widget:{mini:route==="mini",visible:true,transparent:true,pinned:true},toastSeconds:20,streakThreshold:100,freezeDaysPerMonth:0,window:{}};
 const state={status:['setup','missing','corrupt'].includes(route)?route:'ready',backups:[],configuredRoot:'D:/Missing',dataRoot:'D:/Tracker',defaultRoot:'D:/Default',reason:'Folder missing',detail:'Integrity check failed'};
 window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:widget?'widget':'main'}},transformCallback:()=>1,invoke:async cmd=>({get_bootstrap_state:state,list_tasks:tasks,get_settings:settings,get_analytics:report,sample_status:0,list_backups:[],legacy:null}[cmd]??null)}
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
