import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { HistorySlider } from '@/components/HistorySlider'
import { cn } from '@/lib/utils'
import { commit, liveUpdate, uid, useEditor } from '@/store/editor'
import type { Bus, Doc } from '@/store/types'

const posToGain = (p: number) => (p <= 0 ? 0 : 2 * p ** 3.8)
const gainToPos = (g: number) => (g <= 0 ? 0 : (g / 2) ** (1 / 3.8))
const fmtDb = (g: number) => (g <= 0 ? '−∞' : `${(20 * Math.log10(g)).toFixed(1)}`)
const NO_BUSES: Bus[] = []
const COLORS = ['#3fae7a', '#6b8afd', '#e0a33c', '#d4576b', '#9b6bdf', '#3bb8c4']

const setBuses = (fn: (b: Bus[]) => Bus[], label?: string) => {
  const recipe = (d: Doc) => ({ ...d, buses: fn(d.buses ?? []) })
  if (label) commit(label, recipe)
  else liveUpdate(recipe)
}

/** Шины микшера рядом с мастером: фейдер, выключение, эффекты, имя; «+» — новая шина. */
export function BusStrips() {
  const buses = useEditor((s) => s.doc.buses ?? NO_BUSES)
  const used = useEditor((s) => s.doc.tracks)
  return (
    <div className="flex h-full min-h-0 shrink-0 gap-1 border-r pr-1">
      {buses.map((b) => (
        <Strip key={b.id} b={b} tracks={used.filter((t) => t.busId === b.id).length} />
      ))}
      <button
        title="Новая шина микшера"
        className="flex w-6 flex-col items-center justify-center rounded border border-dashed text-muted-foreground hover:text-foreground"
        onClick={() =>
          setBuses((list) => [...list, { id: uid(), name: `Шина ${list.length + 1}`, level: 1, mute: false, color: COLORS[list.length % COLORS.length] }], 'Новая шина')
        }
      >
        <Plus className="size-3.5" />
      </button>
    </div>
  )
}

function Strip({ b, tracks }: { b: Bus; tracks: number }) {
  const [edit, setEdit] = useState(false)
  const fxOn = (b.afx ?? []).some((f) => !f.bypass)
  return (
    <div className="flex w-[74px] flex-col items-center gap-1 rounded border-t-2 bg-background/40 px-0.5 py-1" style={{ borderTopColor: b.color }}>
      {edit ? (
        <input
          autoFocus
          defaultValue={b.name}
          className="w-full rounded-sm border border-primary bg-background px-0.5 text-[10px] outline-none"
          onBlur={(e) => {
            const name = e.target.value.trim()
            if(name && name !== b.name) setBuses(l => l.map(x => x.id===b.id ? {...x,name} : x), 'Имя шины')
            setEdit(false)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if(e.key==='Escape') e.currentTarget.value=b.name
            if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur()
          }}
        />
      ) : (
        <span className="w-full truncate text-center text-[10px] font-medium" title={`${b.name} — дорожек: ${tracks}. Двойной щелчок — переименовать`} onDoubleClick={() => setEdit(true)}>
          {b.name}
        </span>
      )}
      <HistorySlider
        orientation="vertical"
        min={0}
        max={1}
        step={0.001}
        value={[gainToPos(b.level)]}
        onValueChange={([p]) => setBuses((l) => l.map((x) => (x.id === b.id ? { ...x, level: posToGain(p) } : x)))}
        historyLabel={'Уровень шины'}
        onDoubleClick={() => setBuses((l) => l.map((x) => (x.id === b.id ? { ...x, level: 1 } : x)), 'Уровень шины 0 dB')}
        className="min-h-0 flex-1 data-vertical:min-h-0"
      />
      <span className="text-[11px] text-sky-200 tabular">{fmtDb(b.level)}</span>
      <div className="flex gap-0.5">
        <button
          title="Выключить шину"
          className={cn('h-4 w-5 rounded-[3px] border text-[9px] font-bold', b.mute ? 'border-amber-500 bg-amber-500/80 text-black' : 'border-white/10 text-muted-foreground')}
          onClick={() => setBuses((l) => l.map((x) => (x.id === b.id ? { ...x, mute: !x.mute } : x)), 'Выключение шины')}
        >
          M
        </button>
        <button
          title="Эффекты шины"
          className={cn('h-4 w-5 rounded-[3px] border text-[9px] font-bold', fxOn ? 'border-emerald-400 bg-emerald-400/80 text-black' : 'border-white/10 text-muted-foreground')}
          onClick={() => useEditor.setState({ afxTarget: `bus:${b.id}` })}
        >
          FX
        </button>
      </div>
      <button
        title="Удалить шину (дорожки пойдут в мастер)"
        className="text-muted-foreground hover:text-destructive"
        onClick={() =>
          commit('Удаление шины', (d) => ({
            ...d,
            buses: (d.buses ?? []).filter((x) => x.id !== b.id),
            tracks: d.tracks.map((t) => (t.busId === b.id ? { ...t, busId: null } : t)),
          }))
        }
      >
        <X className="size-3" />
      </button>
    </div>
  )
}
