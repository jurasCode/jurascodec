import { useShortcutChanges } from '@/lib/hotkeys'
import {
  Menubar,
  MenubarCheckboxItem,
  MenubarContent,
  MenubarItem,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from '@/components/ui/menubar'
import { useState } from 'react'
import { commandById, shortcutOf } from '@/lib/hotkeys'
import { getSetting, setSetting } from '@/lib/settings'
import { useEditor } from '@/store/editor'
import { placeGenerator } from '@/store/editor'
import type { EditorState } from '@/store/editor'

function Item({ cmd, label, disabled }: { cmd: string; label?: string; disabled?: boolean }) {
  const c = commandById(cmd)
  return (
    <MenubarItem disabled={disabled} onSelect={() => c.run()}>
      {label ?? c.label}
      <MenubarShortcut>{shortcutOf(cmd)}</MenubarShortcut>
    </MenubarItem>
  )
}

type Flag = 'snap' | 'autoRipple' | 'ignoreGrouping' | 'autoCrossfade' | 'quantizeFrames' | 'loop' | 'wheelZoom' | 'overlays' | 'useProxies'

function Check({ flag, label, cmd }: { flag: Flag; label: string; cmd?: string }) {
  const v = useEditor((s: EditorState) => s[flag])
  return (
    <MenubarCheckboxItem checked={v} onCheckedChange={(c) => useEditor.setState({ [flag]: !!c })}>
      {label}
      {cmd && <MenubarShortcut>{shortcutOf(cmd)}</MenubarShortcut>}
    </MenubarCheckboxItem>
  )
}

/** Параметры → Автосохранение в файл проекта: выкл / 1 / 5 / 10 / 15 минут. */
const PROXY_MODES = { auto: 'Для видео больше 1080p', always: 'Для всех видео', never: 'Только вручную' } as const

function GpuItem() {
  const [on, setOn] = useState(() => getSetting('gpuPreview'))
  return (
    <MenubarCheckboxItem
      checked={on}
      onCheckedChange={(v) => {
        setOn(v)
        setSetting('gpuPreview', v)
        void import('@/engine/player').then(({ player }) => player.requestRender())
      }}
    >
      Эффекты превью на видеокарте
    </MenubarCheckboxItem>
  )
}

function ProxyMenu() {
  const [mode, setMode] = useState(() => getSetting('proxyMode'))
  return (
    <MenubarSub>
      <MenubarSubTrigger>Создавать прокси: {PROXY_MODES[mode].toLowerCase()}</MenubarSubTrigger>
      <MenubarSubContent>
        <MenubarRadioGroup
          value={mode}
          onValueChange={(v) => {
            const m = v as keyof typeof PROXY_MODES
            setMode(m)
            setSetting('proxyMode', m)
            // новый режим применяется и к уже добавленному видео
            void import('@/lib/proxy').then(({ makeProxy, wantsProxy }) => {
              for (const x of useEditor.getState().media) if (wantsProxy(x, m)) makeProxy(x.id)
            })
          }}
        >
          {(Object.keys(PROXY_MODES) as (keyof typeof PROXY_MODES)[]).map((k) => (
            <MenubarRadioItem key={k} value={k}>
              {PROXY_MODES[k]}
            </MenubarRadioItem>
          ))}
        </MenubarRadioGroup>
        <MenubarSeparator />
        <MenubarItem disabled>Прокси 960×540 — только для превью, рендер из оригинала</MenubarItem>
      </MenubarSubContent>
    </MenubarSub>
  )
}

function AutosaveMenu() {
  const [min, setMin] = useState(() => getSetting('fileAutosaveMinutes'))
  return (
    <MenubarSub>
      <MenubarSubTrigger>Автосохранение в файл: {min ? `${min} мин` : 'выкл'}</MenubarSubTrigger>
      <MenubarSubContent>
        <MenubarRadioGroup
          value={String(min)}
          onValueChange={(v) => {
            setMin(+v)
            setSetting('fileAutosaveMinutes', +v)
          }}
        >
          {[0, 1, 5, 10, 15].map((m) => (
            <MenubarRadioItem key={m} value={String(m)}>
              {m ? `Каждые ${m} мин` : 'Выключено'}
            </MenubarRadioItem>
          ))}
        </MenubarRadioGroup>
        <MenubarSeparator />
        <MenubarItem disabled>Резервных копий при сохранении: 2</MenubarItem>
      </MenubarSubContent>
    </MenubarSub>
  )
}

export function AppMenuBar() {
  useShortcutChanges()
  const canUndo = useEditor((s) => s.past.length > 0)
  const canRedo = useEditor((s) => s.future.length > 0)
  const undoLabel = useEditor((s) => s.past[s.past.length - 1]?.label)
  const cursor = useEditor((s) => s.cursor)

  return (
    <Menubar className="h-7 rounded-none border-0 border-b bg-card px-1 shadow-none">
      <MenubarMenu>
        <MenubarTrigger className="px-2 py-0.5 text-xs">Файл</MenubarTrigger>
        <MenubarContent>
          <Item cmd="project.new" />
          <Item cmd="project.open" />
          <MenubarSeparator />
          <Item cmd="project.save" />
          <Item cmd="project.saveAs" />
          <MenubarSeparator />
          <Item cmd="project.import" />
          <Item cmd="project.render" />
          <Item cmd="project.renderToTrack" />
          <Item cmd="project.exportWav" />
          <Item cmd="project.importSrt" />
          <Item cmd="project.exportSrt" />
          <Item cmd="project.exportVtt"/>
          <MenubarSeparator />
          <Item cmd="project.props" />
        </MenubarContent>
      </MenubarMenu>

      <MenubarMenu>
        <MenubarTrigger className="px-2 py-0.5 text-xs">Правка</MenubarTrigger>
        <MenubarContent>
          <Item cmd="edit.undo" label={undoLabel ? `Отменить: ${undoLabel}` : 'Отменить'} disabled={!canUndo} />
          <Item cmd="edit.redo" disabled={!canRedo} />
          <Item cmd="win.history" />
          <MenubarSeparator />
          <Item cmd="edit.cut" />
          <Item cmd="edit.copy" />
          <Item cmd="edit.paste" />
          <Item cmd="edit.attributes"/>
          <Item cmd="edit.delete" />
          <MenubarSeparator />
          <Item cmd="ev.props" />
          <Item cmd="ev.split" />
          <Item cmd="ev.closeFade" />
          <Item cmd="edit.trimSel" />
          <Item cmd="ev.trimStart" />
          <Item cmd="ev.trimEnd" />
          <MenubarSeparator />
          <MenubarSub>
            <MenubarSubTrigger>Группа</MenubarSubTrigger>
            <MenubarSubContent>
              <Item cmd="ev.group" />
              <Item cmd="ev.ungroup" />
              <Item cmd="ev.selGroup" />
            </MenubarSubContent>
          </MenubarSub>
          <MenubarSub>
            <MenubarSubTrigger>Выделение</MenubarSubTrigger>
            <MenubarSubContent>
              <Item cmd="edit.selectAll" />
              <Item cmd="edit.deselect" />
              <Item cmd="cur.in" />
              <Item cmd="cur.out" />
            </MenubarSubContent>
          </MenubarSub>
          <MenubarSub>
            <MenubarSubTrigger>Навигация</MenubarSubTrigger>
            <MenubarSubContent>
              <Item cmd="cur.goto" />
              <Item cmd="cur.start" />
              <Item cmd="cur.end" />
              <Item cmd="cur.prevMarker" />
              <Item cmd="cur.nextMarker" />
              <Item cmd="cur.prevEdit" />
              <Item cmd="cur.nextEdit" />
            </MenubarSubContent>
          </MenubarSub>
        </MenubarContent>
      </MenubarMenu>

      <MenubarMenu>
        <MenubarTrigger className="px-2 py-0.5 text-xs">Вид</MenubarTrigger>
        <MenubarContent>
          <MenubarSub>
            <MenubarSubTrigger>Расположение панелей</MenubarSubTrigger>
            <MenubarSubContent>
              <Item cmd="layout.default" />
              <Item cmd="layout.monitor" />
              <Item cmd="layout.timeline" />
              <Item cmd="layout.mix" />
              <MenubarSeparator/>
              <Item cmd="layout.save" />
              <Item cmd="layout.restore" />
              <Item cmd="layout.manage" />
            </MenubarSubContent>
          </MenubarSub>
          <Item cmd="win.expand" />
          <MenubarSeparator />
          <Item cmd="win.trimmer" />
          <Item cmd="win.color" />
          <Item cmd="win.shorts" />
          <Item cmd="win.explorer" />
          <Item cmd="win.media" />
          <Item cmd="win.mixer" />
          <Item cmd="win.details" />
          <Item cmd="win.notes" />
          <Item cmd="win.transitions" />
          <Item cmd="win.fx" />
          <Item cmd="win.generators" />
          <MenubarSeparator />
          <Item cmd="view.zoomIn" />
          <Item cmd="view.zoomOut" />
          <Item cmd="view.zoomOutBig" label="Весь проект" />
          <Item cmd="view.center" />
          <MenubarSeparator />
          <Item cmd="tr.taller" />
          <Item cmd="tr.shorter" />
          <Item cmd="tr.resetHeight" />
          <MenubarSeparator />
          <Check flag="overlays" label="Сетка и безопасные зоны в превью" />
          <Check flag="useProxies" label="Превью по прокси (лёгкие копии видео)" />
        </MenubarContent>
      </MenubarMenu>

      <MenubarMenu>
        <MenubarTrigger className="px-2 py-0.5 text-xs">Вставка</MenubarTrigger>
        <MenubarContent>
          <Item cmd="tr.audio" />
          <Item cmd="tr.video" />
          <Item cmd="tr.adjustment" />
          <MenubarSeparator />
          <Item cmd="mk.marker" />
          <Item cmd="mk.region" />
          <MenubarSeparator />
          <MenubarItem
            onSelect={() =>
              placeGenerator({ type: 'text', color: '#ffffff', color2: '#000000', text: 'Заголовок' }, 'Текст', cursor)
            }
          >
            Текст в позиции курсора
          </MenubarItem>
          <MenubarItem
            onSelect={() => placeGenerator({ type: 'solid', color: '#000000', color2: '#000000', text: '' }, 'Сплошной цвет', cursor)}
          >
            Сплошной цвет
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>

      <MenubarMenu>
        <MenubarTrigger className="px-2 py-0.5 text-xs">Инструменты</MenubarTrigger>
        <MenubarContent>
          <Item cmd="play.toggle" />
          <Item cmd="play.record" />
          <Item cmd="play.fromStart" />
          <Item cmd="play.loop" />
          <Item cmd="play.cache" />
          <Item cmd="play.cacheClear" />
          <Item cmd="app.clearProxies" />
          <MenubarSeparator />
          <Item cmd="tr.mute" />
          <Item cmd="tr.solo" />
          <MenubarSeparator />
          <Item cmd="ev.panCrop" />
          <Item cmd="tr.motion" />
          <MenubarSeparator />
          <Item cmd="env.level" />
          <Item cmd="env.pan" />
          <Item cmd="env.show" />
          <MenubarSeparator />
          <Item cmd="audio.normalize" />
          <Item cmd="audio.loudness" />
          <MenubarSeparator />
          <Item cmd="ev.nest" />
          <Item cmd="ev.enterNest" />
          <Item cmd="ev.exitNest" />
          <Item cmd="ev.expandNest" />
          <MenubarSeparator />
          <Item cmd="mc.sync" />
          <Item cmd="mc.create" />
          <Item cmd="mc.mode" />
          <MenubarSeparator />
          <Item cmd="ev.stabilize" />
          <Item cmd="ev.sceneCuts" />
          <Item cmd="ev.sceneMarks" />
          <Item cmd="ev.autosubs" />
        </MenubarContent>
      </MenubarMenu>

      <MenubarMenu>
        <MenubarTrigger className="px-2 py-0.5 text-xs">Параметры</MenubarTrigger>
        <MenubarContent>
          <Check flag="snap" label="Привязка" cmd="tr.snap" />
          <Check flag="quantizeFrames" label="Квантовать по кадрам" cmd="tr.quantize" />
          <Check flag="autoRipple" label="Автосдвиг (Auto Ripple)" cmd="tr.ripple" />
          <Check flag="autoCrossfade" label="Автоматические кроссфейды" cmd="tr.xfade" />
          <Check flag="ignoreGrouping" label="Игнорировать группировку" cmd="ev.ignoreGroup" />
          <Check flag="loop" label="Циклическое воспроизведение" cmd="play.loop" />
          <MenubarSeparator />
          <Check flag="wheelZoom" label="Колесо мыши масштабирует таймлайн" />
          <MenubarSeparator />
          <AutosaveMenu />
          <ProxyMenu />
          <GpuItem />
        </MenubarContent>
      </MenubarMenu>

      <MenubarMenu>
        <MenubarTrigger className="px-2 py-0.5 text-xs">Справка</MenubarTrigger>
        <MenubarContent>
          <Item cmd="help.shortcuts" />
          <Item cmd="app.checkUpdates" />
          <MenubarSeparator />
          <MenubarItem onSelect={() => useEditor.setState({ aboutOpen: true })}>О программе JurasCodec</MenubarItem>
        </MenubarContent>
      </MenubarMenu>
    </Menubar>
  )
}
