import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
mkdirSync('.verify',{recursive:true});
const root=mkdtempSync(resolve('.verify/driver-'));
const driver=spawn('tauri-driver',process.argv[2]?['--native-driver',resolve(process.argv[2])]:[],{stdio:'inherit',windowsHide:true,env:{...process.env,DCT_DATA_DIR:root}});
const port=20000+Math.floor(Math.random()*20000);
const app=spawn(resolve('src-tauri/target/release/daily-consistency-tracker.exe'),['--data-dir',root],{env:{...process.env,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}});
let id='';
async function call(path,body,method=body?'POST':'GET'){
 const r=await fetch('http://127.0.0.1:4444/session'+id+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(25000)});
 const {value}=await r.json();if(!r.ok)throw Error(value.message);return value
}
const js=script=>call('/execute/sync',{script,args:[]});
const focus=handle=>call('/window',{handle});
const key='element-6066-11e4-a52e-4f735466cecf';
const element=async value=>(await call('/element',{using:'css selector',value}))[key];
try{
 await wait(3000);
 const session=await call('',{capabilities:{alwaysMatch:{browserName:'webview2','ms:edgeOptions':{debuggerAddress:'127.0.0.1:'+port}}}});
 id='/'+session.sessionId;
 await wait(2400);
 const windows={};
 for(const h of await call('/window/handles')){
 await focus(h);windows[await js("return window.__TAURI_INTERNALS__.metadata.currentWindow.label")]=h
 }
 console.log(Object.keys(windows));assert(windows.main&&windows.widget);
 await focus(windows.main);
 const input=await element('#quick-add-input');
 await call('/element/'+input+'/value',{text:'Walk today\uE007'});
 await wait(800);await focus(windows.widget);
 assert.match(await js('return document.body.innerText'),/Walk/);
 await call('/element/'+await element('input[aria-label*="Walk"]')+'/click',{});
 await wait(800);await focus(windows.main);
 assert.match(await js('return document.body.innerHTML'),/Mark Walk as not done|Mark Walk as incomplete|task-row done/);
 console.log("PASS main → widget → main");
}finally{
 if(id)await call('',undefined,'DELETE').catch(()=>{});
 if(app.exitCode===null)execFileSync('taskkill',['/T','/F','/PID',String(app.pid)],{windowsHide:true});
 if(driver.exitCode===null)execFileSync('taskkill',['/T','/F','/PID',String(driver.pid)],{windowsHide:true});
}
