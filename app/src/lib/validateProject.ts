import type { ProjectFile } from '@/store/editor'
import type { Doc, Nest, EnvPoint } from '@/store/types'
import { FX_LIST } from './dnd'
import { AFX_LIST } from './audiofx'

/** Проверяем неоднозначные ссылки до подмены текущего документа. Открывать
 * проект с выброшенными событиями опасно при включённом автосохранении. */
export function validateProject(file:ProjectFile) {
  function fail(detail:string):never { throw new Error('Файл проекта повреждён · '+detail) }
  const unique=<T extends {id:string}>(xs:T[]|undefined, what:string)=>{
    const seen=new Set<string>()
    if(xs===undefined)return seen
    if(!Array.isArray(xs))fail('Ожидался список · '+what)
    for(const item of xs){
      if(!item||typeof item.id!=='string'||!item.id)fail('Нет идентификатора · '+what)
      if(seen.has(item.id))fail('Повторяется идентификатор «'+item.id+'» · '+what)
      seen.add(item.id)
    }
    return seen
  }
  if(![1,2,3].includes(file.version))fail('Нет номера версии')
  const sources=unique(file.media,'медиа')
  for(const m of file.media)if(typeof m.name!=='string'||!['audio','video','image'].includes(m.kind)||
    (m.path!=null && typeof m.path!=='string'))fail('Данные исходника · '+m.id)
  const controls=(env:EnvPoint[]|null|undefined,where:string)=>{
    if(env && (!Array.isArray(env)||env.some(p=>!p||!Number.isFinite(p.t)||!Number.isFinite(p.v))))fail('Точки огибающей · '+where)
  }
  const chains=(owner:{id:string;afx?:import('@/store/types').AudioFx[]})=>{
    unique(owner.afx,'аудиоэффекты')
    if(owner.afx?.some(f=>!AFX_LIST.some(a=>a.type===f.type)||!f.params||
      typeof f.params!=='object'||Object.values(f.params).some(v=>!Number.isFinite(v))))fail('Аудиоэффекты · '+owner.id)
  }
  const videoEffects=(list:import('@/store/types').Fx[]|undefined,id:string)=>{
      unique(list,'видеоэффекты')
      for(const f of list??[]){
        if(!FX_LIST.some(x=>x.type===f.type)||!Number.isFinite(f.amount)||
          f.keys && (!Array.isArray(f.keys)||f.keys.some(k=>!k || !Number.isFinite(k.t)||!Number.isFinite(k.amount))))fail('Видеоэффекты · '+id)
      }
  }
  const check=(d:Doc|Nest,name:string)=>{
    if(!d||!Array.isArray(d.tracks)||!Array.isArray(d.events))fail('Нет дорожек или событий · '+name)
    unique(d.tracks,'дорожки · '+name)
    unique(d.events,'события · '+name)
    unique(d.regions,'регионы')
    unique(d.markers,'маркеры')
    unique(d.shorts,'Shorts')
    if(d.markers?.some(m=>!Number.isFinite(m.time))||d.regions?.some(r=>!Number.isFinite(r.start)||!Number.isFinite(r.end)||r.start>=r.end))fail('Проверьте границы маркеров и регионов')
    const tracks=new Map(d.tracks.map(t=>[t.id,t]))
    for(const track of d.tracks){
      if(!['video','audio'].includes(track.kind))fail('Неверный тип дорожки · '+track.id)
      controls(track.panEnv,track.id)
      controls(track.levelEnv,track.id)
      chains(track)
      videoEffects(track.videoFx,track.id)
    }
    for(const e of d.events) {
      const t=tracks.get(e.trackId)
      if(!t || (e.kind!=null && t.kind!==e.kind))fail('Нет подходящей дорожки для события · '+e.id)
      if(!Number.isFinite(e.length)||e.length<=0 || (e.start!=null&&!Number.isFinite(e.start)))fail('Длительность события · '+e.id)
      if(e.mediaId && !sources.has(e.mediaId))fail('Нет записи исходника для события · '+e.id)
      if(e.adjustment!=null&&(typeof e.adjustment!=='boolean'||(e.adjustment&&
        (t?.kind!=='video'||e.mediaId||e.gen||e.nestId||e.takes?.length))))fail('Корректирующий слой · '+e.id)
      if(e.gen && (typeof e.gen.type!=='string' || (e.gen.type==='text' && typeof e.gen.text!=='string')))fail('Генератор · '+e.id)
      if(e.takes && (!Array.isArray(e.takes)||e.takes.some(tk=>!tk||typeof tk.mediaId!=='string'||!Number.isFinite(tk.start)||!Number.isFinite(tk.offset))))fail('Ракурсы · '+e.id)
      if(e.pitch!=null && (!Number.isFinite(e.pitch) || Math.abs(e.pitch)>24))fail('Высота звука · '+e.id)
      if(e.channels!=null && !['stereo','left','right','mono','swap'].includes(e.channels))fail('Аудиоканалы · '+e.id)
      if(e.rate!=null && (!Number.isFinite(e.rate)||e.rate<=0))fail('Скорость · '+e.id)
      controls(e.speedEnv,e.id)
      if(e.panCrop && (!Array.isArray(e.panCrop)||e.panCrop.some(k=>!k || !Number.isFinite(k.t))))fail('Ключевые кадры · '+e.id)
      videoEffects(e.fx,e.id)
    }
  }
  check(file.doc,'Основной проект')
  for(const [id,n] of Object.entries(file.doc.nests??{}))check(n,id)
  unique(file.doc.buses,'шины')
  file.doc.buses?.forEach(chains)
  unique(file.doc.library?.bins,'папки')
  const ranges=unique(file.doc.library?.ranges,'фрагменты')
  for(const id of ranges)if(sources.has(id))fail('Идентификаторы медиа и фрагмента совпадают · '+id)
}
