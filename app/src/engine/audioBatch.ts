interface Slice {
  id:string
  path:string
  from:number
  dur:number
  rate:number
}

/** Совпадающие фрагменты разных дорожек декодируются один раз. Ограничиваем
 * размер ответа IPC по несжатому стерео Float32. Один длинный запрос не дробим. */
export function* audioBatches(items:Slice[],limit=48*1024*1024) {
  const unique=new Map<string,Slice & {ids:string[]}>()
  for(const item of items){
    const key=JSON.stringify([item.path,item.from,item.dur,item.rate])
    const match=unique.get(key)
    if(match)match.ids.push(item.id)
    else unique.set(key,{...item,ids:[item.id]})
  }
  let batch:Array<Slice & {ids:string[]}>=[]
  let bytes=0
  for(const item of unique.values()){
    const n=4+Math.ceil(item.dur*item.rate)*8
    if(batch.length && (bytes+n>limit||batch.length>=512)){
      yield batch
      batch=[]
      bytes=0
    }
    batch.push(item)
    bytes+=n
  }
  if(batch.length)yield batch
}
