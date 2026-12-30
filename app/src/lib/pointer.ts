/** Даже при потере фокуса / отмене стилуса снимаем все слушатели. */
export function watchPointer(down: Pick<PointerEvent,'pointerId'>, handlers:{
  move:(e:PointerEvent)=>void
  end:(e:PointerEvent)=>void
  cancel?:()=>void
}) {
  const clean = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', aborted)
    window.removeEventListener('blur', cancel)
    window.removeEventListener('keydown', key, true)
  }
  const move = (e:PointerEvent) => { if (down.pointerId === e.pointerId) handlers.move(e) }
  const end = (e:PointerEvent) => {
    if (down.pointerId !== e.pointerId) return
    clean()
    handlers.end(e)
  }
  const cancel = () => { clean(); handlers.cancel?.() }
  const aborted = (e:PointerEvent) => { if (down.pointerId === e.pointerId) cancel() }
  const key = (e:KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    cancel()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', aborted)
  window.addEventListener('blur', cancel)
  window.addEventListener('keydown', key, true)
  return cancel
}
