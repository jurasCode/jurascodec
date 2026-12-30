import type { TLEvent, TrackKind } from '@/store/types'
import { commit, expandGroups, sourceLimit, srcSpan, uid, useEditor } from '@/store/editor'

export const attributeGroups={
  effects:'Видеоэффекты и цвет',
  motion:'Кадрирование, движение и маски',
  audio:'Каналы, полярность и тон',
  level:'Непрозрачность и громкость',
  fades:'Фейды, переходы и кривые',
  speed:'Скорость, реверс и огибающая',
} as const
export type AttributeGroup=keyof typeof attributeGroups
export type PasteOptions={
  groups:AttributeGroup[]
  stretch:boolean
  append:boolean
}

export function transferAttributes(src:TLEvent,dest:TLEvent,options:PasteOptions):TLEvent{
  if(src.kind!==dest.kind||src.id===dest.id)return dest
  const factor=options.stretch?dest.length/src.length:1
  const scale=(t:number)=>Math.min(dest.length,t*factor)
  const keys=<T extends {t:number}>(points:T[]|undefined)=>{
    if(!points)return undefined
    const next=new Map<number,T>()
    for(const p of points){
      const t=scale(p.t)
      next.set(t,{...structuredClone(p),t})
    }
    return [...next.values()]
  }
  const enabled=(g:AttributeGroup)=>options.groups.includes(g)
  const patch:Partial<TLEvent>={}
  if(enabled('effects')&&src.kind==='video'){
    const fx=src.fx.map(f=>({...structuredClone(f),id:uid(),keys:keys(f.keys)}))
    const add=options.append?dest.fx.filter(f=>f.type!=='grade'||!fx.some(x=>x.type==='grade')):[]
    patch.fx=[...add,...fx]
  }
  if(enabled('motion')&&src.kind==='video')patch.panCrop=keys(src.panCrop)
  if(enabled('audio')&&src.kind==='audio'){
    patch.pitch=src.pitch
    patch.invertPhase=src.invertPhase
    patch.channels=src.channels
    patch.preservePitch=src.preservePitch
  }
  if(enabled('level'))patch.level=src.level
  if(enabled('fades')){
    patch.fadeIn=scale(src.fadeIn)
    patch.fadeOut=scale(src.fadeOut)
    patch.manualFadeIn=src.manualFadeIn
    patch.manualFadeOut=src.manualFadeOut
    patch.fadeInCurve=src.fadeInCurve
    patch.fadeOutCurve=src.fadeOutCurve
    patch.fadeInType=src.fadeInType
    patch.fadeOutType=src.fadeOutType
  }
  if(enabled('speed')){
    patch.reverse=src.reverse
    patch.speedEnv=keys(src.speedEnv)
    patch.rate=src.rate
  }
  return Object.keys(patch).length?{...dest,...patch}:dest
}

export function pasteAttributes(options:PasteOptions) {
  const s=useEditor.getState()
  const sources=new Map<TrackKind,TLEvent>()
  for(const item of s.clipboard?.events??[])if(!sources.has(item.kind))sources.set(item.kind,item)
  if(!sources.size)throw Error('Сначала скопируйте клип')
  const ids=new Set(expandGroups(s.selectedIds))
  let count=0
  const events=s.doc.events.map(e=>{
    const from=sources.get(e.kind)
    if(!from||!ids.has(e.id))return e
    const next=transferAttributes(from,e,options)
    if(next===e)return e
    if(options.groups.includes('speed')){
      const nest=e.nestId?s.doc.nests?.[e.nestId]:null
      const limit=nest?nest.events.reduce((end,clip)=>Math.max(end,clip.start+clip.length),0):sourceLimit(e)
      if(next.offset+srcSpan(next)>Math.max(limit,e.offset+srcSpan(e))+.001){
        throw Error('Для этой скорости недостаточно исходника в клипе «'+(e.name||e.id)+'». Снимите отметку «Скорость» или укоротите клип.')
      }
    }
    count++
    return next
  })
  if(!count)throw Error('Выберите другой клип с подходящим типом дорожки')
  commit('Вставка атрибутов',d=>({...d,events}))
  return count
}
