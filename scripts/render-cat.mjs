// Offline, orthographic kitten renderer. The coat samples sit on a skinned 3D
// surface. Coordinates in the neutral camera are in texels, positive Z toward
// the camera. Run with Node and ffmpeg from the repository root.
import {execFileSync} from "node:child_process";
import fs from "node:fs";
const tex = execFileSync("ffmpeg", ["-v","error","-i","scripts/art/kitten.png","-f","rawvideo","-pix_fmt","rgba","-"],{maxBuffer:8e6});
const width=1448, size=224, fps=30;
if(tex.length!==width*1086*4) throw Error("Unexpected fur atlas");
const {sin,cos,sqrt,abs,min,max,hypot,PI}=Math;
const clamp=x=>min(1,max(0,x));
function smooth(a,b,x) {
  const f=clamp((x-a)/(b-a));
  return f*f*(3-2*f);
}
const dome=(x,y)=>sqrt(max(0,1-x*x-y*y));
const sample=(x,y)=>4*(Math.round(x)+width*Math.round(y));
const alpha=i=>clamp((tex[i+3]-40)/198);
function bone(yaw,pitch,roll){
  const a=sin(yaw), b=cos(yaw), c=sin(pitch), d=cos(pitch), e=sin(roll), f=cos(roll);
  return (x,y,z)=>{
    const u=b*x+a*z, depth=b*z-a*x, v=d*y-c*depth;
    return [f*u-e*v,e*u+f*v,c*y+d*depth];
  };
}

// A normalized pulse with separate attack, hold and release.
function pose(action,t){
  const pulse=(a,b,c,d)=>smooth(a,b,t)*smooth(d,c,t);
  const blink=a=>pulse(a,a+.075,a+.115,a+.23);
  const idle=action==="idle";
  const pet=action==="pet";
  const breath=idle?sin(PI*t*.8):sin(PI*t*.8)*pulse(-1,0,1.6,2.4);
  const look=idle?pulse(.75,1.23,1.86,2.48):0;
  const turn=idle?pulse(5.45,5.84,6.58,7.16):0;
  const tilt=idle?pulse(3.28,3.84,4.22,4.91):0;
  const flick=idle?pulse(2.85,2.94,2.99,3.15)+.45*pulse(3.16,3.22,3.25,3.37):0;
  const listen=idle?pulse(7.51,7.62,7.83,8.14):0;
  const nuzzle=pet?pulse(.05,.46,1.55,2.25):0;
  const rub=pet?pulse(.47,.98,1.21,1.91):0;
  const reach=action==="celebrate"?pulse(.26,.71,1.18,1.8):0;
  const paw=action==="celebrate"?pulse(.3,.74,1.33,1.92):0;
  const bat=action==="celebrate"?pulse(.74,.96,1.03,1.32):0;
  const dip=action==="celebrate"?pulse(0,.22,.23,.53)+.55*pulse(1.54,1.87,1.92,2.33):0;
  const gaze=idle?pulse(.64,.74,1.76,2.26)-pulse(5.35,5.48,6.5,6.95):reach-bat;
  const yaw=.26*look-.31*turn+.04*tilt+.15*nuzzle-.37*rub+.17*reach-.21*bat;
  const pitch=.12*look+.07*tilt-.06*turn+.33*nuzzle-.27*rub+.16*reach-.09*dip-.12*bat;
  const roll=-.065*look+.045*turn+.205*tilt+.13*nuzzle-.37*rub-.085*reach+.09*bat;
  const shut=idle?blink(.28)+blink(2.32)+blink(4.75)+blink(5.07)+blink(7.98)+pulse(8.52,8.8,9.02,9.53):
    pet?pulse(.02,.35,1.68,2.21)+.08*pulse(2.18,2.23,2.28,2.4):blink(.08)+blink(1.74);
  const sweep=idle?.39*sin(PI*t*.4)+.15*sin(PI*t*1.2)+.42*turn:
    .58*sin(PI*t*1.5)*pulse(0,.4,1.9,2.4)-.29*paw;
  return {
    breath,gaze,shut,reach,paw,bat,dip,sweep,
    earLeft:.32*flick+.17*turn+.12*nuzzle,earRight:.28*listen+.21*look+.18*rub+.09*reach,
    head:bone(yaw,pitch,roll),
    x:4*look-6*turn+5*tilt+7*nuzzle-20*rub-18*reach,
    y:14*dip-6*reach+5*rub-3*nuzzle-1.8*breath,
    z:9*dip+6*reach+8*rub, yaw
  };
}

