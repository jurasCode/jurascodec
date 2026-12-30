// Создаёт воспроизводимый трёхчасовой проект рядом с материалами build-fixtures.mjs.
import fs from 'node:fs'
import path from 'node:path'

if(!process.argv[2])throw Error('Укажите каталог с тестовыми материалами')
const dir=path.resolve(process.argv[2])
const colors=['#7c6cf2','#3fa7d6','#59c27a','#e0a43a','#e2655b','#c46ad8','#4fc1b6','#d6cf4a']
const media=['timeline.mp4','reference.wav'].map((name,k)=>{
  const file=path.join(dir,name)
  return {id:'m'+k,name,kind:k?'audio':'video',size:fs.statSync(file).size,mime:'',duration:k?28:12,
    width:k?0:640,height:k?0:360,hasAudio:true,hasVideo:!k,path:file}
})
const tracks=Array.from({length:32},(_,i)=>({
  id:'t'+i,kind:i<16?'video':'audio',name:'Дорожка '+(i+1),mute:false,solo:false,level:1,pan:0,
  color:colors[i%8],height:i<16?76:64,
}))
const events=Array.from({length:5000},(_,i)=>{
  const j=i%2500,k=Math.floor(i/2500),track=tracks[j%16+16*k]
  return {id:'c'+i,kind:track.kind,groupId:'g'+j,trackId:track.id,start:j*4.32,length:4.32,mediaId:media[k].id,
    offset:j%7,name:'Кадр '+j,gen:null,fadeIn:0,fadeOut:0,fadeInType:'fade',fadeOutType:'fade',level:1,fx:[],mute:false}
})
const now=new Date().toISOString()
const project={format:'jurascodec-project',version:3,app:{name:'JurasCodec',version:'1.1.0'},created:now,modified:now,
  project:{name:'Нагрузочная проверка',width:640,height:360,fps:25,sampleRate:48000},
  doc:{tracks,events,markers:[],regions:[]},masterLevel:1,masterMute:false,autoCrossfade:true,media,notes:''}
fs.writeFileSync(path.join(dir,'large.jcproj'),JSON.stringify(project),{flag:'wx'})
