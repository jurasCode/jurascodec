import { useEffect } from 'react'
import { findCommand } from '@/lib/hotkeys'

function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null
  if (!el) return false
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
      if (isTyping(e.target)) return
      if (!e.metaKey && !e.ctrlKey && !e.altKey && ['KeyI', 'KeyO', 'KeyA'].includes(e.code)
        && (e.target as HTMLElement)?.closest?.('[data-trimmer]')) return
      if (document.querySelector('[role=dialog]')) return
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