// Depth splats integrate neighbouring hairs with subpixel coverage. Occlude
// rear surfaces as the head turns or a paw moves in front of the chest.
const depth=new Float32Array(size*size);
let pixels=new Float32Array(size*size*5);
function put(index,z,w,r,g,b,a){
  if(w<=0 || a<.01) return;
  const j=index*5;
  if(depth[index]>z+22 && pixels[j+3]>.65) return;
  if(z>depth[index]+22 && a>.6){
    pixels[j]=pixels[j+1]=pixels[j+2]=pixels[j+3]=pixels[j+4]=0;
  }
  if(a>.6) depth[index]=max(depth[index],z);
  pixels[j]+=r*w*a;
  pixels[j+1]+=g*w*a;
  pixels[j+2]+=b*w*a;
  pixels[j+3]+=a*w;
  pixels[j+4]+=w;
}
function project(x,y,z,r,g,b,a){
  const px=(x-185)*.585+size/2, py=(y-340)*.585+size-13;
  const ix=Math.floor(px),iy=Math.floor(py);
  const fx=px-ix,fy=py-iy,k=iy*size+ix;
  put(k,z,(1-fx)*(1-fy),r,g,b,a);
  put(k+1,z,fx*(1-fy),r,g,b,a);
  put(k+size,z,(1-fx)*fy,r,g,b,a);
  put(k+size+1,z,fx*fy,r,g,b,a);
}

const coat=[];
for(let y=0;y<352;y++)for(let x=65;x<331;x++){
  const i=sample(x,y),a=alpha(i);
  if(!a)continue;
  const u=x-185,v=y-101;
  const side=u<0?-1:1;
  const eye=x<185?160:211;
  const eyeX=x-eye,eyeY=y-103;
  const lid=abs(eyeX)<15&&abs(eyeY)<12;
  const ear=smooth(55,25,y)*smooth(16,39,abs(u));
  const head=smooth(184,141,y);
  const face=55*dome(u/77,v/69);
  const snout=19*dome(u/27,(v-23)/23);
  const chest=52*dome(u/88,(y-226)/136);
  const leg=smooth(218,295,y)*smooth(58,36,abs(u));
  const tail=x>269&&y>237 || x>249&&y>294;
  const z=head*(32+face+snout-18*ear)+(1-head)*(chest+leg*35);
  coat.push({x,y,u,v,z,i,a,side,eyeX,eyeY,lid,ear,head,leg,tail});
}

