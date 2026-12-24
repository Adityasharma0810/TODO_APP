import {chromium} from "playwright";
import {spawn,execFileSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
const mode=process.argv[2]||'after';
fs.mkdirSync(".verify",{recursive:true});
const dir=fs.mkdtempSync(path.resolve('.verify/ui-'));
const exe=path.join(dir,"tracker.exe");
fs.copyFileSync(mode==="before"?".verify/before.exe":"src-tauri/target/release/daily-consistency-tracker.exe",exe);
if(mode==="fixed"){
 const runtime=path.resolve(".verify/fixed-159.0.4402.55/package/WebView2Runtime");
 fs.symlinkSync(runtime,path.join(dir,"WebView2Runtime"),"junction");
}
const port=10000+Math.floor(Math.random()*30000);
const data=path.resolve(dir,"..",path.basename(dir)+" मेरा डेटा ñ"+(mode==="long"?"x".repeat(172):""));
const env={ ...process.env,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port};
delete env.DCT_DATA_DIR;
const pointer=path.join(dir,"data_location.json");
if(mode==="missing"||mode==="corrupt"){
 fs.writeFileSync(pointer,JSON.stringify({data_root:data}));
 if(mode==="corrupt"){fs.mkdirSync(data);fs.writeFileSync(path.join(data,"app.db"),"broken".repeat(500))}
}
const faults=["write","backup","restore","move"];
if(faults.includes(mode)){
 fs.mkdirSync(data);
 const {DatabaseSync}=await import("node:sqlite");
 const db=new DatabaseSync(path.join(data,"app.db"));
 db.exec(fs.readFileSync("src-tauri/src/migrations/mod.rs","utf8").split('r#"')[1].split('"#')[0]);
 db.exec("INSERT INTO tasks(id,title,created_at) VALUES('sentinel','Committed task','2026-01-01T00:00:00Z'); CREATE TABLE ballast(data BLOB);INSERT INTO ballast VALUES(zeroblob(67108864))");
 db.close();
}
if(mode==='stress'){
 fs.mkdirSync(data);
 const {DatabaseSync}=await import("node:sqlite");
 const db=new DatabaseSync(path.join(data,'app.db'));
 db.exec(fs.readFileSync("src-tauri/src/migrations/mod.rs","utf8").split('r#"')[1].split('"#')[0]);
 db.exec(`
 BEGIN;
 WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<20000)
 INSERT INTO tasks(id,title,created_at,due_date,recurrence_type,recurrence_start,sort_order)
 SELECT printf('t%d',i),printf('Task %05d',i),strftime('%Y-%m-%dT00:00:00Z','now','-1095 days'),
 CASE WHEN i>50 THEN date('now','localtime',printf('-%d days',i%1095)) END,
 CASE WHEN i<=50 THEN 'daily' ELSE 'none' END,
 CASE WHEN i<=50 THEN date('now','localtime','-1095 days') END,i FROM seq;
 WITH RECURSIVE days(d) AS (VALUES(1) UNION ALL SELECT d+1 FROM days WHERE d<1095)
 INSERT INTO task_completions SELECT id,date('now','localtime',printf('-%d days',d)),strftime('%Y-%m-%dT08:00:00Z','now',printf('-%d days',d))
 FROM tasks CROSS JOIN days WHERE recurrence_type='daily';COMMIT;`);
 db.close();
 console.log('database bytes',fs.statSync(path.join(data,'app.db')).size);
}
const start=Date.now();
const child=spawn(exe,["jarvis","cat","ring-before","ring-after","before","after","reminder","stress","long","fixed","polish",...faults].includes(mode)?["--data-dir",data]:[],{env,stdio:"ignore"});
function kill(){if(child.exitCode===null)execFileSync("taskkill",["/F","/T","/PID",String(child.pid)],{windowsHide:true})}
async function connect(){
 for(let i=0;i<100;i++){
  try{const res=await fetch("http://127.0.0.1:"+port+"/json/version");if(res.ok)return await chromium.connectOverCDP("http://127.0.0.1:"+port,{timeout:3000})}catch{}
  await sleep(150)
 }
 throw Error("WebView2 did not start")
}
async function windowFor(browser,label){
 for(let i=0;i<100;i++){
 for(const page of browser.contexts().flatMap(c=>c.pages())){
 if(await page.evaluate(()=>window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label).catch(()=>null)===label){page.setDefaultTimeout(6000);return page}
 }
 await sleep(100)
 }
 throw Error("Missing "+label)
}
async function shot(p,name){
 await sleep(380);
 await p.screenshot({path:"docs/screenshots/"+mode+"-"+name+".png"});
 console.log(name)
}
try{
 const browser=await connect();
 const p=await windowFor(browser,"main");
 p.on("pageerror",e=>console.error(e.message));
 const ipc=(cmd,args={})=>p.evaluate(([c,a])=>window.__TAURI_INTERNALS__.invoke(c,a),[cmd,args]);
 await p.waitForFunction(()=>document.body.innerText.length>100);
 console.log(mode,Date.now()-start,await ipc("get_bootstrap_state"));
 if(mode==="jarvis"){
  const w=await windowFor(browser,"widget");
  const problems=[];
  w.on("pageerror",e=>problems.push(e.message));
  const prefs=patch=>ipc("update_settings",{patch});
  await prefs({widgetPinned:false,widgetSnapCorner:"tl"});
  const orb=w.getByRole("button",{name:"JARVIS companion"});
  await orb.click();
  const saved=()=>JSON.parse(fs.readFileSync(path.join(data,"settings.json"),"utf8")).widget;
  await w.getByLabel("Speak today’s status").waitFor();
  if(!saved().jarvis||saved().cat||!saved().voice)throw Error("Wrong companion settings");
  for(const title of ["Finish the prototype","Review project notes","Take a walk","Read a chapter"]){
   await w.getByLabel("Quick add a task for today").fill(title);
   await w.getByRole("button",{name:"Add task",exact:true}).click();
   await w.getByText(title,{exact:true}).waitFor();
  }
  await w.getByText("0 of 4 complete").waitFor();
  await shot(w,"widget");
  const count=await w.locator(".orb canvas").evaluate(canvas=>new Promise(resolve=>{
    const context=canvas.getContext("2d"), seen=new Set(), start=performance.now();
    function sample(){
      const pixels=new Uint32Array(context.getImageData(0,0,canvas.width,canvas.height).data.buffer);
      let hash=1;
      for(let i=0;i<pixels.length;i+=23)hash=Math.imul(hash,31)^pixels[i];
      seen.add(hash);
      if(performance.now()-start>2000)resolve(seen.size);
      else requestAnimationFrame(sample);
    }
    sample();
  }));
  console.log("Distinct frames in two seconds",count);
  if(count<20)throw Error("Slow animation");
  const caption=t=>w.locator(".jarvis-caption").filter({hasText:t}).waitFor({timeout:7500});
  const wave=w.locator(".jarvis-wave");
  await w.getByRole("checkbox",{name:"Mark Finish the prototype as done"}).click();
  await caption("Task complete · 3 left");
  await wave.waitFor();
  await shot(w,"speaking");
  await sleep(4100);
  if(await w.getByText("Audio output unavailable").count())throw Error("Audio device failed");
  await caption("1 of 4 complete");
  console.log("Completion caption and playback passed");
  const {DatabaseSync}=await import("node:sqlite");
  const db=new DatabaseSync(path.join(data,"app.db"));
  const timer=()=>db.prepare("SELECT * FROM jarvis_idle WHERE id=1").get();
  try{
   if(!timer()?.completed)throw Error("No inactivity timer");
   db.exec("UPDATE jarvis_idle SET since=since-14400 WHERE id=1");
   await prefs({widgetInactivity:true});
   await caption("4 hours since progress · 3 left");
   await wave.waitFor();
   if(timer().fired!==1)throw Error("Reminder not saved");
   console.log("Four-hour reminder fired and persisted");
   await w.getByLabel("Mute voice",{exact:true}).click();
   await caption("Voice muted");
   if(saved().voice)throw Error("Mute did not persist");
   await w.getByLabel("Show today’s status").click();
   await caption("3 tasks left today, sir.");
   if(await wave.count())throw Error("Spoke while muted");
   const task=(await ipc("list_tasks")).find(t=>t.title==="Take a walk");
   await ipc("toggle_task_completion",{taskId:task.id,occurrenceDate:null,completed:true});
   await caption("Task complete · 2 left");
   if(await wave.count())throw Error("Spoke while muted");
   await w.getByLabel("Switch to mini widget").click();
   await w.locator(".jarvis-mini").waitFor();
   await shot(w,"mini");
   await w.getByLabel("Expand widget").click();
   await w.locator(".jarvis-controls").waitFor();
   await w.getByLabel("Black cat companion").click();
   await w.getByLabel("Pet the black cat").waitFor();
   if(saved().jarvis||!saved().cat)throw Error("Cannot switch to cat");
   await orb.click();
   await w.getByLabel("Unmute voice").waitFor();
   await orb.click();
   await w.locator(".widget-ring").waitFor();
   if(problems.length)throw Error(problems.join(", "));
   console.log("PASS JARVIS, mini, main-window completion, mute, status, idle, cat and classic");
  } finally { db.close(); }
 }else if(mode==="cat"){
  const w=await windowFor(browser,"widget");
  const cat=w.getByRole("button",{name:"Pet the black cat"});
  const switcher=w.getByRole("button",{name:"Black cat companion"});
  // Keep the disposable test widget off the user's usual pinned corner.
  await ipc("update_settings",{patch:{widgetPinned:false,widgetSnapCorner:"tl"}});
  await switcher.click();
  await cat.waitFor();
  const saved=()=>JSON.parse(fs.readFileSync(path.join(data,"settings.json"),"utf8")).widget.cat;
  if(!saved())throw Error("Pet preference was not saved");
  for(const title of ["Water the plants","Read a chapter","Take a walk"]){
   await w.getByLabel("Quick add a task for today").fill(title);
   await w.getByRole("button",{name:"Add task",exact:true}).click();
   await w.getByText(title,{exact:true}).waitFor();
  }
  const mood=kind=>w.locator('.cat-pet canvas[data-mood="'+kind+'"]').waitFor({timeout:12000});
  await mood("idle");
  await shot(w,"widget");
  await cat.click();
  await mood("pet");
  await sleep(430);await shot(w,"nuzzle");
  await mood("idle");
  await w.getByRole("checkbox",{name:"Mark Water the plants as done"}).click();
  await mood("celebrate");
  await w.getByText("1/3 done").waitFor();
  const distinct=w.locator(".cat-pet canvas").evaluate(canvas=>new Promise(resolve=>{
    const context=canvas.getContext("2d");
    const seen=new Set();
    const start=performance.now();
    function sample(){
      const pixels=new Uint32Array(context.getImageData(0,0,canvas.width,canvas.height).data.buffer);
      let hash=1;
      for(let i=0;i<pixels.length;i+=13)hash=Math.imul(hash,31)^pixels[i];
      seen.add(hash);
      if(performance.now()-start>2400 || canvas.dataset.mood!=="celebrate")resolve(seen.size);
      else requestAnimationFrame(sample);
    }
    sample();
  }));
  await sleep(345);await shot(w,"paw");
  const count=await distinct;
  console.log("Distinct sampled frames during one paw reach:",count);
  if(count<25)throw Error("Paw animation skipped too many frames");
  await mood("idle");
  await w.getByText("Water the plants",{exact:true}).click();
  await w.getByText("0/3 done").waitFor();
  if(await cat.locator("canvas").getAttribute("data-mood")!=="idle")throw Error("Celebrated undo");
  await w.getByText("Water the plants",{exact:true}).click();
  await mood("celebrate");
  await mood("idle");
  await w.getByLabel("Switch to mini widget").click();
  await w.getByText("1/3",{exact:true}).waitFor();
  await mood("idle");
  await shot(w,"mini");
  await cat.click();
  await mood("pet");
  await w.getByLabel("Expand widget").click();
  await w.getByText("1/3 done").waitFor();
  await p.getByRole("button",{name:"Settings",exact:true}).click();
  const setting=p.getByLabel("Black cat companion");
  if(!await setting.isChecked())throw Error("Widget choice not synced to Settings");
  await setting.click();
  await w.locator(".widget-ring").waitFor();
  if(saved())throw Error("Classic mode not saved");
  await setting.click();
  await cat.waitFor();
  await switcher.click();
  await w.locator(".widget-ring").waitFor();
  console.log("PASS classic, cat, click, complete, reopen, repeat, mini, Settings sync, persisted choice");
 }else if(mode==="ring-before"||mode==="ring-after"){
  const w=await windowFor(browser,"widget");
  const input=w.getByLabel("Quick add a task for today");
  await input.fill("Evening walk");
  await w.getByRole("button",{name:"Add task",exact:true}).click();
  const box=w.getByRole("checkbox").first();
  await box.click();
  const label=w.locator(".widget-ring .ring-value");
  await label.getByText("100%",{exact:true}).waitFor();
  await sleep(550);
  await shot(w,"complete");
  const clearance=await label.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    const circle=document.querySelector(".widget-ring .ring-fill");
    return circle.r.baseVal.value-circle.getAttribute("stroke-width")/2-Math.hypot(rect.width,rect.height)/2;
  });
  console.log("Minimum label clearance in CSS pixels",clearance);
  if(mode==="ring-after"&&clearance<1)throw Error("Percentage too close to ring");
  await w.getByLabel("Switch to mini widget").click();
  await w.getByText("1/1 done").waitFor();
  await shot(w,"mini");
  await w.getByLabel("Expand widget").click();
  await box.click();
  await label.getByText("0%",{exact:true}).waitFor();
  await box.click();
  await label.getByText("100%",{exact:true}).waitFor();
  console.log("PASS completion, mini, undo and re-completion");
 }else if(mode==="polish"){
  const bar=p.locator("#quick-add-input");
  await bar.fill("Study tomorrow !high #Books");await shot(p,"phrase");await bar.press("Enter");
  await sleep(500);
  const [created]=await ipc("list_tasks");
  if(created.priority!=="high"||!created.category)throw Error("Quick add failed");
  await ipc("delete_tasks",{ids:[created.id]});
  const dates=Array.from({length:7},(_,i)=>{let d=new Date();d.setDate(d.getDate()+i-6);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')});
  const habit=await ipc("create_task",{input:{...created,title:"Read each day",dueDate:null,recurrence:{kind:"daily",days:[],interval:1,startDate:dates[0]}}});
  for(const occurrenceDate of dates.slice(0,6))await ipc("toggle_task_completion",{taskId:habit.id,occurrenceDate,completed:true});
  await p.getByRole("button",{name:"Analytics",exact:true}).click();
  await p.locator(".milestone").first().scrollIntoViewIfNeeded();
  await sleep(850);
  await ipc("toggle_task_completion",{taskId:habit.id,occurrenceDate:dates.at(-1),completed:true});
  await p.locator(".just-earned").first().waitFor();
  await p.locator(".just-earned").first().scrollIntoViewIfNeeded();await shot(p,"milestone");
  await p.getByRole("button",{name:"Help",exact:true}).click();
  await p.getByText("About",{exact:true}).click();await shot(p,"about");
  const report=await ipc("legacy",{action:"preview"});
  if(report){
   const done=await ipc("legacy",{action:"import"});console.log("Legacy",done.tasks,done.completions,done.skipped);
   if(!fs.readdirSync(path.join(data,"logs")).some(n=>n.startsWith("import-")))throw Error("No import log");
  }
 }else if(mode==="fixed"){
 const paths=execFileSync("pwsh",["-NoProfile","-Command","Get-Process msedgewebview2 | Select-Object -ExpandProperty Path"],{encoding:"utf8"});
 if(!paths.includes("WebView2Runtime"))throw Error("Fixed runtime was not loaded");
 console.log(paths.split("\n").find(x=>x.includes("WebView2Runtime")));
 }else if(faults.includes(mode)){
 const dest=data+"-move";
 const source=path.join(data,"app.db");
 const backupDir=path.join(data,"backups");
 const wal=source+"-wal";
 const walSize=()=>fs.existsSync(wal)?fs.statSync(wal).size:0;
 const marker=fs.readdirSync(backupDir).find(n=>n.endsWith(".db"));
 const before=walSize();
 let failed;
 if(mode==="write"){
  const task=(await ipc("list_tasks"))[0];
  void p.evaluate(async t=>{for(let i=0;i<2000;i++)await window.__TAURI_INTERNALS__.invoke("create_task",{input:{...t,title:"Row "+i}})},task).catch(e=>failed=e)
 }else{
  const [cmd,args]={backup:["backup_now",{}],restore:["restore_backup",{name:marker}],move:["change_data_folder",{newPath:dest}]}[mode];
  void ipc(cmd,args).catch(e=>failed=e)
 }
 let observed=false;
 for(let i=0;i<3000;i++){
  observed=mode==="backup"?fs.readdirSync(backupDir).some(n=>n.endsWith(".pending")):mode==="move"?fs.existsSync(path.join(dest,"app.db")):walSize()>before;
  if(observed)break;
  await sleep(3)
 }
 if(!observed)throw failed||Error("No live operation observed");
 kill();await sleep(1500);
 const next=spawn(exe,["--data-dir",data],{env,stdio:"ignore"});
 try{
  const again=await connect();const view=await windowFor(again,"main");
  const tasks=await view.evaluate(()=>window.__TAURI_INTERNALS__.invoke("list_tasks"));
  if(!tasks.some(t=>t.id==="sentinel"))throw Error("Lost committed row");
  const {DatabaseSync}=await import("node:sqlite");
  const db=new DatabaseSync(source,{readOnly:true});
  const check=db.prepare("PRAGMA integrity_check").get().integrity_check;
  db.close();
  if(check!=="ok")throw Error(check);
  console.log(mode,"relaunch integrity",check,"sentinel retained, count",tasks.length);
  await again.close()
 }finally{if(next.exitCode===null)execFileSync("taskkill",["/F","/T","/PID",String(next.pid)],{windowsHide:true})}
 }else if(mode==="long"){
 await p.locator("#quick-add-input").fill("Long directory today");await p.locator("#quick-add-input").press("Enter");
 await p.getByText("Long directory",{exact:true}).first().waitFor();console.log("Long data directory",data.length,"PASS")
 }else if(mode==="stress"){
 p.setDefaultTimeout(60000);
 await p.locator(".task-row").first().waitFor();
 console.log("Today visible ms",Date.now()-start);
 let begin=Date.now();
 await ipc("get_analytics",{from:null,to:null});
 console.log("Analytics IPC ms",Date.now()-begin);
 begin=Date.now();await ipc("get_analytics",{from:null,to:null});console.log("Repeat analytics IPC ms",Date.now()-begin);
 begin=Date.now();await p.getByRole("button",{name:"Analytics",exact:true}).click();await p.locator(".milestone").first().waitFor();console.log("Analytics view ms",Date.now()-begin);
 begin=Date.now();await ipc("backup_now");console.log("backup ms",Date.now()-begin);
 begin=Date.now();await p.getByRole("button",{name:"All tasks",exact:true}).click();
 await p.getByLabel("Search tasks").waitFor();console.log("All tasks ms",Date.now()-begin);
 console.log("scroll frame ms",await p.evaluate(async()=>{const el=document.querySelector("main");const start=performance.now();for(let i=0;i<20;i++){el.scrollBy(0,100);await new Promise(requestAnimationFrame)}return (performance.now()-start)/20}));
 begin=Date.now();await p.getByLabel("Search tasks").fill("Task 19999");await p.getByText("Task 19999",{exact:true}).waitFor();
 console.log("search ms",Date.now()-begin);
 }else if(mode==="setup"||mode==="default"){
 await shot(p,"first");
 const old=fs.readdirSync(dir).find(n=>n.startsWith(".dct-setup-"));
 kill();await sleep(1700);
 const next=spawn(exe,[],{env,stdio:"ignore"});next.unref();
 const again=await connect();const view=await windowFor(again,"main");
 if(!old||fs.existsSync(path.join(dir,old)))throw Error("Stale profile");
 console.log("Crash cleanup passed");
 await view.evaluate(([path,useDefault])=>window.__TAURI_INTERNALS__.invoke("initialize_data_folder",{path,useDefault}),[data,mode==="default"]).catch(error=>{
  // Setup restarts the executable and can close the invoking WebView before IPC replies.
  if(!/Target page, context or browser has been closed|Execution context was destroyed/.test(error.message))throw error;
 });
 await sleep(5000);
 const files=fs.readdirSync(dir);
 console.log("After setup",files);
 const fresh=await connect();const main=await windowFor(fresh,"main");
 const ready=await main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("get_bootstrap_state"));
 console.log(ready);
 if(ready.status!=="ready"||ready.dataRoot!==(mode==="default"?path.join(dir,"DCT_Data"):data))throw Error("Setup did not reopen selected folder");
 await main.evaluate(async()=>{await window.__TAURI_INTERNALS__.invoke("update_settings",{patch:{closeToTray:false}});window.close()}).catch(()=>{});
 await fresh.close();
 execFileSync('pwsh',['-NoProfile','-Command','Get-Process tracker -ErrorAction SilentlyContinue | Where-Object Path -eq $env:DCT_TEST_EXE | Stop-Process'],{env:{...process.env,DCT_TEST_EXE:exe}});
 if(files.length!==2||!files.includes(mode==="default"?"DCT_Data":"data_location.json"))throw Error("Unexpected files");
 }else if(mode==="missing"||mode==="corrupt"){await shot(p,"screen")}
 else if(mode==="reminder"){
 const w=await windowFor(browser,"widget");
 await w.locator("input").fill("Drink water");await w.locator("input").press("Enter");
 await p.getByText("Drink water",{exact:true}).first().waitFor();
 const task=(await ipc("list_tasks"))[0];
 await ipc("update_task",{id:task.id,input:{...task,reminderAt:new Date(Date.now()+2500).toISOString()}});
 const toast=await windowFor(browser,"reminders");
 await toast.getByText("Drink water").waitFor();await shot(toast,"alert");
 await toast.getByRole("button",{name:"done"}).click();
 await sleep(600);
 if(!(await ipc("list_tasks"))[0].completedAt)throw Error("Reminder completion failed");
 console.log("Done synced");
 }else{
 await shot(p,"empty");
 if(mode==="after"){
  const emptyWidget=await windowFor(browser,"widget");
  await emptyWidget.getByLabel("Switch to mini widget").click();
  await emptyWidget.getByText("None due").waitFor();
  await shot(emptyWidget,"mini-empty");
  await emptyWidget.getByLabel("Expand widget").click();
 }
 if(mode==="after"&&!fs.existsSync("tests/report.json"))fs.writeFileSync("tests/report.json",JSON.stringify(await ipc("get_analytics",{from:null,to:null})));
 await ipc("load_sample_data");
 const w=await windowFor(browser,"widget");
await shot(w,"widget");
 await w.getByLabel("Switch to mini widget").click();await shot(w,"mini");await w.getByLabel("Expand widget").click();
 if(mode==="after"){
 await w.getByLabel("Unpin widget").click();await shot(w,"unpinned");
 await ipc("update_settings",{patch:{widgetSnapCorner:"tl",widgetTransparent:false}});
 await w.locator(".widget-card:not(.translucent)").waitFor();
 await shot(w,"opaque-snapped");
 await ipc("update_settings",{patch:{widgetTransparent:true,widgetPinned:true}});
 await w.locator(".widget-card.translucent").waitFor();
 console.log("Live transparency PASS");
 }
 await shot(p,"today");
 await p.getByTitle("New task (N)").click();await shot(p,"editor");
 if(mode==="after"){
 for(const [id,value] of Object.entries({title:"Practice",notes:"Read notes",category:"Study",time:"14:00"}))await p.locator("#editor-"+id).fill(value);
 await p.getByPlaceholder("Add a step…").fill("Open book");await p.getByPlaceholder("Add a step…").press("Enter");
 for(const kind of ["daily","weekdays","days_of_week","every_n_days","monthly"]){
 await p.locator("#editor-repeat").selectOption(kind);
 await p.locator("#editor-repeat").scrollIntoViewIfNeeded();await shot(p,kind)
 }
 }
 await p.keyboard.press("Escape");
 await p.getByLabel("Keyboard shortcuts").click();await shot(p,"shortcuts");await p.keyboard.press("Escape");
 for(const name of ["Upcoming","Overdue","All tasks","Completed","Analytics","Settings",...(mode==="after"?["Help"]:[])]){
 await p.locator(".nav-item").filter({hasText:name}).first().click();
 await shot(p,name);
 if(mode==="after"&&name==="Analytics"){
 await p.getByText("7 days",{exact:true}).first().click();
 await shot(p,"week");
 await p.locator('th button').first().click();await shot(p,"sorted");
 }
 if(mode==="after"&&name==="All tasks"){
 await p.getByRole("button",{name:"Select",exact:true}).click();
 await p.locator('input[aria-label^="Select "]').first().check();
 await shot(p,"bulk");
 await p.getByRole("region",{name:"Bulk actions"}).getByText("Delete",{exact:true}).click();
 await p.getByRole("button",{name:"Delete",exact:true}).last().click();
 await p.getByText("Undo",{exact:true}).first().waitFor();
 await shot(p,"undo");await p.getByText("Undo",{exact:true}).first().click();
 }

 if(name==="Analytics"||name==="Settings"){
 const sc=p.locator("main");const steps=await sc.evaluate(e=>Math.ceil(e.scrollHeight/e.clientHeight));
 for(let i=1;i<steps;i++){await sc.evaluate((e,i)=>e.scrollTop=i*e.clientHeight,i);await shot(p,name+i)}
 }
 }
 await p.locator('.nav-item').filter({hasText:(await ipc("list_tasks")).find(t=>t.category).category}).first().click();
 await shot(p,"category")
 }
 await browser.close()
}finally{kill()}
