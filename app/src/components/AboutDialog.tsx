import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Kbd } from '@/components/ui/kbd'
import { useEditor } from '@/store/editor'

import { useEffect, useState } from "react"
import { appVersion } from "@/lib/updates"

/** «О программе»: логотип, версия, технологии. */
export function AboutDialog() {
  const open = useEditor((s) => s.aboutOpen)
  const [ver, setVer] = useState("")
  useEffect(() => {
    if (open) void appVersion().then(setVer)
  }, [open])
  return (
    <Dialog open={open} onOpenChange={(v) => useEditor.setState({ aboutOpen: v })}>
      <DialogContent className="max-w-sm overflow-hidden p-0">
        <div className="flex flex-col items-center gap-3 bg-[radial-gradient(circle_at_50%_35%,rgba(52,211,153,0.22),transparent_65%)] px-6 pt-8 pb-5">
          <img src="/logo.png" alt="Логотип JurasCodec" className="size-32 rounded-[28px] shadow-2xl" draggable={false} />
          <DialogTitle className="text-xl font-semibold tracking-tight">
            Juras<span className="text-emerald-400">Codec</span>
          </DialogTitle>
          <DialogDescription className="text-center text-xs">
            Нелинейный видеоредактор для macOS · версия {ver}
          </DialogDescription>
        </div>
        <div className="space-y-2 border-t px-6 py-4 text-[11px] text-muted-foreground">
          <p>Событийный монтаж, огибающие, Pan/Crop и Track Motion, аппаратный экспорт H.264/HEVC через VideoToolbox.</p>
          <p>React · shadcn/ui · Tauri · WebCodecs · mediabunny</p>
          <p>
            Все горячие клавиши — <Kbd>F1</Kbd>
          </p>
        </div>
      </DialogContent>
    </Dialog>
  )
}
