import { getSetting, setSetting } from './settings'
import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
// Реестр команд и горячих клавиш. Клавиши задаются через KeyboardEvent.code,
// поэтому работают при любой раскладке (в т.ч. русской).
// «mod» — ⌘ на macOS и Ctrl на других системах; «alt» — ⌥ Option.

import { pickAndImport } from "@/engine/media"
import { applyLayout, slots } from '@/lib/workspace'
import { cycleEditTool } from '@/lib/editTools'
import { player } from '@/engine/player'
import { saveProject, openProject } from '@/lib/projectFile'
import * as E from '@/store/editor'

const { useEditor } = E

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export type CommandGroup =
  | 'Проект'
  | 'Окна'
  | 'Воспроизведение'
  | 'Курсор'
  | 'Правка'
  | 'События'
  | 'Дорожки'
  | 'Маркеры'
  | 'Вид'

export interface Command {
  id: string
  label: string
  group: CommandGroup
  keys: string[]
  run: () => void
  /** Повтор при удержании клавиши. */
  repeat?: boolean
  multicamOnly?: boolean
}

const st = () => useEditor.getState()
const selNest = () => st().doc.events.find((e) => st().selectedIds.includes(e.id) && e.nestId)
/** Следующий дубль события под курсором/выделенного (T / Shift+T). */
function nextTake(dir: 1 | -1) {
  const s = st()
  const e = s.doc.events.find((x) => s.selectedIds.includes(x.id) && (x.takes?.length ?? 0) > 1)
  if (!e) return
  const n = e.takes!.length
  const i = (((e.takeIndex ?? 0) + dir) % n + n) % n
  const tk = e.takes![i]
  E.updateEvents([e.id], (x) => ({ ...x, takeIndex: i, mediaId: tk.mediaId, offset: tk.offset + (x.start - tk.start), name: `Мультикамера: ${tk.name}` }), `Дубль ${i + 1}`)
}
function pitchChange(step:number){
  const s=st()
  const ids=new Set(E.expandGroups(s.selectedIds))
  const selected=s.doc.events.filter(e=>ids.has(e.id)&&e.kind==='audio')
  if(!selected.length){toast.info('Выделите аудиоклип или связанное с ним видео');return}
  const value=(p=0)=>step===0?0:Math.min(24,Math.max(-24,p+step))
  if(selected.every(e=>value(e.pitch)===(e.pitch??0)))return
  E.updateEvents(selected.map(e=>e.id),e=>({...e,pitch:value(e.pitch)}),'Высота звука')
}
const fr = () => 1 / st().project.fps

let jklRate = 0
function shuttle(dir: 1 | -1 | 0) {
  if (dir === 0) {
    jklRate = 0
    return player.pause()
  }
  if (!st().playing || Math.sign(jklRate) !== dir) jklRate = dir
  else jklRate = Math.max(-8, Math.min(8, jklRate * 2))
  player.setRate(jklRate)
}

function cursorMove(t: number, extend: boolean) {
  const s = st()
  const anchor = s.timeSel ? (Math.abs(s.timeSel.start - s.cursor) < 1e-6 ? s.timeSel.end : s.timeSel.start) : s.cursor
  E.setCursor(t)
  if (extend) E.setTimeSel(anchor, st().cursor)
}

const gridStep = () => {
  const pps = st().pxPerSec
  const steps = [1 / 30, 0.1, 0.5, 1, 2, 5, 10, 30, 60, 300]
  return steps.find((x) => x * pps >= 60) ?? 600
}

