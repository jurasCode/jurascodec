import { channelNames } from '@/engine/eventAudio'
import type { ChannelMode } from '@/store/types'
import { useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { effectiveFades } from '@/lib/fades'
import { trackEvents } from '@/lib/trackEvents'
import { TRANSITIONS } from '@/lib/dnd'
import { formatTimecode, parseTimecode } from '@/lib/time'
import { sourceLimit, srcSpan, updateEvents, useEditor } from '@/store/editor'
import type { TLEvent, TransitionType } from '@/store/types'

/** Свойства события (F2): имя, положение, длительность, смещение в исходнике, уровень, фейды. */
export function EventPropsDialog() {
  const e = useEditor((s) => s.doc.events.find((x) => x.id === s.eventPropsId))
  if (!e) return null
  // key — форма создаётся заново для каждого события, значения берутся при монтировании
  return <EventPropsForm key={e.id} e={e} />
}

function EventPropsForm({ e }: { e: TLEvent }) {
  const id = e.id
  const fps = useEditor((s) => s.project.fps)
  const [initial] = useState(() => {
    const s = useEditor.getState()
    return effectiveFades(e,trackEvents(s.doc.events,e.trackId),s.autoCrossfade)
  })
  const [f, setF] = useState(() => ({
    name: e.name,
    start: formatTimecode(e.start, fps),
    length: formatTimecode(e.length, fps),
    offset: formatTimecode(e.offset, fps),
    level: Math.round(e.level * 100),
    rate: Math.round((e.rate ?? 1) * 100),
    fadeIn: formatTimecode(initial.fadeIn, fps),
    fadeOut: formatTimecode(initial.fadeOut, fps),
    inType: e.fadeInType as string,
    outType: e.fadeOutType as string,
    pitch:e.pitch??0,
    channels:e.channels??'stereo',
    preservePitch:!!e.preservePitch,
    invertPhase:!!e.invertPhase,
    mute: e.mute,
  }))
  const [err, setErr] = useState('')

  const close = () => useEditor.setState({ eventPropsId: null })
  const apply = () => {
    // Одно переименование не должно округлять длительность аудиофайла и его смещение до кадра.
    const p = (k: 'start' | 'length' | 'offset' | 'fadeIn' | 'fadeOut') => f[k] === formatTimecode(k === 'fadeIn' || k === 'fadeOut' ? initial[k] : e[k], fps) ? e[k] : parseTimecode(f[k], fps)
    const [start, length, offset, fi, fo] = [p('start'), p('length'), p('offset'), p('fadeIn'), p('fadeOut')]
    if ([start, length, offset, fi, fo].some((v) => v === null || v < 0)) return setErr('Неверный таймкод')
    if (length! <= 0) return setErr('Длительность должна быть больше нуля')
    if(e.kind==='audio'&&(!Number.isFinite(f.pitch)||Math.abs(f.pitch)>24))return setErr('Допустимый сдвиг тона от −24 до +24 полутонов')
    const rate = f.rate === Math.round((e.rate ?? 1) * 100) ? e.rate ?? 1 : Math.min(1600, Math.max(10, f.rate || 100)) / 100
    if (offset! + srcSpan({ length: length!, rate, speedEnv: e.speedEnv }) > Math.max(sourceLimit(e), e.offset + srcSpan(e)) + 1e-3) return setErr('Фрагмент выходит за пределы исходного файла')
    updateEvents(
      [e.id],
      (x) => ({
        ...x,
        name: f.name,
        start: start!,
        length: length!,
        offset: offset!,
        level: f.level === Math.round(e.level * 100) ? e.level : Math.max(0, Math.min(e.kind === 'audio' ? 8 : 1, f.level / 100)),
        rate,
        fadeIn: Math.min(fi!, length!),
        fadeOut: Math.min(fo!, length!),
        manualFadeIn:f.fadeIn !== formatTimecode(initial.fadeIn, fps) || e.manualFadeIn,
        manualFadeOut:f.fadeOut !== formatTimecode(initial.fadeOut, fps) || e.manualFadeOut,
        fadeInType: f.inType as TransitionType,
        fadeOutType: f.outType as TransitionType,
        ...(e.kind==='audio'?{
          pitch:f.pitch, channels:f.channels, preservePitch:f.preservePitch, invertPhase:f.invertPhase,
        }:{}),
        mute: f.mute,
      }),
      'Свойства события',
    )
    close()
  }
  const tc = (k: 'start' | 'length' | 'offset' | 'fadeIn' | 'fadeOut', label: string) => (
    <>
      <span className="text-muted-foreground">{label}</span>
      <Input className="font-tc" value={f[k]} onChange={(ev) => setF({ ...f, [k]: ev.target.value })} onKeyDown={(ev) => ev.key === 'Enter' && apply()} />
    </>
  )
  const type = (k: 'inType' | 'outType') => (
    <Select value={f[k]} onValueChange={(v) => setF({ ...f, [k]: v })}>
      <SelectTrigger className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {TRANSITIONS.map((t) => (
          <SelectItem key={t.type} value={t.type}>
            {t.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )

  return (
    <Dialog open={!!id} onOpenChange={(v) => !v && close()}>
      <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Свойства события</DialogTitle>
          <DialogDescription>{e.kind === 'video' ? 'Видеособытие' : 'Аудиособытие'} · время в формате чч:мм:сс;кк</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-[130px_1fr] items-center gap-x-3 gap-y-2 text-xs">
          <span className="text-muted-foreground">Имя</span>
          <Input autoFocus value={f.name} onChange={(ev) => setF({ ...f, name: ev.target.value })} onKeyDown={(ev) => ev.key === 'Enter' && apply()} />
          {tc('start', 'Начало на таймлайне')}
          {tc('length', 'Длительность')}
          {tc('offset', 'Начало в исходнике')}
          <span className="text-muted-foreground">Скорость, %</span>
          <Input type="number" min={10} max={1600} step={5} value={f.rate} onChange={(ev) => setF({ ...f, rate: +ev.target.value })} />
          <span className="text-muted-foreground">{e.kind === 'video' ? 'Непрозрачность, %' : 'Громкость, %'}</span>
          <Input type="number" min={0} max={e.kind === 'audio' ? 800 : 100} value={f.level} onChange={(ev) => setF({ ...f, level: +ev.target.value })} />
          {tc('fadeIn', 'Фейд на входе')}
          {e.kind==='video'&&<><span className="text-muted-foreground">Тип входа</span>
          {type('inType')}</>}
          {tc('fadeOut', 'Фейд на выходе')}
          {e.kind==='video'?<><span className="text-muted-foreground">Тип выхода</span>
          {type('outType')}</>:<>
            <span className="text-muted-foreground">Тон, полутоны</span>
            <div className="flex items-center gap-2">
              <Input aria-label="Тон в полутонах" type="number" min={-24} max={24} step={.1} value={f.pitch} onChange={ev=>setF({...f,pitch:+ev.target.value})} />
              <Button size="sm" variant="outline" type="button" onClick={()=>setF({...f,pitch:0})}>Сброс</Button>
            </div>
            <span className="text-muted-foreground">Скорость и тон</span>
            <label className="flex items-center gap-2" title="Огибающая скорости по-прежнему меняет высоту звука">
              <input type="checkbox" checked={f.preservePitch} onChange={ev=>setF({...f,preservePitch:ev.target.checked})}/>Сохранять тон при растяжении
            </label>
            <span className="text-muted-foreground">Каналы</span>
            <Select value={f.channels} onValueChange={v=>setF({...f,channels:v as ChannelMode})}>
              <SelectTrigger className="w-full"><SelectValue/></SelectTrigger>
              <SelectContent>{Object.entries(channelNames).map(([v,label])=><SelectItem key={v} value={v}>{label}</SelectItem>)}</SelectContent>
            </Select>
            <span className="text-muted-foreground">Полярность</span>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={f.invertPhase} onChange={ev=>setF({...f,invertPhase:ev.target.checked})}/>Инвертировать сигнал
            </label>
          </>}
          <span className="text-muted-foreground">Отключено</span>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={f.mute} onChange={(ev) => setF({ ...f, mute: ev.target.checked })} /> Событие не воспроизводится
          </label>
        </div>
        {err && <p className="text-xs text-destructive">{err}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            Отмена
          </Button>
          <Button onClick={apply}>Применить</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