function render(action,t){
  const p=pose(action,t);
  depth.fill(-1000);
  pixels.fill(0);
  const twitch=[bone(.1*p.earLeft,0,-p.earLeft),bone(-.1*p.earRight,0,p.earRight)];
  const curl=bone(.23*p.sweep,0,-p.sweep*.68);
  for(const hair of coat){
    const {x,y,u,v,z,i,a,side,eyeX,eyeY,lid,ear,head,leg,tail}=hair;
    let X=x,Y=y,Z=z,light=1,opacity=a;
    let r=tex[i],g=tex[i+1],b=tex[i+2];
    if(tail){
      const angle=Math.atan2(y-282,x-251);
      const fraction=smooth(1.58,-.95,angle);
      const tip=dome((x-282)/16,(y-256)/13);
      opacity*=max(tip,smooth(275,288,x),smooth(283,305,y))*smooth(65,183,tex[i+3]);
      const [dx,dy,dz]=curl(x-262,y-303,-22);
      X+=(262+dx-x)*fraction;
      Y+=(303+dy-y)*fraction;
      Z=dz-25;
      opacity=clamp(opacity);
    }else{
      if(x>249&&y>236)opacity*=smooth(271,260,x);
      const shoulder=smooth(326,149,y);
      X+=p.x*shoulder+u*.023*p.breath*shoulder*(1-head);
      Y+=p.y*shoulder-1.4*p.breath*(1-head)*shoulder;
      Z+=p.z*shoulder;
      if(head){
        let hx=u,hy=v,hz=z-32;
        if(ear){
          const ex=side*47;
          const [dx,dy,dz]=twitch[side<0?0:1](u-ex,v+58,hz);
          hx+=ear*(dx+ex-u);hy+=ear*(dy-58-v);hz+=ear*(dz-hz);
        }
        if(lid){
          const eye=dome(eyeX/14,eyeY/12);
          // The lid follows the curvature of the eye. Closed fur comes from
          // the matching sleeping-eye material, with gaze moving under it.
          const edge=eyeX*eyeX*.016;
          const top=-11+edge+p.shut*(13-edge);
          const bottom=11-edge-p.shut*(9-edge);
          const cover=max(smooth(top+1,top-1,eyeY),smooth(bottom-1,bottom+1,eyeY));
          const f=clamp(eye*6)*max(cover,p.shut**8);
          const closed=sample(x+720,y+2);
          r+=(tex[closed]-r)*f;g+=(tex[closed+1]-g)*f;b+=(tex[closed+2]-b)*f;
          hx+=2.6*p.gaze*eye*(1-cover);
          hy-=1.35*abs(p.gaze)*eye*(1-cover);
          hz+=3*eye;
        }
        const [dx,dy,dz]=p.head(hx,hy,hz);
        X+=head*(dx-u);Y+=head*(dy-v);Z+=head*(dz-hz);
        light+=.16*p.yaw*u/74;
      }
      // Load the supporting foreleg and bring the other shoulder forward.
      if(side>0 && p.paw){
        const free=smooth(160,226,y)*smooth(0,11,u)*smooth(78,50,u)*smooth(.01,.38,p.paw);
        const lower=sample(x+1084,y+360);
        const blend=free*alpha(lower);
        r+=(tex[lower]-r)*blend; g+=(tex[lower+1]-g)*blend; b+=(tex[lower+2]-b)*blend;
        opacity*=1-free*(1-alpha(lower));
        light*=1-.13*free;
      }
    }
    project(X,Y,Z,r*light,g*light,b*light,opacity);
  }
  if(p.paw>0){
    const under=pixels;
    pixels=new Float32Array(size*size*5);
    depth.fill(-1000);
    drawPaw(p);
    for(let k=0;k<pixels.length;k+=5){
      const w=pixels[k+3];
      if(!w)continue;
      const a=clamp(w/Math.max(.75,pixels[k+4]));
      const bg=under[k+3]>0?clamp(under[k+3]/Math.max(.58,under[k+4])):0;
      for(let c=0;c<3;c++)under[k+c]=(1-a)*bg*under[k+c]/(under[k+3]||1)+a*pixels[k+c]/w;
      under[k+3]=bg*(1-a)+a;
      under[k+4]=1;
    }
    pixels=under;
  }
  const buffer=Buffer.alloc(size*size*4);
  for(let j=0;j<size*size;j++){
    const k=j*5,s=pixels[k+3];
    if(s<.03) continue;
    for(let c=0;c<3;c++)buffer[4*j+c]=Math.round(min(255,pixels[k+c]/s));
    buffer[4*j+3]=Math.round(255*clamp(s/max(.58,pixels[k+4])));
  }
  // Fill single-sample gaps on silhouettes and soften their coverage.
  const count=size*size;
  for(let i=size+1;i<count-size-1;i++){
    const k=i*4;
    if(buffer[k+3]===255 || buffer[k+3]===0 && buffer[k+7]===0 && buffer[k-1]===0)continue;
    const offsets=[k-4,k+4,k-4*size,k+4*size];
    const neighbors=offsets.filter(n=>buffer[n+3]>170);
    if(neighbors.length>=3){
      for(let c=0;c<4;c++){
        buffer[k+c]=Math.round(neighbors.reduce((sum,n)=>sum+buffer[n+c],0)/neighbors.length);
      }
    }else if(buffer[k+3]<55&&!neighbors.length)buffer[k+3]=0;
  }
  return buffer;
}

