import { useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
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
  const [f, setF] = useState(() => ({
    name: e.name,
    start: formatTimecode(e.start, fps),
    length: formatTimecode(e.length, fps),
    offset: formatTimecode(e.offset, fps),
    level: Math.round(e.level * 100),
    rate: Math.round((e.rate ?? 1) * 100),
    fadeIn: formatTimecode(e.fadeIn, fps),
    fadeOut: formatTimecode(e.fadeOut, fps),
    inType: e.fadeInType as string,
    outType: e.fadeOutType as string,
    mute: e.mute,
  }))
  const [err, setErr] = useState('')

  const close = () => useEditor.setState({ eventPropsId: null })
  const apply = () => {
    // Одно переименование не должно округлять длительность аудиофайла и его смещение до кадра.
    const p = (k: 'start' | 'length' | 'offset' | 'fadeIn' | 'fadeOut') => f[k] === formatTimecode(e[k], fps) ? e[k] : parseTimecode(f[k], fps)
    const [start, length, offset, fi, fo] = [p('start'), p('length'), p('offset'), p('fadeIn'), p('fadeOut')]
    if ([start, length, offset, fi, fo].some((v) => v === null || v < 0)) return setErr('Неверный таймкод')
    if (length! <= 0) return setErr('Длительность должна быть больше нуля')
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
        fadeInType: f.inType as TransitionType,
        fadeOutType: f.outType as TransitionType,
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
      <DialogContent className="sm:max-w-md">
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
          <span className="text-muted-foreground">Тип входа</span>
          {type('inType')}
          {tc('fadeOut', 'Фейд на выходе')}
          <span className="text-muted-foreground">Тип выхода</span>
          {type('outType')}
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
