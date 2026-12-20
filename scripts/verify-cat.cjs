const fs=require('fs'),{execFileSync}=require('child_process')
for(const [name,count,columns] of [['idle',300,20],['pet',72,12],['celebrate',72,12]]){
 const image=execFileSync('ffmpeg',['-v','error','-i','src/widget/'+name+'.webp','-f','rawvideo','-pix_fmt','rgba','-'],{maxBuffer:70e6})
 const side=224,stride=columns*side*4
 const unique=new Set()
 let min=Infinity,max=0,diff=0,prev;
 for(let i=0;i<count;i++){
   const start=Math.floor(i/columns)*side*stride+i%columns*side*4;
   const data=Buffer.alloc(side*side*4)
   for(let row=0;row<side;row++){
     const offset=start+row*stride;
     image.copy(data,row*side*4,offset,offset+4*side);
   }
   unique.add(require('crypto').createHash("sha256").update(data).digest("hex"))
   let cover=0,change=0;
   for(let k=3;k<data.length;k+=4){
     if(data[k]>100) {
       const x=(k>>2)%side,y=Math.floor((k>>2)/side)
       if(x==0||y==0||x==side-1||y==side-1)throw Error('cut off '+name+' '+i);
       cover++;
     }
     if(prev)change+=Math.abs(data[k]-prev[k])
   }
   min=Math.min(min,cover);max=Math.max(max,cover);diff=Math.max(diff,change/255);
   prev=data;
 }
 if(unique.size<count*.95||min<5000)throw Error(name)
 console.log(name,unique.size,'distinct of',count,'frames. Opaque area',min,'to',max,'pixels. No clipping. Maximum successive alpha difference',Math.round(diff),'pixels.')
}
