import { ArrowDown, ArrowUp, AudioLines, Plus, Power, X } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AFX_LIST, AFX_PARAMS, afxLabel, afxParam, defaultParams } from '@/lib/audiofx'
import { cn } from '@/lib/utils'
import { beginGesture, commit, endGesture, liveUpdate, uid, updateTrack, useEditor } from '@/store/editor'
import type { AudioFx, AudioFxType, Doc } from '@/store/types'

/** Плавающее окно «Аудиоэффекты дорожки»: цепочка по порядку, параметры, обход, перестановка. */
export function AudioFxPanel() {
  const id = useEditor((s) => s.afxTarget)
  // цель — дорожка или шина микшера («bus:<id>»)
  const busId = id?.startsWith('bus:') ? id.slice(4) : null
  const track = useEditor((s) => (id && !busId ? s.doc.tracks.find((t) => t.id === id) : undefined))
  const bus = useEditor((s) => (busId ? s.doc.buses?.find((b) => b.id === busId) : undefined))
  const owner = track ?? bus
  if (!id || !owner) return null
  const fx = owner.afx ?? []
  const close = () => useEditor.setState({ afxTarget: null })
  const write = (next: AudioFx[], label?: string) => {
    if (track) return updateTrack(track.id, { afx: next }, label)
    const recipe = (d: Doc) => ({ ...d, buses: (d.buses ?? []).map((b) => (b.id === busId ? { ...b, afx: next } : b)) })
    if (label) commit(label, recipe)
    else liveUpdate(recipe)
  }
  const setFx = write
  const add = (type: AudioFxType) => setFx([...fx, { id: uid(), type, params: defaultParams(type) }], `Аудиоэффект: ${afxLabel(type)}`)
  const move = (i: number, d: -1 | 1) => {
    const j = i + d
    if (j < 0 || j >= fx.length) return
    const n = [...fx]
    ;[n[i], n[j]] = [n[j], n[i]]
    setFx(n, 'Порядок эффектов')
  }

  return (
    <div className="fixed top-16 right-3 z-40 flex max-h-[calc(100vh-5rem)] w-[320px] flex-col rounded-lg border bg-popover shadow-2xl">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b px-2">
        <AudioLines className="size-3.5 text-emerald-400" />
        <span className="truncate text-xs font-medium">Аудиоэффекты — {bus ? `шина «${bus.name}»` : track!.name || 'Аудио'}</span>
        <button className="ml-auto text-muted-foreground hover:text-foreground" onClick={close}>
          <X className="size-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!fx.length && <p className="p-3 text-[11px] text-muted-foreground">Эффектов нет. Звук проходит по цепочке сверху вниз.</p>}
        {fx.map((f, i) => (
          <div key={f.id} className={cn('space-y-1.5 border-b px-2 py-2', f.bypass && 'opacity-50')}>
            <div className="flex items-center gap-1 text-[11px]">
              <span className="font-medium">
                {i + 1}. {afxLabel(f.type)}
              </span>
              <div className="ml-auto flex items-center gap-0.5 text-muted-foreground">
                <button title="Выше" onClick={() => move(i, -1)} className="hover:text-foreground">
                  <ArrowUp className="size-3" />
                </button>
                <button title="Ниже" onClick={() => move(i, 1)} className="hover:text-foreground">
                  <ArrowDown className="size-3" />
                </button>
                <button
                  title={f.bypass ? 'Включить' : 'Обойти (выключить, не удаляя)'}
                  onClick={() => setFx(fx.map((x) => (x.id === f.id ? { ...x, bypass: !x.bypass } : x)), 'Обход эффекта')}
                  className={cn('hover:text-foreground', !f.bypass && 'text-emerald-400')}
                >
                  <Power className="size-3" />
                </button>
                <button title="Удалить" onClick={() => setFx(fx.filter((x) => x.id !== f.id), 'Удаление аудиоэффекта')} className="hover:text-foreground">
                  <X className="size-3" />
                </button>
              </div>
            </div>
            {AFX_PARAMS[f.type].map((p) => (
              <div key={p.k} className="flex items-center gap-2 text-[10px]">
                <span className="w-28 shrink-0 truncate text-muted-foreground">{p.label}</span>
                <Slider
                  min={p.min}
                  max={p.max}
                  step={p.step}
                  value={[afxParam(f, p.k)]}
                  onPointerDown={beginGesture}
                  onValueChange={([v]) =>
                    write(fx.map((x) => (x.id === f.id ? { ...x, params: { ...x.params, [p.k]: v } } : x)))
                  }
                  onValueCommit={() => endGesture(`${afxLabel(f.type)}: ${p.label.toLowerCase()}`)}
                  className="flex-1"
                />
                <span className="w-14 shrink-0 text-right tabular">
                  {afxParam(f, p.k).toFixed(p.step < 0.01 ? 3 : p.step < 1 ? (p.step < 0.1 ? 2 : 1) : 0)} {p.unit ?? ''}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="flex shrink-0 justify-between border-t p-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="ghost">
              <Plus /> Добавить эффект
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            {AFX_LIST.map((f) => (
              <DropdownMenuItem key={f.type} onSelect={() => add(f.type)} className="flex-col items-start gap-0">
                <span>{f.label}</span>
                <span className="text-[10px] text-muted-foreground">{f.hint}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem
              onSelect={() =>
                setFx(
                  [
                    { id: uid(), type: 'highpass', params: defaultParams('highpass') },
                    { id: uid(), type: 'gate', params: defaultParams('gate') },
                    { id: uid(), type: 'eq', params: { ...defaultParams('eq'), low: -2, mid: 2, midFreq: 3000, high: 2 } },
                    { id: uid(), type: 'comp', params: defaultParams('comp') },
                    { id: uid(), type: 'limiter', params: defaultParams('limiter') },
                  ],
                  'Пресет «Чистый голос»',
                )
              }
              className="flex-col items-start gap-0 border-t"
            >
              <span>Пресет «Чистый голос»</span>
              <span className="text-[10px] text-muted-foreground">Срез низов, гейт, эквалайзер, компрессор, лимитер (заменяет цепочку)</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button size="xs" variant="secondary" onClick={close}>
          Готово
        </Button>
      </div>
    </div>
  )
}
