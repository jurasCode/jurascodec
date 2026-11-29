// Поведение окна как у настольной программы, а не веб-страницы.
const isField = (t: EventTarget | null) => {
  const el = t as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
}

// сочетания браузера, которые в программе ничего не должны делать
const BLOCKED = new Set(['meta+KeyR', 'F5', 'meta+Equal', 'meta+Minus', 'meta+Digit0', 'meta+KeyP', 'meta+KeyF', 'meta+BracketLeft', 'meta+BracketRight'])

export function installAppShell() {
  // системное контекстное меню WebKit («Перезагрузить», «Проверить элемент») — только в полях ввода
  window.addEventListener('contextmenu', (e) => {
    if (!e.defaultPrevented && !isField(e.target)) e.preventDefault()
  })
  // перезагрузка, масштаб страницы, печать, поиск по странице, «назад/вперёд»
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || isField(e.target)) return
    const combo = `${e.metaKey ? 'meta+' : ''}${e.shiftKey ? 'shift+' : ''}${e.code}`
    if (BLOCKED.has(combo)) e.preventDefault()
  })
  // файл, брошенный мимо таймлайна и медиа, не должен открываться в окне вместо программы
  window.addEventListener('dragover', (e) => e.preventDefault())
  window.addEventListener('drop', (e) => e.preventDefault())
  // жесты масштабирования трекпадом (Safari gesture*) — масштабирует только таймлайн
  window.addEventListener('gesturestart', (e) => e.preventDefault())
}