// The reaching leg has a planted shoulder, hinged elbow and rotating wrist.
// Project a furry tube along the bones and rotate the pads toward the camera.
function drawPaw(p){
  const k=p.paw;
  const shoulder=[216+p.x,176+p.y,52];
  const elbow=[214+7*k,259-44*k-13*p.bat,73+56*k];
  const wrist=[210+63*k-38*p.bat,321-177*k-16*p.bat,85+45*k+36*p.bat];
  const opacity=smooth(0,.15,k);
  function limb(start,end,ra,rb,upper=false){
    const dx=end[0]-start[0],dy=end[1]-start[1],dz=end[2]-start[2];
    const length=hypot(dx,dy)||1;
    const nx=dy/length,ny=-dx/length;
    for(let i=0;i<=110;i++){
      const f=i/110;
      const x=start[0]+dx*f,y=start[1]+dy*f,z=start[2]+dz*f;
      const radius=ra+(rb-ra)*f;
      for(let j=-23;j<=23;j++){
        const u=j/23;
        const id=sample(212-u*17,upper?186+i*.58:300-i*.52);
        const shade=.7+.49*sqrt(1-u*u);
        const coverage=smooth(1,.67,abs(u))*opacity*(upper?smooth(0,.62,f):1);
        const bend=smooth(.65,1,k)*9*(upper?f*f:1-f);
        project(x+nx*u*radius-bend,y+ny*u*radius,z+radius*sqrt(1-u*u),tex[id]*shade,tex[id+1]*shade,tex[id+2]*shade,coverage);
      }
    }
  }
  limb(shoulder,elbow,25,23,true);
  limb(elbow,wrist,23,21);
  for(let j=-22;j<=22;j++)for(let i=-22;i<=22;i++){
    const d=hypot(i,j);
    if(d>22)continue;
    const id=sample(210+i*.72,264+j);
    project(elbow[0]-9*k+i,elbow[1]+j,elbow[2]+14,tex[id],tex[id+1],tex[id+2],smooth(22,13,d)*opacity);
  }
  const pads=smooth(.25,.77,k);
  const rotate=bone(.23*k,-.45*(1-k),.48*k-.85*p.bat);
  for(let j=-31;j<=31;j++)for(let i=-31;i<=31;i++){
    const d=hypot(i,j);
    if(d>=30)continue;
    const [dx,dy,dz]=rotate(i,j,20*dome(i/30,j/30));
    const a=sample(210+i*.65,321+j*.47);
    const b=sample(1352+i,474+j);
    const pad=pads*alpha(b);
    const scale=.74+.24*k;
    project(wrist[0]+dx*scale,wrist[1]+dy*scale,wrist[2]+dz+12,
      tex[a]*(1-pad)+tex[b]*pad,tex[a+1]*(1-pad)+tex[b+1]*pad,tex[a+2]*(1-pad)+tex[b+2]*pad,
      opacity*smooth(30,22,d)*((1-pads)+pads*alpha(b)));
  }
}

function atlas(name,times,columns,path){
  const rows=Math.ceil(times.length/columns);
  const stride=size*4*columns;
  const raw=Buffer.alloc(rows*size*stride);
  times.forEach((time,index)=>{
    const image=render(name,time);
    const offset=Math.floor(index/columns)*size*stride+(index%columns)*size*4;
    for(let y=0;y<size;y++)image.copy(raw,offset+y*stride,y*size*4,(y+1)*size*4);
  });
  execFileSync('ffmpeg',['-v','error','-y','-f','rawvideo','-pix_fmt','rgba','-s',size*columns+'x'+size*rows,'-i','-','-frames:v','1',
    ...(path.endsWith('.webp')?['-c:v','libwebp','-quality','90','-compression_level','5']:[]),path],{input:raw});
  console.log(path, times.length, 'frames',fs.statSync(path).size,'bytes');
}
if(process.argv.includes('--proof')){
  fs.mkdirSync('.verify',{recursive:true});
  atlas('idle',[0,.36,1.58,3.95,5.92,8.8],3,'.verify/look.png');
  atlas('pet',[.46,1.2,1.63],3,'.verify/pet.png');
  atlas('celebrate',[.22,.44,.52,.61,.7,.81,1,1.36,1.56],3,'.verify/paws.png');
}else{
  for(const [name,count,columns] of [['idle',300,20],['pet',72,12],['celebrate',72,12]]){
    atlas(name,Array.from({length:count},(_,i)=>i/fps),columns,'src/widget/'+name+'.webp');
  }
}