export const commands: Command[] = [
  // ---------------------------------------------------------------- проект
  { id: "project.new", label: "Новый проект…", group: "Проект", keys: ["mod+KeyN"], run: async () => {
    const { confirmDiscard } = await import("@/lib/dirty")
    if (await confirmDiscard("создать новый проект")) useEditor.setState({ startOpen: true, startCancelable: true })
  } },
  { id: 'project.open', label: 'Открыть проект…', group: 'Проект', keys: ['mod+KeyO'], run: () => void openProject() },
  { id: 'project.save', label: 'Сохранить проект', group: 'Проект', keys: ['mod+KeyS'], run: () => saveProject() },
  { id: 'project.saveAs', label: 'Сохранить как…', group: 'Проект', keys: ['mod+shift+KeyS'], run: () => saveProject(true) },
  {
    id: 'project.import',
    label: 'Импорт медиа…',
    group: 'Проект',
    keys: ['mod+KeyI'],
    run: () => void pickAndImport(),
  },
  { id: "project.exportWav", label: "Экспорт звука (WAV)…", group: "Проект", keys: [], run: () => void import("@/lib/exchange").then((m) => m.exportAudioWav()) },
  { id: "project.importSrt", label: "Импорт субтитров (SRT, WebVTT)…", group: "Проект", keys: [], run: () => void import("@/lib/exchange").then((m) => m.importSrt()) },
  { id:'project.exportVtt',label:'Экспорт субтитров (WebVTT)…',group:'Проект',keys:[],run:()=>void import('@/lib/exchange').then(m=>m.exportCaptions('vtt')) },
  { id: "project.exportSrt", label: "Экспорт субтитров (SRT)…", group: "Проект", keys: [], run: () => void import("@/lib/exchange").then((m) => m.exportSrt()) },
  { id: "project.render", label: "Рендер как…", group: "Проект", keys: ["mod+shift+KeyR"], run: () => useEditor.setState({ renderOpen: true, renderToTrack:false }) },
  { id:'project.renderToTrack',label:'Рендер на новую дорожку…',group:'Проект',keys:['mod+shift+KeyM'],run:()=>useEditor.setState({renderOpen:true,renderToTrack:true}) },
  {
    id: 'project.props',
    label: 'Свойства проекта…',
    group: 'Проект',
    keys: ['alt+Enter'],
    run: () => useEditor.setState({ propsOpen: true }),
  },

  // ---------------------------------------------------------------- окна
  { id: 'win.timeline', label: 'Фокус на таймлайн', group: 'Окна', keys: ['alt+Digit0'], run: () => useEditor.setState({ focusedArea: 'timeline' }) },
  { id: "win.trimmer", label: "Trimmer", group: "Окна", keys: ["alt+Digit2"], run: () => useEditor.setState({ dockTab: "trimmer" }) },
  { id: 'win.color', label: 'Цветокоррекция', group: 'Окна', keys: ['alt+KeyG'], run: () => void import('@/store/colorPage').then((m) => m.toggleColorPage()) },
  { id: 'win.shorts', label: 'Студия Shorts', group: 'Окна', keys: ['alt+KeyV'], run: () => void import('@/store/studio').then((m) => m.toggleStudio()) },
  { id: 'win.explorer', label: 'Проводник', group: 'Окна', keys: ['alt+Digit1'], run: () => useEditor.setState({ dockTab: 'explorer' }) },
  { id:'layout.default',label:'Монтаж',group:'Вид',keys:['mod+alt+Digit1'],run:()=>applyLayout('default') },
  { id:'layout.monitor',label:'Большой просмотр',group:'Вид',keys:['mod+alt+Digit2'],run:()=>applyLayout('monitor') },
  { id:'layout.timeline',label:'Расширенный таймлайн',group:'Вид',keys:['mod+alt+Digit3'],run:()=>applyLayout('timeline') },
  { id:'layout.mix',label:'Сведение звука',group:'Вид',keys:['mod+alt+Digit4'],run:()=>applyLayout('mix') },
  { id:'layout.manage',label:'Мои раскладки…',group:'Вид',keys:[],run:()=>applyLayout('manage') },
  ...slots.map(n=>({id:'layout.slot'+n,label:'Моя раскладка '+n,group:'Вид' as const,keys:['mod+alt+shift+Digit'+n],run:()=>applyLayout(`slot${n}`)})),
  { id:'layout.save',label:'Сохранить размеры панелей',group:'Вид',keys:[],run:()=>applyLayout('save') },
  { id:'layout.restore',label:'Восстановить мою раскладку',group:'Вид',keys:['mod+alt+Digit0'],run:()=>applyLayout('restore') },
  { id:'win.expand',label:'Развернуть предпросмотр',group:'Вид',keys:['F11'],run:()=>window.dispatchEvent(new CustomEvent('jc:expand-preview')) },
  { id:'win.mixer',label:'Микшерный пульт',group:'Окна',keys:['mod+alt+Digit5'],run:()=>useEditor.setState({dockTab:'mixer'}) },
  { id: 'win.media', label: 'Медиа проекта', group: 'Окна', keys: ['alt+Digit5'], run: () => useEditor.setState({ dockTab: 'media' }) },
  { id:'win.details',label:'Монтажный список',group:'Окна',keys:['mod+alt+Digit6'],run:()=>useEditor.setState({dockTab:'details'}) },
  { id: 'win.notes', label: 'Заметки проекта', group: 'Окна', keys: ['alt+Digit6'], run: () => useEditor.setState({ dockTab: 'notes' }) },
  { id: 'win.transitions', label: 'Переходы', group: 'Окна', keys: ['alt+Digit7'], run: () => useEditor.setState({ dockTab: 'transitions' }) },
  { id: 'win.fx', label: 'Видеоэффекты', group: 'Окна', keys: ['alt+Digit8'], run: () => useEditor.setState({ dockTab: 'fx' }) },
  { id: 'win.generators', label: 'Генераторы медиа', group: 'Окна', keys: ['alt+Digit9'], run: () => useEditor.setState({ dockTab: 'generators' }) },
  { id: "app.checkUpdates", label: "Проверить обновления…", group: "Окна", keys: [], run: () => useEditor.setState({ updateOpen: true }) },
  { id: 'win.history', label: 'История действий', group: 'Окна', keys: ['mod+shift+KeyH'], run: () => useEditor.setState({ historyOpen: !st().historyOpen }) },
  { id: 'help.shortcuts', label: 'Горячие клавиши', group: 'Окна', keys: ['F1', 'mod+Slash'], run: () => useEditor.setState({ shortcutsOpen: true }) },

  // ---------------------------------------------------------------- воспроизведение
  { id: 'play.toggle', label: 'Воспроизведение / стоп', group: 'Воспроизведение', keys: ['Space'], run: () => player.toggle() },
  { id: 'ev.autosubs', label: 'Автосубтитры по речи', group: 'События', keys: [], run: () => void import('@/lib/subtitles').then((m) => m.autoSubtitlesSelected()) },
  { id: 'ev.stabilize', label: 'Стабилизировать видео', group: 'События', keys: [], run: () => void import('@/lib/stabilize').then((m) => m.stabilizeSelected()) },
  { id: 'audio.loudness', label: 'Анализ громкости (LUFS)…', group: 'Воспроизведение', keys: [], run: () => void import('@/lib/audioTools').then((m) => m.analyzeLoudness()) },
  { id: 'audio.normalize', label: 'Нормализовать громкость событий', group: 'События', keys: [], run: () => void import('@/lib/audioTools').then((m) => m.normalizeSelected()) },
  { id: 'play.cache', label: 'Построить кэш превью (выделение или от курсора)', group: 'Воспроизведение', keys: ['shift+KeyB'], run: () => void import('@/lib/previewCache').then((m) => m.buildPreviewCache()) },
  { id: 'play.cacheClear', label: 'Очистить кэш превью', group: 'Воспроизведение', keys: [], run: () => void import('@/lib/previewCache').then((m) => m.clearPreviewCache()) },
  { id: 'app.clearProxies', label: 'Очистить кэш прокси на диске', group: 'Воспроизведение', keys: [], run: () => void import('@/lib/proxy').then((m) => m.clearProxyCache()) },
  { id: 'play.pause', label: 'Воспроизведение / пауза', group: 'Воспроизведение', keys: ['Enter', 'NumpadEnter'], run: () => player.togglePause() },
  { id: 'play.stop', label: 'Стоп', group: 'Воспроизведение', keys: ['Escape'], run: () => st().playing ? player.stop() : useEditor.setState({editTool:'normal'}) },
  { id: 'play.fromStart', label: 'Воспроизвести с начала', group: 'Воспроизведение', keys: ['shift+Space'], run: () => player.playFromStart() },
  { id: 'play.record', label: 'Запись голоса с микрофона', group: 'Воспроизведение', keys: ['mod+KeyR'], run: () => void import('@/lib/voice').then((m) => m.toggleRecording()) },
  { id: 'play.loop', label: 'Циклическое воспроизведение', group: 'Воспроизведение', keys: ['KeyQ'], run: () => useEditor.setState((s) => ({ loop: !s.loop })) },
  { id: 'play.j', label: 'Шаттл назад (J)', group: 'Воспроизведение', keys: ['KeyJ'], run: () => shuttle(-1) },
  { id: 'play.k', label: 'Шаттл стоп (K)', group: 'Воспроизведение', keys: ['KeyK'], run: () => shuttle(0) },
  { id: 'play.l', label: 'Шаттл вперёд (L)', group: 'Воспроизведение', keys: ['KeyL'], run: () => shuttle(1) },

  // ---------------------------------------------------------------- курсор
  { id: 'cur.prevFrame', label: 'Предыдущий кадр', group: 'Курсор', keys: ['alt+ArrowLeft', 'Comma'], repeat: true, run: () => E.setCursor(st().cursor - fr()) },
  { id: 'cur.nextFrame', label: 'Следующий кадр', group: 'Курсор', keys: ['alt+ArrowRight', 'Period'], repeat: true, run: () => E.setCursor(st().cursor + fr()) },
  { id: 'cur.left', label: 'Курсор влево', group: 'Курсор', keys: ['ArrowLeft'], repeat: true, run: () => E.setCursor(st().cursor - Math.max(fr(), 4 / st().pxPerSec)) },
  { id: 'cur.right', label: 'Курсор вправо', group: 'Курсор', keys: ['ArrowRight'], repeat: true, run: () => E.setCursor(st().cursor + Math.max(fr(), 4 / st().pxPerSec)) },
  { id: 'cur.selLeft', label: 'Расширить выделение влево', group: 'Курсор', keys: ['shift+ArrowLeft'], repeat: true, run: () => cursorMove(st().cursor - fr(), true) },
  { id: 'cur.selRight', label: 'Расширить выделение вправо', group: 'Курсор', keys: ['shift+ArrowRight'], repeat: true, run: () => cursorMove(st().cursor + fr(), true) },
  { id: 'cur.prevMarker', label: 'К предыдущему маркеру', group: 'Курсор', keys: ['mod+ArrowLeft'], run: () => E.jumpMarker(-1) },
  { id: 'cur.nextMarker', label: 'К следующему маркеру', group: 'Курсор', keys: ['mod+ArrowRight'], run: () => E.jumpMarker(1) },
  { id: 'cur.prevEdit', label: 'К предыдущей точке монтажа', group: 'Курсор', keys: ['mod+alt+ArrowLeft'], run: () => E.jumpEditPoint(-1) },
  { id: 'cur.nextEdit', label: 'К следующей точке монтажа', group: 'Курсор', keys: ['mod+alt+ArrowRight'], run: () => E.jumpEditPoint(1) },
  { id: 'cur.pageLeft', label: 'Назад на шаг сетки', group: 'Курсор', keys: ['PageUp'], repeat: true, run: () => E.setCursor(st().cursor - gridStep()) },
  { id: 'cur.pageRight', label: 'Вперёд на шаг сетки', group: 'Курсор', keys: ['PageDown'], repeat: true, run: () => E.setCursor(st().cursor + gridStep()) },
  { id: 'cur.selStart', label: 'К началу выделения', group: 'Курсор', keys: ['Home'], run: () => E.setCursor(st().timeSel?.start ?? 0) },
  { id: 'cur.selEnd', label: 'К концу выделения', group: 'Курсор', keys: ['End'], run: () => E.setCursor(st().timeSel?.end ?? E.projectEnd()) },
  { id: 'cur.start', label: 'В начало проекта', group: 'Курсор', keys: ['mod+Home', 'KeyW'], run: () => E.setCursor(0) },
  { id: 'cur.end', label: 'В конец проекта', group: 'Курсор', keys: ['mod+End'], run: () => E.setCursor(E.projectEnd()) },
  { id: 'cur.goto', label: 'Перейти к…', group: 'Курсор', keys: ['mod+KeyG'], run: () => useEditor.setState({ gotoOpen: true }) },
  {
    id: 'cur.in',
    label: 'Точка входа (In)',
    group: 'Курсор',
    keys: ['KeyI'],
    run: () => {
      const s = st()
      E.setTimeSel(s.cursor, s.timeSel && s.timeSel.end > s.cursor ? s.timeSel.end : E.projectEnd())
    },
  },
  {
    id: 'cur.out',
    label: 'Точка выхода (Out)',
    group: 'Курсор',
    keys: ['KeyO'],
    run: () => {
      const s = st()
      E.setTimeSel(s.timeSel && s.timeSel.start < s.cursor ? s.timeSel.start : 0, s.cursor)
    },
  },
  {
    id: 'cur.loopSel',
    label: 'Выделить цикл / регион под курсором',
    group: 'Курсор',
    keys: ['shift+KeyQ'],
    run: () => {
      const s = st()
      const r = s.doc.regions.find((x) => s.cursor >= x.start && s.cursor <= x.end)
      if (r) E.setTimeSel(r.start, r.end)
      else useEditor.setState({ loop: true })
    },
  },

  // ---------------------------------------------------------------- правка
  { id: 'edit.undo', label: 'Отменить', group: 'Правка', keys: ['mod+KeyZ', 'alt+Backspace'], repeat: true, run: E.undo },
  { id: 'edit.redo', label: 'Повторить', group: 'Правка', keys: ['mod+shift+KeyZ', 'mod+KeyY'], repeat: true, run: E.redo },
  { id: 'edit.cut', label: 'Вырезать', group: 'Правка', keys: ['mod+KeyX', 'shift+Delete'], run: () => E.copySelection(true) },
  { id: 'edit.copy', label: 'Копировать', group: 'Правка', keys: ['mod+KeyC'], run: () => E.copySelection() },
  { id:'edit.attributes',label:'Вставить атрибуты…',group:'Правка',keys:['mod+shift+KeyV'],run:()=>{
    if(!st().clipboard||!st().selectedIds.length){toast.info('Скопируйте клип и выделите другие клипы для вставки атрибутов');return}
    useEditor.setState({pasteOptionsOpen:true})
  }},
  { id: 'edit.paste', label: 'Вставить', group: 'Правка', keys: ['mod+KeyV'], run: E.paste },
  { id: 'edit.delete', label: 'Удалить', group: 'Правка', keys: ['Delete', 'Backspace'], run: E.deleteSelection },
  { id: 'edit.selectAll', label: 'Выделить всё', group: 'Правка', keys: ['mod+KeyA'], run: E.selectAll },
  { id: 'edit.deselect', label: 'Снять выделение', group: 'Правка', keys: ['mod+shift+KeyA'], run: E.deselectAll },
  { id: 'edit.trimSel', label: 'Обрезать по выделению', group: 'Правка', keys: ['mod+KeyT'], run: E.trimToSelection },

  // ---------------------------------------------------------------- события
  {
    id: "ev.props",
    label: "Свойства события…",
    group: "События",
    keys: ["F2"],
    run: () => {
      const id = st().selectedIds[0]
      if (id) useEditor.setState({ eventPropsId: id })
    },
  },
  { id:'edit.tool', label:'Следующий инструмент редактирования', group:'Правка', keys:['KeyD'], run:()=>useEditor.setState({ editTool:cycleEditTool(st().editTool) }) },
  { id:'edit.prevTool', label:'Предыдущий инструмент редактирования', group:'Правка', keys:['shift+KeyD'], run:()=>useEditor.setState({ editTool:cycleEditTool(st().editTool,-1) }) },
  { id:'view.fitRange', label:'Масштаб по выделению', group:'Вид', keys:['mod+alt+KeyZ'], run:()=>window.dispatchEvent(new CustomEvent('jc:zoom-selection')) },
  { id:'ev.sceneCuts',label:'Разрезать по смене сцен',group:'События',keys:[],run:()=>void import('@/lib/scenes').then(m=>m.detectScenes('split')) },
  { id:'ev.sceneMarks',label:'Расставить маркеры сцен',group:'События',keys:[],run:()=>void import('@/lib/scenes').then(m=>m.detectScenes('markers')) },
  { id:'ev.closeFade',label:'Вырезать с коротким наплывом',group:'События',keys:['alt+KeyS'],run:()=>void import('@/lib/scenes').then(m=>m.closeGapWithFade()) },
  { id:'audio.pitchUp',label:'Повысить тон на полутон',group:'События',keys:['Equal'],run:()=>pitchChange(1) },
  { id:'audio.pitchDown',label:'Понизить тон на полутон',group:'События',keys:['Minus'],run:()=>pitchChange(-1) },
  { id:'audio.pitchReset',label:'Сбросить высоту звука',group:'События',keys:['alt+Equal'],run:()=>pitchChange(0) },
  { id: 'ev.split', label: 'Разрезать в позиции курсора', group: 'События', keys: ['KeyS'], run: () => E.splitAt() },
  { id: 'ev.trimStart', label: 'Обрезать начало по курсору', group: 'События', keys: ['alt+BracketLeft'], run: () => E.trimToCursor('start') },
  { id: 'ev.trimEnd', label: 'Обрезать конец по курсору', group: 'События', keys: ['alt+BracketRight'], run: () => E.trimToCursor('end') },
  { id: 'ev.nudgeL', label: 'Сдвинуть на кадр влево', group: 'События', keys: ['Numpad1'], repeat: true, run: () => E.nudgeSelected(-fr()) },
  { id: 'ev.nudgeR', label: 'Сдвинуть на кадр вправо', group: 'События', keys: ['Numpad3'], repeat: true, run: () => E.nudgeSelected(fr()) },
  { id: 'ev.up', label: 'На дорожку выше', group: 'События', keys: ['Numpad8'], run: () => E.moveSelectedTrack(-1) },
  { id: 'ev.down', label: 'На дорожку ниже', group: 'События', keys: ['Numpad2'], run: () => E.moveSelectedTrack(1) },
  { id: 'ev.group', label: 'Сгруппировать', group: 'События', keys: ['KeyG'], run: E.groupSelected },
  { id: 'ev.nest', label: 'Свернуть во вложенный таймлайн', group: 'События', keys: ['alt+KeyC'], run: () => { if (!E.nestSelected()) toast.info('Выделите события для вложенного таймлайна') } },
  { id: 'ev.enterNest', label: 'Открыть вложенный таймлайн', group: 'События', keys: ['alt+KeyN'], run: () => { const e = selNest(); if (e) E.enterNest(e.id) } },
  { id: 'ev.exitNest', label: 'Назад из вложенного таймлайна', group: 'События', keys: ['alt+KeyP'], run: E.exitNest },
  { id: 'ev.expandNest', label: 'Развернуть вложенный таймлайн', group: 'События', keys: [], run: () => { const e = selNest(); if (e) E.expandNest(e.id) } },
  { id: 'ev.nextTake', label: 'Следующий дубль / ракурс', group: 'События', keys: ['KeyT'], run: () => nextTake(1) },
  { id: 'ev.prevTake', label: 'Предыдущий дубль / ракурс', group: 'События', keys: ['shift+KeyT'], run: () => nextTake(-1) },
  { id: 'mc.sync', label: 'Синхронизировать по звуку', group: 'События', keys: [], run: () => {
      const r = E.syncByAudio()
      if (!r.moved) toast.info('Выделите 2+ события из разных файлов со звуком')
      else toast.success(`Синхронизировано по звуку: ${r.moved} соб.`, { description: `Совпадение: ${r.scores.map((x) => Math.round(x * 100) + ' %').join(', ')}` })
    } },
  { id: 'mc.create', label: 'Создать мультикамеру из выделенного', group: 'События', keys: [], run: () => { if (!E.createMulticam()) toast.info('Выделите 2+ видеособытия (ракурса) на разных дорожках') } },
  { id: 'mc.mode', label: 'Режим мультикамеры', group: 'События', keys: ['mod+shift+KeyD'], run: () => useEditor.setState({ multicamMode: !st().multicamMode }) },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
    id: `mc.take${n}`,
    multicamOnly: true,
    label: `Ракурс ${n} в режиме мультикамеры`,
    group: 'События' as const,
    keys: [`Digit${n}`],
    run: () => {
      if (st().multicamMode) E.multicamSwitch(n - 1)
    },
  })),
  { id: 'ev.ungroup', label: 'Разгруппировать', group: 'События', keys: ['KeyU'], run: E.ungroupSelected },
  { id: 'ev.selGroup', label: 'Выделить всю группу', group: 'События', keys: ['shift+KeyG'], run: E.selectGroup },
  {
    id: 'ev.ignoreGroup',
    label: 'Игнорировать группировку',
    group: 'События',
    keys: ['mod+shift+KeyU'],
    run: () => useEditor.setState((s) => ({ ignoreGrouping: !s.ignoreGrouping })),
  },

  // ---------------------------------------------------------------- дорожки
  { id: 'tr.audio', label: 'Вставить аудиодорожку', group: 'Дорожки', keys: ['alt+shift+KeyA'], run: () => E.insertTrack('audio') },
  { id: 'tr.adjustment', label: 'Корректирующий слой', group: 'Дорожки', keys: [], run: () => E.insertAdjustment() },
  { id: 'tr.video', label: 'Вставить видеодорожку', group: 'Дорожки', keys: ['alt+shift+KeyV'], run: () => E.insertTrack('video') },
  { id: 'tr.mute', label: 'Заглушить дорожку', group: 'Дорожки', keys: ['KeyZ'], run: () => E.toggleTrackFlag('mute') },
  { id: 'tr.muteEx', label: 'Заглушить только эту дорожку', group: 'Дорожки', keys: ['shift+KeyZ'], run: () => E.toggleTrackFlag('mute', true) },
  { id: 'tr.solo', label: 'Соло дорожки', group: 'Дорожки', keys: ['KeyX'], run: () => E.toggleTrackFlag('solo') },
  { id: 'tr.soloEx', label: 'Соло только этой дорожки', group: 'Дорожки', keys: ['shift+KeyX'], run: () => E.toggleTrackFlag('solo', true) },
  { id: 'tr.snap', label: 'Привязка вкл/выкл', group: 'Дорожки', keys: ['F8'], run: () => useEditor.setState((s) => ({ snap: !s.snap })) },
  { id: 'tr.quantize', label: 'Квантовать по кадрам', group: 'Дорожки', keys: ['alt+F8'], run: () => useEditor.setState((s) => ({ quantizeFrames: !s.quantizeFrames })) },
  { id: 'tr.ripple', label: 'Режим автосдвига (Auto Ripple)', group: 'Дорожки', keys: ['mod+KeyL'], run: () => useEditor.setState((s) => ({ autoRipple: !s.autoRipple })) },
  { id: 'tr.xfade', label: 'Автоматические кроссфейды', group: 'Дорожки', keys: ['mod+shift+KeyX'], run: () => useEditor.setState((s) => ({ autoCrossfade: !s.autoCrossfade })) },
  { id: 'tr.taller', label: 'Увеличить высоту дорожек', group: 'Дорожки', keys: ['mod+shift+ArrowUp'], repeat: true, run: () => E.setAllTrackHeights(12) },
  { id: 'tr.shorter', label: 'Уменьшить высоту дорожек', group: 'Дорожки', keys: ['mod+shift+ArrowDown'], repeat: true, run: () => E.setAllTrackHeights(-12) },
  { id: 'tr.resetHeight', label: 'Стандартная высота дорожек', group: 'Дорожки', keys: ['alt+Backquote'], run: () => E.setAllTrackHeights('reset') },

  { id: 'env.level', label: 'Огибающая громкости / уровня дорожки', group: 'Дорожки', keys: ['KeyV'], run: () => E.toggleEnvelope('levelEnv') },
  { id: 'env.levelRemove', label: 'Удалить огибающую громкости', group: 'Дорожки', keys: ['shift+KeyV'], run: () => E.toggleEnvelope('levelEnv', true) },
  { id: 'env.pan', label: 'Огибающая панорамы дорожки', group: 'Дорожки', keys: ['KeyP'], run: () => E.toggleEnvelope('panEnv') },
  { id: 'env.panRemove', label: 'Удалить огибающую панорамы', group: 'Дорожки', keys: ['shift+KeyP'], run: () => E.toggleEnvelope('panEnv', true) },
  { id: 'env.show', label: 'Показать / скрыть огибающие', group: 'Дорожки', keys: ['mod+shift+KeyE'], run: () => useEditor.setState((s) => ({ showEnvelopes: !s.showEnvelopes })) },
  {
    id: 'tr.motion',
    label: 'Движение дорожки (Track Motion)…',
    group: 'Дорожки',
    keys: [],
    run: () => {
      const s = st()
      const t = s.doc.tracks.find((x) => x.id === s.selectedTrackId && x.kind === 'video')
      if (t) useEditor.setState({ motionTarget: { kind: 'track', id: t.id } })
    },
  },
  {
    id: 'ev.panCrop',
    label: 'Панорама / обрезка события (Pan/Crop)…',
    group: 'События',
    keys: [],
    run: () => {
      const s = st()
      const e = s.doc.events.find((x) => s.selectedIds.includes(x.id) && x.kind === 'video')
      if (e) useEditor.setState({ motionTarget: { kind: 'event', id: e.id } })
    },
  },

  { id: 'tr.postRipple', label: 'Post-edit ripple затронутых дорожек', group: 'Дорожки', keys: ['KeyF'], run: () => E.postEditRipple('tracks') },
  { id: 'tr.postRippleMarkers', label: 'Post-edit ripple с маркерами и регионами', group: 'Дорожки', keys: ['mod+KeyF'], run: () => E.postEditRipple('markers') },
  { id: 'tr.postRippleAll', label: 'Post-edit ripple всех дорожек', group: 'Дорожки', keys: ['mod+shift+KeyF'], run: () => E.postEditRipple('all') },

  // ---------------------------------------------------------------- маркеры
  { id: 'mk.marker', label: 'Вставить маркер', group: 'Маркеры', keys: ['KeyM'], run: E.insertMarker },
  { id: 'mk.region', label: 'Вставить регион', group: 'Маркеры', keys: ['KeyR'], run: E.insertRegion },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map(
    (n): Command => ({
      id: `mk.goto${n}`,
      label: `К маркеру ${n}`,
      group: 'Маркеры',
      keys: [`Digit${n}`],
      run: () => E.gotoMarkerIndex(n),
    }),
  ),

  // ---------------------------------------------------------------- вид
  { id: 'view.zoomIn', label: 'Увеличить масштаб', group: 'Вид', keys: ['ArrowUp'], repeat: true, run: () => E.zoom(1.25) },
  { id: 'view.zoomOut', label: 'Уменьшить масштаб', group: 'Вид', keys: ['ArrowDown'], repeat: true, run: () => E.zoom(0.8) },
  { id: 'view.zoomInBig', label: 'Сильно увеличить масштаб', group: 'Вид', keys: ['mod+ArrowUp'], run: () => E.zoom(3) },
  {
    id: 'view.zoomOutBig',
    label: 'Сильно уменьшить / весь проект',
    group: 'Вид',
    keys: ['mod+ArrowDown'],
    run: () => window.dispatchEvent(new CustomEvent('jc:zoom-fit')),
  },
  { id: 'view.center', label: 'Центрировать по курсору', group: 'Вид', keys: ['Backslash'], run: () => window.dispatchEvent(new CustomEvent('jc:center')) },
]

