import { useState } from 'react'
import { CheckCircle2, FileQuestion, FolderSearch, Loader2, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { importFiles, pickFiles, relinkMedia } from '@/engine/media'
import { isTauri } from '@/lib/native'
import { commit, useEditor } from '@/store/editor'

const dirOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '')

async function invoke<T>(cmd: string, args: Record<string, unknown>) {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<T>(cmd, args)
}

/** Найти в папке файлы с именами отсутствующих медиа и подключить их. Возвращает число найденных. */
async function searchFolder(dir: string, ids: string[]) {
  const media = useEditor.getState().media.filter((m) => ids.includes(m.id))
  const found = await invoke<Record<string, string>>('find_files', { dir, names: media.map((m) => m.name) })
  let n = 0
  for (const m of media) {
    const p = found[m.name]
    if (p && (await relinkMedia(m.id, p))) n++
  }
  return n
}

/** При открытии проекта: какие файлы не найдены и что с ними делать. */
export function MissingMediaDialog() {
  const ids = useEditor((s) => s.missingMedia)
  const media = useEditor((s) => s.media)
  const [busy, setBusy] = useState(false)
  const open = ids.length > 0
  const rows = ids.map((id) => media.find((m) => m.id === id)).filter((m) => !!m)
  const stillMissing = rows.filter((m) => m.status === 'offline').map((m) => m.id)

  const close = () => useEditor.setState({ missingMedia: [] })

  const locate = async (id: string) => {
    const m = media.find((x) => x.id === id)
    if (!m) return
    setBusy(true)
    try {
      if (!isTauri) {
        await importFiles(await pickFiles())
        return
      }
      const { open } = await import('@tauri-apps/plugin-dialog')
      const ext = m.name.split('.').pop() ?? ''
      const p = await open({ multiple: false, title: `Где файл «${m.name}»?`, filters: ext ? [{ name: m.name, extensions: [ext] }] : [] })
      if (typeof p !== 'string') return
      if (!(await relinkMedia(id, p))) return void toast.error('Файл не найден')
      // остальные пропавшие файлы часто лежат в той же папке
      const others = stillMissing.filter((x) => x !== id)
      if (others.length) {
        const n = await searchFolder(dirOf(p), others)
        if (n) toast.success(`Там же найдено ещё файлов: ${n}`)
      }
    } finally {
      setBusy(false)
    }
  }

  const locateFolder = async () => {
    const { open } = await import('@tauri-apps/plugin-dialog')
    const dir = await open({ directory: true, title: 'Папка, где искать медиафайлы' })
    if (typeof dir !== 'string') return
    setBusy(true)
    try {
      const n = await searchFolder(dir, stillMissing)
      toast[n ? 'success' : 'info'](n ? `Найдено и подключено файлов: ${n}` : 'В этой папке файлов не найдено')
    } finally {
      setBusy(false)
    }
  }

  const removeMissing = () => {
    const gone = new Set(stillMissing)
    commit('Удаление отсутствующих медиа', (d) => ({ ...d, events: d.events.filter((e) => !e.mediaId || !gone.has(e.mediaId)) }))
    useEditor.setState((s) => ({ media: s.media.filter((m) => !gone.has(m.id)) }))
    close()
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileQuestion className="size-5 text-amber-400" /> Не найдены медиафайлы
          </DialogTitle>
          <DialogDescription>
            Файлы были перемещены, переименованы или удалены. Укажите, где они теперь, или решите, что с ними делать.
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="max-h-72 rounded-md border">
          <div className="divide-y">
            {rows.map((m) => (
              <div key={m.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{m.name}</div>
                  <div className="truncate text-[11px] text-muted-foreground">{m.path ?? 'путь не сохранён (проект из веб-версии)'}</div>
                </div>
                {m.status === 'offline' ? (
                  <Button size="xs" variant="secondary" disabled={busy} onClick={() => void locate(m.id)}>
                    <Search /> Найти…
                  </Button>
                ) : m.status === 'loading' ? (
                  <Loader2 className="size-4 animate-spin text-muted-foreground" />
                ) : (
                  <span className="flex items-center gap-1 text-emerald-400">
                    <CheckCircle2 className="size-4" /> найден
                  </span>
                )}
              </div>
            ))}
          </div>
        </ScrollArea>

        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          {isTauri && stillMissing.length > 0 ? (
            <Button variant="secondary" disabled={busy} onClick={() => void locateFolder()}>
              <FolderSearch /> Найти в папке…
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            {stillMissing.length > 0 && (
              <Button variant="ghost" className="text-destructive" disabled={busy} onClick={removeMissing}>
                Удалить из проекта
              </Button>
            )}
            <Button onClick={close} disabled={busy}>
              {stillMissing.length ? 'Оставить офлайн' : 'Готово'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
