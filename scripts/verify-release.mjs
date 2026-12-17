import fs from "node:fs";
import assert from "node:assert/strict";
const read=p=>fs.readFileSync(p,"utf8");
const conf=JSON.parse(read("src-tauri/tauri.conf.json"));
const version=JSON.parse(read("package.json")).version;
assert.equal(conf.version,version);
assert.equal(conf.bundle.windows.nsis.installMode,"currentUser");
assert(!conf.app.security.csp.includes("https:"));
assert(!read("src-tauri/Cargo.toml").includes('"devtools"'));
assert(read("src-tauri/Cargo.toml").includes('version = "'+version+'"'));
assert(!read("src/pages/SettingsPage.tsx").includes("Restart to apply"));
const ico=fs.readFileSync("src-tauri/icons/icon.ico");
const sizes=Array.from({length:ico.readUInt16LE(4)},(_,i)=>ico[i*16+6]||256).sort((a,b)=>a-b);
assert.deepEqual(sizes,[16,24,32,48,64,128,256]);
console.log("Version",version,"NSIS currentUser, static CSP, devtools and widget checks passed. ICO",sizes);
const tokens=read("src/styles/tokens.css");
function luminance(token){
 const rgb=tokens.split("--"+token+": #")[1].slice(0,6).match(/../g).map(h=>parseInt(h,16)/255).map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4);
 return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722
}
for(const name of ["text","text-muted","text-faint","accent","success","warning","danger"]){
 const ratio=(luminance("bg")+.05)/(luminance(name)+.05);
 console.log(name,ratio.toFixed(2));assert(ratio>=4.5)
}
