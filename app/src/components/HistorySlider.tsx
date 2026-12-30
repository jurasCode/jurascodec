import { useEffect, useRef, type ComponentProps } from 'react'
import { Slider } from '@/components/ui/slider'
import { beginGesture, cancelGesture, endGesture, useEditor } from '@/store/editor'
import { watchPointer } from '@/lib/pointer'

type Props = Omit<ComponentProps<typeof Slider>,'onValueCommit'|'onPointerDown'> & { historyLabel:string }

/** Radix может пропустить onValueCommit при отпускании без изменения
 * и вызвать его до onValueChange с клавиатуры. Границы жеста задаём сами. */
export function HistorySlider({historyLabel,onValueChange,...props}:Props){
  const pending=useRef<null|(()=>void)>(null)
  useEffect(()=>()=>pending.current?.(),[])
  return <Slider aria-label={historyLabel} {...props}
    onPointerDownCapture={ev=>{
      if(ev.button!==0 || pending.current || useEditor.getState().gestureStart)return
      const {doc}=useEditor.getState()
      beginGesture()
      pending.current=watchPointer(ev,{
        move:()=>{},
        end:()=>{
          pending.current=null
          if(useEditor.getState().gestureStart===doc)endGesture(historyLabel)
        },
        cancel:()=>{pending.current=null;cancelGesture(doc)},
      })
    }}
    onValueChange={values=>{
      if(pending.current) { onValueChange?.(values); return }
      if(useEditor.getState().gestureStart)return
      beginGesture()
      try{onValueChange?.(values)}finally{endGesture(historyLabel)}
    }}
  />
}
