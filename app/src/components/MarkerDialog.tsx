import { useState } from 'react'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { commit, useEditor } from '@/store/editor'

const COLORS = ['#fb923c', '#f87171', '#facc15', '#34d399', '#38bdf8', '#a78bfa', '#f472b6', '#e5e7eb']

/** Имя, цвет и удаление маркера или региона (двойной щелчок по флажку на линейке). */
export function MarkerDialog() {
  const target = useEditor((s) => s.markerEdit)
  const item = useEditor((s) =>
    target ? (target.kind === 'marker' ? s.doc.markers.find((m) => m.id === target.id) : s.doc.regions.find((r) => r.id === target.id)) : undefined,
  )
  return (
    <Dialog open={!!target && !!item} onOpenChange={(v) => !v && useEditor.setState({ markerEdit: null })}>
      <DialogContent className="sm:max-w-[340px]">
        {target && item && <MarkerForm key={target.id} kind={target.kind} id={target.id} label={item.label} color={item.color} />}
      </DialogContent>
    </Dialog>
  )
}

function MarkerForm({ kind, id, label, color }: { kind: 'marker' | 'region'; id: string; label: string; color?: string }) {
  const [name, setName] = useState(label)
  const [col, setCol] = useState(color ?? (kind === 'marker' ? COLORS[0] : COLORS[3]))
  const close = () => useEditor.setState({ markerEdit: null })
  const save = () => {
    commit(kind === 'marker' ? 'Маркер: имя и цвет' : 'Регион: имя и цвет', (d) =>
      kind === 'marker'
        ? { ...d, markers: d.markers.map((m) => (m.id === id ? { ...m, label: name.trim(), color: col } : m)) }
        : { ...d, regions: d.regions.map((r) => (r.id === id ? { ...r, label: name.trim(), color: col } : r)) },
    )
    close()
  }
  const remove = () => {
    commit(kind === 'marker' ? 'Удаление маркера' : 'Удаление региона', (d) =>
      kind === 'marker' ? { ...d, markers: d.markers.filter((m) => m.id !== id) } : { ...d, regions: d.regions.filter((r) => r.id !== id) },
    )
    close()
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>{kind === 'marker' ? 'Маркер' : 'Регион'}</DialogTitle>
      </DialogHeader>
      <Input autoFocus value={name} placeholder="Название" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      <div className="flex gap-1.5">
        {COLORS.map((c) => (
          <button
            key={c}
            onClick={() => setCol(c)}
            className={cn('size-6 rounded-full border-2', col === c ? 'border-white' : 'border-transparent')}
            style={{ background: c }}
          />
        ))}
      </div>
      <DialogFooter className="sm:justify-between">
        <Button variant="ghost" className="text-destructive" onClick={remove}>
          Удалить
        </Button>
        <Button onClick={save}>Готово</Button>
      </DialogFooter>
    </>
  )
}
