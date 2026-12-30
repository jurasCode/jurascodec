import { useEffect, useRef, useState } from 'react'
import { changeVideoFx, setCursor, useEditor, type FxOwner } from '@/store/editor'
import type { Fx } from '@/store/types'
import { addFxKey, fxPath, moveFxKey, removeFxKey } from '@/lib/fxkeys'
import { FX_RANGE, fxLabel } from '@/lib/dnd'
import { watchPointer } from '@/lib/pointer'
import { formatTimecode } from '@/lib/time'

export function FxLane({ e, f }: { e:FxOwner; f:Fx }) {
  const fps=useEditor(s=>s.project.fps)
  const time=useEditor(s=>s.cursor)-e.start
  const stop=useRef<(()=>void)|null>(null)
  const [drag,preview]=useState<{index:number;fx:Fx}|null>(null)
  useEffect(()=>()=>{stop.current?.()},[f,e.start,e.length,fps])
  const [lo,hi]=FX_RANGE[f.type]
  const length=Math.max(.001,e.length)
  const eps=.5/fps
  const shown=drag?.fx??f
  const label=fxLabel(f.type)
  const pos=(t:number)=>100*t/length+'%'
  const commit=(next:Fx,t:number,action='Перемещение ключа эффекта')=>{
    if(next!==f)changeVideoFx(e,list=>list.map(x=>x===f?next:x),action)
    setCursor(e.start+t)
  }
  const insert=(el:HTMLElement,x:number,add:boolean)=>{
    const rect=el.getBoundingClientRect()
    if(!rect.width)return
    const t=Math.max(0,Math.min(length,Math.round((x-rect.left)*length*fps/rect.width)/fps))
    commit(add?addFxKey(f,t,eps):f,t,'Ключ эффекта')
  }
  return <div className="relative h-6 min-w-0 flex-1 touch-none cursor-crosshair rounded-sm bg-[#0b111bec]"
    title={label+' · Щелчок для перехода, двойной щелчок для добавления ключа'}
    data-fx-lane={f.id}
    onContextMenu={ev=>{ev.preventDefault();ev.stopPropagation()}}
    onPointerDown={ev=>{ev.stopPropagation();if(ev.button===0)insert(ev.currentTarget,ev.clientX,false)}}
    onDoubleClick={ev=>{ev.stopPropagation();insert(ev.currentTarget,ev.clientX,true)}}>
    <svg viewBox="0 0 1000 20" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full">
      <path d="M0 10H1000" stroke="#60738c55" strokeDasharray="2 4" vectorEffect="non-scaling-stroke"/>
      <path d={fxPath(shown,length,lo,hi)} fill="none" stroke="#7abff2" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>
    </svg>
    {time>=0&&time<=length&&<span className="pointer-events-none absolute inset-y-0 w-px bg-white/70" style={{left:pos(time)}}/>}
    {shown.keys?.map(({t,amount},index)=>{
      if(t<0||t>length)return null
      const tc=formatTimecode(t,fps)
      const active=drag?drag.index===index:Math.abs(time-t)<eps
      return <button type="button" key={index} role="slider" aria-label={label+' · Ключ '+(index+1)}
        aria-valuetext={tc} aria-valuenow={t} aria-valuemin={0} aria-valuemax={length}
        title={label+' · '+tc+' · '+Number(amount.toFixed(3))+'\nПеретащите или сдвиньте стрелками · Shift ×10 · Delete для удаления'}
        className="group/key absolute inset-y-0 grid w-3.5 -translate-x-1/2 cursor-ew-resize place-items-center focus-visible:z-10"
        style={{left:'clamp(6px, '+pos(t)+', 100% - 6px)',zIndex:active?2:1}}
        onDoubleClick={ev=>ev.stopPropagation()}
        onKeyDown={ev=>{
          if(ev.metaKey||ev.ctrlKey||ev.altKey||ev.key==='Tab')return
          ev.stopPropagation()
          ev.preventDefault()
          if(ev.key==='Enter'||ev.key===' ')return setCursor(e.start+t)
          if(ev.key==='Delete'||ev.key==='Backspace'){
            if(!ev.repeat)commit(removeFxKey(f,t,Number.EPSILON),t,'Удаление ключа эффекта')
          } else if(ev.key==='ArrowRight'||ev.key==='ArrowLeft'){
            const next=moveFxKey(f,index,t+(ev.key==='ArrowRight'?1:-1)*(ev.shiftKey?10:1)/fps,length,fps)
            commit(next,next.keys![index].t)
          }
        }}
        onPointerDown={ev=>{
          ev.stopPropagation()
          if(ev.button!==0||stop.current)return
          ev.currentTarget.focus({preventScroll:true})
          const width=ev.currentTarget.parentElement!.getBoundingClientRect().width
          const at=(x:number)=>Math.abs(x-ev.clientX)<2?f:moveFxKey(f,index,t+(x-ev.clientX)*length/width,length,fps)
          const clear=()=>{stop.current=null;preview(null)}
          stop.current=watchPointer(ev,{
            move:p=>preview({index,fx:at(p.clientX)}),
            cancel:clear,
            end:p=>{
              clear()
              const next=at(p.clientX)
              commit(next,next.keys![index].t)
            },
          })
        }}>
        <span className={'pointer-events-none absolute size-2 -translate-y-1/2 rotate-45 rounded-[1px] border border-[#332610] group-hover/key:bg-white '+(active?'bg-white ring-1 ring-amber-400':'bg-amber-300')}
          style={{top:(85-70*Math.max(0,Math.min(1,(amount-lo)/(hi-lo))))+'%'}}/>
        {drag?.index===index&&<span className="font-tc pointer-events-none absolute -top-5 rounded bg-black px-1 text-[10px] text-amber-200">{tc}</span>}
      </button>
    })}
  </div>
}
