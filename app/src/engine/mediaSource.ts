import { invoke } from '@tauri-apps/api/core'
import { CustomSource, UrlSource } from 'mediabunny'

export const MAX_READ=2*1024*1024
export const LOCAL_CACHE=8*1024*1024

/** Выдаём по одному блоку с учётом обратного давления, в том числе для диапазонов >4 ГиБ. */
export function mediaStream(path:string,start:number,end:number,disposed:()=>boolean){
  let offset=start
  return new ReadableStream<Uint8Array>({
    async pull(controller){
      if(disposed()||offset===end){controller.close();return}
      const length=Math.min(end-offset,MAX_READ)
      const block=await invoke<ArrayBuffer>('read_media_chunk',{path,offset,length})
      if(disposed()){controller.close();return}
      if(block.byteLength!==length)throw Error('Размер медиафайла изменился при чтении')
      offset+=length
      controller.enqueue(new Uint8Array(block))
      if(offset===end)controller.close()
    },
  })
}

export function diskSource(path:string,size:number){
  let disposed=false
  return new CustomSource({
    getSize:()=>size,
    read:(start,end)=>mediaStream(path,start,end,()=>disposed),
    dispose:()=>{disposed=true},
    maxCacheSize:LOCAL_CACHE,
    prefetchProfile:'fileSystem',
  })
}

export function mediaUrl(url:string){
  return new UrlSource(url,{
    parallelism:1,
    maxCacheSize:LOCAL_CACHE,
    getRetryDelay:n=>n===0?.12:null,
  })
}