// ---------------------------------------------------------------- сопоставление

export function eventToCombo(e: KeyboardEvent) {
  const mod = isMac ? e.metaKey : e.ctrlKey
  const parts: string[] = []
  if (mod) parts.push('mod')
  if (isMac && e.ctrlKey) parts.push('ctrl')
  if (e.altKey) parts.push('alt')
  if (e.shiftKey) parts.push('shift')
  parts.push(e.code)
  return parts.join('+')
}

export type ShortcutOverrides=Record<string,string[]>
// Эти клавиши обрабатывает главное меню macOS, даже когда WebView не в фокусе.
const nativeKeys=new Set([
  'mod+KeyN','mod+KeyO','mod+KeyS','mod+shift+KeyS','mod+KeyI','mod+shift+KeyR','alt+Enter','F1',
  'mod+KeyZ','mod+shift+KeyZ','mod+KeyX','mod+KeyC','mod+KeyV','mod+KeyA',
])
const systemKeys=new Set(['mod+KeyQ','mod+shift+KeyQ','mod+KeyM','mod+KeyW','mod+KeyH','mod+alt+KeyH','mod+Space','mod+Tab','mod+alt+Escape','mod+Backquote'])
export function fixedShortcut(combo:string) {
  return nativeKeys.has(combo)||systemKeys.has(combo)
}
export function validShortcut(combo:string) {
  if(typeof combo!=='string'||combo.length>55||systemKeys.has(combo))return false
  const code=combo.split('+').at(-1)!
  return /^(mod\+)?(ctrl\+)?(alt\+)?(shift\+)?[A-Za-z][A-Za-z0-9]*$/.test(combo)
    && !/^(Meta|Alt|Control|Shift|Fn|CapsLock|Unidentified)/.test(code)
}
export function buildShortcuts(overrides:ShortcutOverrides={}){
  const index=new Map<string,Command>()
  const multicam=new Map<string,Command>()
  const keys=new Map<string,string[]>()
  function set(c:Command,combo:string){
    if(!validShortcut(combo))return
    const map=c.multicamOnly?multicam:index
    if(map.has(combo))return
    // В режиме мультикамеры цифры переключают ракурсы вместо перехода к маркеру.
    const other=c.multicamOnly?index:multicam
    if(other.has(combo) && !((c.multicamOnly?other.get(combo):c)?.id.startsWith('mk.goto') && /^Digit[1-9]$/.test(combo)))return
    keys.get(c.id)!.push(combo)
    map.set(combo,c)
  }
  for(const c of commands) {
    keys.set(c.id,[])
    for(const k of c.keys)if(nativeKeys.has(k))set(c,k)
  }
  for(const c of commands) {
    const list=overrides?.[c.id]
    for(const k of Array.isArray(list)?list:c.keys)set(c,k)
  }
  return {index,keys,multicam}
}
const listeners=new Set<()=>void>()
const subscribe=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}}
export function useShortcutChanges(){
  return useSyncExternalStore(subscribe,()=>getSetting('shortcuts'))
}
let previous:ShortcutOverrides|undefined
let current=buildShortcuts()
function active(){
  const data=getSetting('shortcuts')
  if(previous!==data){current=buildShortcuts(data);previous=data}
  return current
}
export function saveShortcuts(data:ShortcutOverrides){
  setSetting('shortcuts',data)
  listeners.forEach(fn=>fn())
}
export function findCommand(e: KeyboardEvent) {
  const combo=eventToCombo(e)
  const map=active()
  return (st().multicamMode && map.multicam.get(combo))||map.index.get(combo)
}

export const commandById = (id: string) => commands.find((c) => c.id === id)!

const CODE_LABELS: Record<string, string> = {
  Space: 'Пробел',
  Enter: '↩',
  NumpadEnter: 'Num ↩',
  Escape: 'Esc',
  Backspace: '⌫',
  Delete: isMac ? '⌦' : 'Del',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Home: 'Home',
  End: 'End',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Equal: '=',
  Minus: '-',
}

export function formatCombo(combo: string) {
  return combo
    .split('+')
    .map((p) => {
      if (p === 'mod') return isMac ? '⌘' : 'Ctrl'
      if (p === 'alt') return isMac ? '⌥' : 'Alt'
      if (p === 'shift') return isMac ? '⇧' : 'Shift'
      if (p === 'ctrl') return '⌃'
      if (CODE_LABELS[p]) return CODE_LABELS[p]
      if (p.startsWith('Key')) return p.slice(3)
      if (p.startsWith('Digit')) return p.slice(5)
      if (p.startsWith('Numpad')) return 'Num ' + p.slice(6)
      return p
    })
    .join(isMac ? '' : '+')
}

export const shortcutOf = (id: string) => {
  const key=active().keys.get(id)?.[0]
  return key ? formatCombo(key) : ''
}
