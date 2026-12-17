import fs from "node:fs";
const next=process.argv[2];
if(!/^\d+\.\d+\.\d+$/.test(next))throw Error("Use node scripts/version.mjs major.minor.patch");
const old=JSON.parse(fs.readFileSync("package.json")).version;
for(const file of ["package.json","package-lock.json","src-tauri/tauri.conf.json","src-tauri/Cargo.toml","src-tauri/Cargo.lock","src/Extras.tsx","README.md","scripts/check-forbidden-apis.ps1"]){
 const text=fs.readFileSync(file,"utf8");
 const updated=file==="package-lock.json"?text.replaceAll('"version": "'+old+'"','"version": "'+next+'"').split('"node_modules/')[0]+text.slice(text.indexOf('"node_modules/')):
 file==="src-tauri/Cargo.lock"?text.replace(/(name = "daily-consistency-tracker"\r?\nversion = ")[^"]+/,(_,prefix)=>prefix+next):
 text.replaceAll(old,next);
 if(!process.argv.includes("--dry-run"))fs.writeFileSync(file,updated);
 console.log(file,old,"→",next)
}
