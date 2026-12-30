// Из корня репозитория запустите node scripts/build-fixtures.mjs /пустая/папка /путь/к/jcenc
// Геометрия и сдвиги shake.mp4 совпадают с проверкой стабилизации в selftest.ts.
if(!process.argv[2])throw Error('Укажите новую папку для синтетических тестовых файлов')
import fs from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'

const dir = path.resolve(process.argv[2])
const jcenc = path.resolve(process.argv[3] || 'app/src-tauri/target/debug/jcenc')
fs.mkdirSync(dir, { recursive: true })
if (fs.readdirSync(dir).length) throw new Error('Для тестовых файлов нужна пустая папка')
const file = name => path.join(dir,name)
const sr = 48000
// Измерительный сигнал с меняющейся амплитудой и регулярными паузами.
function signal(i, rate=sr) {
  const t = i/rate
  const p = t%3.1
  const env = Math.min(1,p*8,Math.max(0, (2.78-p)*9))*(0.6+0.28*Math.sin(t*7)+0.12*Math.sin(t*19))
  return env * Math.sin(t*Math.PI*2*443.375)
}
function wav(name, seconds, rate=sr) {
  const n=seconds*rate
  const b=Buffer.alloc(44+4*n)
  b.write('RIFF');b.writeUInt32LE(36+4*n,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(2,22)
  b.writeUInt32LE(rate,24);b.writeUInt32LE(4*rate,28);b.writeUInt16LE(4,32);b.writeUInt16LE(16,34)
  b.write('data',36);b.writeUInt32LE(4*n,40)
  for(let i=0;i<n;i++) {
    const v=Math.floor(signal(i,rate)*20000)
    b.writeInt16LE(v,44+i*4);b.writeInt16LE(v,46+i*4)
  }
  fs.writeFileSync(file(name),b)
}
// Детерминированная высококонтрастная мишень. Известные смещения, смены сцен и номера кадров.
async function target(name, seconds,{codec='h264',hdr,shake=false,audio=true,cut=true}={}) {
  const w=shake?1280:640,h=shake?720:360,frames=30*seconds
  const colors=[[15,37,105,6,169,200],[67,13,49,222,102,37],[17,22,61,163,71,190]]
  const proc=spawn(jcenc,['--out',file(name),'--width',String(w),'--height',String(h),'--fps-num','30','--fps-den','1','--codec',codec,'--channels',audio?'2':'0',...(hdr?['--hdr',hdr]:[])],{stdio:['pipe','inherit','inherit']})
  const done=once(proc,'exit')
  const send=async (type,index,data=Buffer.alloc(0))=>{
    const header=Buffer.alloc(10)
    header[0]=type;header[1]=Number(index===0);header.writeUInt32LE(index,2);header.writeUInt32LE(data.length,6)
    proc.stdin.write(header)
    if(data.length&&!proc.stdin.write(data))await once(proc.stdin,'drain')
  }
  for(let k=0;k<frames;k++) {
    const d=Buffer.allocUnsafe(w*h*4)
    const scene=cut?Math.floor(k/90)%3:0
    const pal=colors[scene]
    const dx=shake?Math.trunc(12*Math.sin(k*1.7)):-Math.round(k*0.8)
    const dy=shake?Math.trunc(8*Math.cos(k*2.3)):0
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=(y*w+x)*4, X=x-dx,Y=y-dy
      const u=(x*0.4/w+0.6*(1-y/h))
      const q= shake ? ((Math.imul(Math.floor((X+31)/18),1597334677)^Math.imul(Math.floor((Y+33)/13),3812015801))>>>25) : ((X+32)%76<1 || (Y+12)%54<1)?65:0
      const circle=Math.hypot(X-253-scene*67,Y-166)
      const mark=(circle>40&&circle<50)||(circle>98&&circle<102)||(X>73&&X<88&&Y>89&&Y<270)||(X>90&&X<452&&Y>292&&Y<297)
      const code=!shake&&Y>316&&Y<334&&X>92&&X<500&&((k>>(Math.floor((X-92)/34)))&1)
      for(let j=0;j<3;j++)d[i+j]=mark||code?235:Math.min(255,pal[j]*(1-u)+pal[j+3]*u+q)
      d[i+3]=255
    }
    await send(1,k,d)
    if(audio) {
      const n=sr/30,b=Buffer.allocUnsafe(n*8)
      for(let i=0;i<n;i++){const v=signal(k*n+i)*0.45;b.writeFloatLE(v,8*i);b.writeFloatLE(v,8*i+4)}
      await send(2,k*n,b)
    }
  }
  await send(3,0);proc.stdin.end()
  const [code]=await done
  if(code!==0)throw new Error(name+' '+code)
}
wav('tone.wav',3)
wav('reference.wav',28,44100)
for (const [name,args] of [['tone.m4a',['-f','m4af','-d','aac']],['tone.aiff',['-f','AIFF','-d','BEI16']]]) execFileSync('afconvert',[file('tone.wav'),file(name),...args])
await target('timeline.mp4',12)
await target('shake.mp4',4,{shake:true,audio:false,cut:false})
for (const hdr of ['hlg','pq']) await target(hdr+'.mov',2,{codec:'hevc',hdr,audio:false,cut:false})

fs.copyFileSync('app/public/logo.png',file('photo.png'))
for(const [format,ext] of [['jpeg','jpg'],['heic','heic']]){
  execFileSync('sips',['-s','format',format,file('photo.png'),'--out',file('photo.'+ext)])
}
execFileSync('say',['-v','Milena','-o',file('speech.wav'),'--file-format=WAVE','--data-format=LEI16@48000','Проверка звука. Привет. Это тест монтажа и субтитров.'])
