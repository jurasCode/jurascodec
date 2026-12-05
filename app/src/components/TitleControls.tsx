import { AlignCenter, AlignLeft, AlignRight, Bold, Italic } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToolBtn } from '@/components/ToolBtn'
import { TITLE_ANIMS, TITLE_DEFAULTS, TITLE_FONTS } from '@/lib/titles'
import { beginGesture, endGesture, liveUpdate, updateEvents } from '@/store/editor'
import type { TLEvent, TitleStyle } from '@/store/types'

/** Быстрые положения титра. */
const PLACES: { label: string; p: TitleStyle }[] = [
  { label: 'Центр', p: { x: 0.5, y: 0.5, align: 'center' } },
  { label: 'Нижняя треть', p: { x: 0.08, y: 0.8, align: 'left' } },
  { label: 'Низ', p: { x: 0.5, y: 0.88, align: 'center' } },
  { label: 'Верх', p: { x: 0.5, y: 0.12, align: 'center' } },
]

/** Настройки титра (генератор «Текст»): шрифт, размер, положение, начертание, обводка, тень, подложка. */
export function TitleControls({ e }: { e: TLEvent }) {
  const g = e.gen!
  const st = { ...TITLE_DEFAULTS, ...g }
  const set = (p: TitleStyle, label = 'Титр') => updateEvents([e.id], (x) => (x.gen ? { ...x, gen: { ...x.gen, ...p } } : x), label)
  const live = (p: TitleStyle) =>
    liveUpdate((d) => ({ ...d, events: d.events.map((x) => (x.id === e.id && x.gen ? { ...x, gen: { ...x.gen, ...p } } : x)) }))

  const slider = (label: string, key: 'size' | 'x' | 'y' | 'outline', min: number, max: number, fmt: (v: number) => string) => (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-muted-foreground">{label}</span>
      <Slider
        min={min}
        max={max}
        step={(max - min) / 200}
        value={[st[key]]}
        onPointerDown={beginGesture}
        onValueChange={([v]) => live({ [key]: v })}
        onValueCommit={() => endGesture(`Титр: ${label.toLowerCase()}`)}
        className="flex-1"
      />
      <span className="w-10 shrink-0 text-right tabular">{fmt(st[key])}</span>
    </div>
  )
  const pct = (v: number) => `${Math.round(v * 100)}%`

  return (
    <div className="space-y-2">
      <Select value={st.font} onValueChange={(v) => set({ font: v }, 'Титр: шрифт')}>
        <SelectTrigger size="sm" className="h-7 w-full text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {TITLE_FONTS.map((f) => (
            <SelectItem key={f.id} value={f.id} style={{ fontFamily: f.id === 'system' ? undefined : f.id }}>
              {f.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="flex items-center gap-0.5">
        <ToolBtn tip="Жирный" active={st.bold} onClick={() => set({ bold: !st.bold })}>
          <Bold />
        </ToolBtn>
        <ToolBtn tip="Курсив" active={st.italic} onClick={() => set({ italic: !st.italic })}>
          <Italic />
        </ToolBtn>
        <span className="mx-1 h-4 w-px bg-border" />
        <ToolBtn tip="По левому краю" active={st.align === 'left'} onClick={() => set({ align: 'left' })}>
          <AlignLeft />
        </ToolBtn>
        <ToolBtn tip="По центру" active={st.align === 'center'} onClick={() => set({ align: 'center' })}>
          <AlignCenter />
        </ToolBtn>
        <ToolBtn tip="По правому краю" active={st.align === 'right'} onClick={() => set({ align: 'right' })}>
          <AlignRight />
        </ToolBtn>
      </div>
      {slider('Размер', 'size', 0.02, 0.4, (v) => `${Math.round(v * 1080)}`)}
      {slider('Позиция X', 'x', 0, 1, pct)}
      {slider('Позиция Y', 'y', 0, 1, pct)}
      <div className="flex flex-wrap gap-1">
        {PLACES.map((p) => (
          <button key={p.label} className="rounded border px-1.5 py-0.5 text-[10px] hover:bg-accent" onClick={() => set(p.p, 'Титр: положение')}>
            {p.label}
          </button>
        ))}
      </div>
      {slider('Обводка', 'outline', 0, 0.15, (v) => (v ? pct(v) : 'нет'))}
      <label className="flex items-center gap-2">
        <span className="w-16 text-muted-foreground">Цвет обв.</span>
        <Input type="color" className="h-6 w-14 p-0.5" value={st.outlineColor} onChange={(ev) => set({ outlineColor: ev.target.value }, 'Титр: обводка')} />
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" className="accent-primary" checked={st.shadow} onChange={(ev) => set({ shadow: ev.target.checked }, 'Титр: тень')} />
        Тень
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" className="accent-primary" checked={st.box} onChange={(ev) => set({ box: ev.target.checked }, 'Титр: подложка')} />
        Подложка
      </label>
      <div className="space-y-1.5 border-t pt-2">
        <div className="flex items-center gap-2">
          <span className="w-16 shrink-0 text-muted-foreground">Анимация</span>
          <Select value={st.anim} onValueChange={(v) => set({ anim: v as TitleStyle['anim'] }, 'Титр: анимация')}>
            <SelectTrigger size="sm" className="h-7 flex-1 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TITLE_ANIMS.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {st.anim !== 'none' && (
          <>
            <div className="flex items-center gap-2">
              <span className="w-16 shrink-0 text-muted-foreground">Длит.</span>
              <Slider
                min={0.1}
                max={3}
                step={0.05}
                value={[st.animDur]}
                onPointerDown={beginGesture}
                onValueChange={([v]) => live({ animDur: v })}
                onValueCommit={() => endGesture('Титр: длительность анимации')}
                className="flex-1"
              />
              <span className="w-10 shrink-0 text-right tabular">{st.animDur.toFixed(1)} с</span>
            </div>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="accent-primary" checked={st.animOut} onChange={(ev) => set({ animOut: ev.target.checked }, 'Титр: анимация в конце')} />
              И в конце (исчезновение)
            </label>
          </>
        )}
      </div>
    </div>
  )
}
