import { useEffect, useState } from 'react'
import { CheckCircle2, Download, Loader2, RefreshCw, TriangleAlert } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  appVersion,
  checkForUpdate,
  getAutoCheck,
  getUpdateUrl,
  installUpdate,
  restartApp,
  setAutoCheck,
  setUpdateUrl,
  type UpdateInfo,
} from '@/lib/updates'
import { useEditor } from '@/store/editor'

type Phase =
  | { k: 'idle' }
  | { k: 'checking' }
  | { k: 'none' }
  | { k: 'available'; info: UpdateInfo }
  | { k: 'downloading'; info: UpdateInfo; p: number; bytes: number }
  | { k: 'ready'; info: UpdateInfo }
  | { k: 'error'; msg: string }

/** Окно «Обновления»: проверка, примечания к выпуску, загрузка с прогрессом, перезапуск. */
export function UpdateDialog() {
  const open = useEditor((s) => s.updateOpen)
  return (
    <Dialog open={open} onOpenChange={(v) => useEditor.setState({ updateOpen: v })}>
      <DialogContent className="sm:max-w-md">{open && <UpdatePanel />}</DialogContent>
    </Dialog>
  )
}

function UpdatePanel() {
  const preset = useEditor((s) => s.updateFound)
  const [phase, setPhase] = useState<Phase>(() => (preset ? { k: 'available', info: preset } : { k: 'idle' }))
  const [version, setVersion] = useState('')
  const [url, setUrl] = useState(getUpdateUrl)
  const [auto, setAuto] = useState(getAutoCheck)

  useEffect(() => {
    void appVersion().then(setVersion)
  }, [])

  const check = async () => {
    setUpdateUrl(url)
    setPhase({ k: 'checking' })
    try {
      const info = await checkForUpdate(url)
      setPhase(info ? { k: 'available', info } : { k: 'none' })
    } catch (e) {
      setPhase({ k: 'error', msg: String(e) })
    }
  }

  const install = async (info: UpdateInfo) => {
    setPhase({ k: 'downloading', info, p: 0, bytes: 0 })
    try {
      // проверка выполняется заново: найденное при старте обновление могло устареть
      if (!(await checkForUpdate(url))) return setPhase({ k: 'none' })
      await installUpdate((p, bytes) => setPhase({ k: 'downloading', info, p, bytes }))
      useEditor.setState({ updateFound: null })
      setPhase({ k: 'ready', info })
    } catch (e) {
      setPhase({ k: 'error', msg: String(e) })
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Обновления</DialogTitle>
        <DialogDescription>Установлена версия {version || '…'}</DialogDescription>
      </DialogHeader>

      <div className="min-h-16 rounded-md border bg-muted/30 p-3 text-xs">
        {phase.k === 'idle' && <span className="text-muted-foreground">Нажмите «Проверить», чтобы найти новую версию.</span>}
        {phase.k === 'checking' && (
          <span className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" /> Проверяю…
          </span>
        )}
        {phase.k === 'none' && (
          <span className="flex items-center gap-2 text-emerald-400">
            <CheckCircle2 className="size-4" /> У вас последняя версия.
          </span>
        )}
        {phase.k === 'error' && (
          <span className="flex items-start gap-2 text-destructive">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" /> <span className="break-words">{phase.msg}</span>
          </span>
        )}
        {(phase.k === 'available' || phase.k === 'downloading' || phase.k === 'ready') && (
          <div className="space-y-2">
            <div className="flex items-center gap-2 font-medium">
              <Download className="size-4 text-primary" /> Доступна версия {phase.info.version}
            </div>
            {phase.info.notes && <p className="whitespace-pre-wrap text-muted-foreground">{phase.info.notes}</p>}
            {phase.k === 'downloading' && (
              <div className="space-y-1">
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-primary transition-[width]"
                    style={{ width: `${Number.isFinite(phase.p) ? phase.p * 100 : 30}%` }}
                  />
                </div>
                <div className="text-[11px] text-muted-foreground tabular">
                  Загружено {(phase.bytes / 1048576).toFixed(1)} МБ
                  {Number.isFinite(phase.p) && ` · ${Math.round(phase.p * 100)}%`}
                </div>
              </div>
            )}
            {phase.k === 'ready' && <p className="text-emerald-400">Обновление установлено. Перезапустите программу.</p>}
          </div>
        )}
      </div>

      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Параметры обновлений</summary>
        <div className="mt-2 space-y-2">
          <label className="block space-y-1">
            <span className="text-muted-foreground">Адрес манифеста (latest.json)</span>
            <Input value={url} onChange={(e) => setUrl(e.target.value)} className="h-8 font-mono text-[11px]" />
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="accent-primary"
              checked={auto}
              onChange={(e) => {
                setAuto(e.target.checked)
                setAutoCheck(e.target.checked)
              }}
            />
            Проверять при запуске
          </label>
        </div>
      </details>

      <DialogFooter>
        {phase.k === 'ready' ? (
          <Button
            onClick={async () => {
              const { confirmDiscard } = await import('@/lib/dirty')
              if (await confirmDiscard('перезапустить программу')) void restartApp()
            }}
          >
            <RefreshCw /> Перезапустить
          </Button>
        ) : phase.k === 'available' ? (
          <Button onClick={() => void install(phase.info)}>
            <Download /> Обновить до {phase.info.version}
          </Button>
        ) : (
          <Button onClick={check} disabled={phase.k === 'checking' || phase.k === 'downloading'}>
            Проверить
          </Button>
        )}
      </DialogFooter>
    </>
  )
}

