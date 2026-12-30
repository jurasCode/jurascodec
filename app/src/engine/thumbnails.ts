import type { MediaItem } from '@/store/types'

export type Thumbnail=MediaItem['thumbs'][number]
export function frameTime(time:number,duration:number) {
  return Math.round(Math.max(0,Math.min(time,duration-.001))*1e5)/1e5
}
export function overviewTimes(duration:number) {
  const count=Math.max(1,Math.min(24,Math.ceil(duration/2)))
  return Array.from({length:count},(_,i)=>frameTime(i*duration/count,duration))
}
export async function nativeThumbs(path:string,times:number[]) {
  if(!times.length)return []
  const {invoke}=await import('@tauri-apps/api/core')
  return invoke<Thumbnail[]>('jc_thumbs',{path,times}).catch(()=>[])
}

type Task={
  path:string
  times:number[]
  id:string
  active:boolean
  show:(frames:Thumbnail[])=>void
}

// Отдельный ограниченный кэш видимых кадров, не попадает в проект и историю.
// Прокрутка снимает устаревшие запросы с очереди. Нативно работает один пакет за раз.
// После переподключения файла по тому же пути старый пакет не подходит новому источнику.
const generations=new WeakMap<Thumbnail[],number>()
let nextGeneration=0
export function thumbnailKey(media:Pick<MediaItem,'thumbs'|'url'|'id'>) {
  let index=generations.get(media.thumbs)
  if(index===undefined){ index=++nextGeneration; generations.set(media.thumbs,index) }
  return media.id+'|'+media.url+'|'+index
}
const cache=new Map<string,string>()
const queue:Task[]=[]
let busy=false
const key=(id:string,t:number)=>id+'@'+t

export function cacheFrame(id:string,frame:Thumbnail) {
  const k=key(id,frame.t)
  cache.delete(k)
  cache.set(k,frame.src)
  if(cache.size>384)cache.delete(cache.keys().next().value!)
}
async function pump(){
  if(busy)return
  busy=true
  try{
    while(queue.length){
      const job=queue.shift()!
      if(!job.active)continue
      const {id,path,times}=job
      const missing=times.filter(t=>!cache.has(key(id,t)))
      for(let i=0;i<missing.length && job.active;i+=20){
        const frames=await nativeThumbs(path,missing.slice(i,i+20))
        if(!frames.length)break
        for(const frame of frames)cacheFrame(id,frame)
      }
      if(job.active){
        const result:Thumbnail[]=[]
        for(const t of times) {
          const src=cache.get(key(id,t))
          if(src)result.push({t,src})
        }
        job.show(result)
      }
    }
  }finally{busy=false}
}
export function loadThumbnails(id:string,path:string,times:number[],show:Task['show']) {
  const job={id,path,times:[...new Set(times)],active:true,show}
  const timer=setTimeout(()=>{queue.push(job);void pump()},140)
  return ()=>{clearTimeout(timer);job.active=false}
}
