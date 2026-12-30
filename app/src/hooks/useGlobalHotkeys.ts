import { useEditor } from '@/store/editor'
import { useEffect } from 'react'
import { findCommand } from '@/lib/hotkeys'

function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null
  if (!(el instanceof HTMLElement)) return false
  return (
    el.isContentEditable ||
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    !!el.closest('[role=dialog],[role=menu],[role=listbox],[role=slider]')
  )
}

/** Глобальные горячие клавиши приложения. */
export function useGlobalHotkeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if(e.target instanceof HTMLElement && e.target.closest('.jc-library-items') && !['Delete','Backspace','Enter','Escape','KeyA'].includes(e.code)){
        if(useEditor.getState().gestureStart)return
      } else {
        const undoSlider=e.target instanceof HTMLElement && e.target.closest('[role=slider]') &&
          (e.metaKey||e.ctrlKey) && e.code==='KeyZ'
        if ((isTyping(e.target)&&!undoSlider) || useEditor.getState().gestureStart) return
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && ['KeyI', 'KeyO', 'KeyA'].includes(e.code)
        && (e.target as HTMLElement)?.closest?.('[data-trimmer]')) return
      if (document.querySelector('[role=dialog],[role=alertdialog]')) return
      if(e.key==='Escape' && document.querySelector('.jc-preview[data-expanded]')){
        e.preventDefault()
        e.stopPropagation()
        window.dispatchEvent(new CustomEvent('jc:expand-preview'))
        return
      }
      const cmd = findCommand(e)
      if (!cmd) return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat && !cmd.repeat) return
      cmd.run()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [])
}
