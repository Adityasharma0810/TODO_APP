import { Component, useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { api } from "./lib/api";
import { useApp } from "./state/context";

export class Boundary extends Component<{children:ReactNode}> {
  override state = {failed:false};
  static getDerivedStateFromError(){return {failed:true}}
  override render(){return this.state.failed ? <section role="alert">This view could not load. <button className="btn" onClick={()=>location.reload()}>Reload</button></section> : this.props.children}
}

type Notice={key:string,title:string,seconds:number,missed:boolean};
export function Alerts(){
 const [items,set]=useState<Notice[]>([]);
 const [error,fail]=useState("");
 useEffect(()=>{
   const load=()=>void invoke<Notice[]>("notices").then(set).catch(e=>fail(String(e)));
   const sub=listen("notice",load);
   void sub.then(load);
   return ()=>{void sub.then(stop=>stop())}
 },[]);
 async function answer(n:Notice,action:string){
   try{await invoke("answer",{key:n.key,action});set(old=>old.filter(i=>i.key!==n.key))}
   catch(e){fail(String(e))}
 }
 useEffect(()=>{
   const timers=items.map(n=>setTimeout(()=>void answer(n,"dismiss"),n.seconds*1000));
   return ()=>timers.forEach(clearTimeout)
 },[items]);
 const missed=items.filter(i=>i.missed);
 return <div style={{height:"100vh",overflow:"auto",padding:10}}>
 {error}{missed.length>0 && <button className="btn" onClick={()=>void Promise.all(missed.map(n=>answer(n,"open")))}>Missed reminders ({missed.length}) · Open tracker</button>}
 {items.filter(n=>!n.missed).map(n=><section key={n.key} style={{height:104}}>
 <strong style={{display:"block",overflow:"hidden",whiteSpace:"nowrap",textOverflow:"ellipsis"}}>{n.title}</strong>
 <div style={{marginTop:10}}>{["done","5","15","60","open","dismiss"].map(a=><button className="btn btn-sm" key={a} aria-label={Number(a)?"Snooze "+a+" minutes":a} onClick={()=>void answer(n,a)}>{Number(a)?a+"m":a.charAt(0).toUpperCase()+a.slice(1)}</button>)}</div>
 </section>)}</div>
}

type Preview={path:string,tasks:number,habits:number,completions:number,skipped:number,first:string|null,last:string|null};
let offer:Promise<Preview|null>|undefined;
export function Legacy({auto=false}:{auto?:boolean}){
 const [preview,set]=useState<Preview|null>(null);
 const [message,show]=useState("");
 const [busy,lock]=useState(false);
 useEffect(()=>{if(auto)void (offer??=invoke<Preview|null>("legacy",{action:"offer"})).then(set).catch(()=>{})},[auto]);
 async function run(action:string){
   lock(true);
   try{
     const result=await invoke<Preview|null>("legacy",{action});
     if (!result)show("No previous database found.");
     else if(action==="import"){offer=Promise.resolve(null);set(null);show("Imported. You may delete the previous folder yourself. "+result.path)}
     else set(result)
   }catch(e){show(String(e))}finally{lock(false)}
 }
 if(auto &&!preview&&!message)return null;
 return <section style={{padding:12,background:"var(--accent-soft)",overflowWrap:"anywhere"}}>
 {!auto&&!preview&&<button disabled={busy} className="btn" onClick={()=>void run("preview")}>Import from previous version</button>}
 {preview&&<><b>Previous version</b> · {preview.tasks} tasks, {preview.habits} habits, {preview.completions} completions · {preview.first??"No dates"} {preview.last&&" – "+preview.last} · {preview.skipped} skipped
 <button disabled={busy} className="btn" onClick={()=>void run("import")}>Import</button><button className="btn" onClick={()=>{offer=Promise.resolve(null);set(null)}}>Dismiss</button></>}
 <span role="status">{message}</span></section>
}

export function Help(){
 const {bootstrap}=useApp();
 return <article className="onboard-card" style={{margin:24,lineHeight:1.7}}>
 <h1>Help</h1><h2>Daily streaks</h2><p>Finish the scheduled share of tasks each day. In Settings you can change the threshold, choose whether empty days break your streak and allow monthly freezes.</p>
 <h2>Repeating tasks</h2><p>Choose a start date and repeat schedule. Each scheduled date has its own check mark. Give it a time and reminder offset to get an alert while the tracker runs.</p>
 <h2>Widget and shortcuts</h2><p>Drag the header to move the widget. Pin it above other windows or switch to mini mode. Use the paw button to show the black cat. Click the cat to pet it, or check off a task in the widget to see it raise a paw. Press ? in the main window for shortcuts.</p>
 <h2>Moving your data</h2><p>Use Settings to move your folder. Quit from the tray before copying it to another PC. Keep a backup on a separate drive.</p>
 <button className="btn" onClick={()=>document.querySelector<HTMLDialogElement>("dialog#about")?.showModal()}>About</button>
 <dialog id="about" className="onboard-card" style={{position:"fixed",top:"15%",overflowWrap:"anywhere"}}>
 <h2>Daily Consistency Tracker 1.0.0</h2><p>{bootstrap?.status==="ready"&&bootstrap.dataRoot}</p>
 <p>MIT · See LICENSE and THIRD_PARTY_LICENSES.txt in the source distribution.</p>
 <button className="btn" onClick={()=>void api.revealFolder("data")}>Open data folder</button>
 <button className="btn" onClick={()=>void api.revealFolder("logs")}>Open logs</button>
 <form method="dialog"><button className="btn">Close</button></form></dialog></article>
}
