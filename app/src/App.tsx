import { startProxies } from '@/lib/proxy'
import { startPreviewCacheWatch } from '@/lib/previewCache'
import { useEffect } from 'react'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { AppMenuBar } from '@/components/AppMenuBar'
import { MainToolbar } from '@/components/MainToolbar'
import { DockPanel } from '@/components/DockPanel'
import { PreviewPanel } from '@/components/PreviewPanel'
import { MasterBus } from '@/components/MasterBus'
import { Timeline } from '@/components/timeline/Timeline'
import { Dialogs } from '@/components/Dialogs'
import { MotionPanel } from "@/components/MotionPanel"
import { EventFxPanel } from "@/components/FxChain"
import { HistoryPanel } from "@/components/HistoryPanel"
import { MarkerDialog } from "@/components/MarkerDialog"
import { SpeedPanel } from "@/components/SpeedPanel"
import { ColorPage } from "@/components/ColorPage"
import { ShortsStudio } from "@/components/ShortsStudio"
import { AudioFxPanel } from "@/components/AudioFxPanel"
import { ExportDialog } from "@/components/ExportDialog"
import { EventPropsDialog } from "@/components/EventPropsDialog"
import { AboutDialog } from "@/components/AboutDialog"
import { UpdateDialog } from "@/components/UpdateDialog"
import { MissingMediaDialog } from "@/components/MissingMediaDialog"
import { StartScreen } from "@/components/StartScreen"
import { autoCheckUpdates } from "@/lib/updates"
import { useGlobalHotkeys } from '@/hooks/useGlobalHotkeys'
import { startAutosave, startFileAutosave } from "@/lib/projectFile"
import { connectQuitGuard, markClean, startDirtyTracking } from "@/lib/dirty"
import { SavePromptDialog } from "@/components/SavePromptDialog"
import { connectNativeEvents } from "@/lib/nativeEvents"
import { newProject, useEditor } from "@/store/editor"
import { connectNative } from "@/lib/native"

let booted = false
function boot() {
  if (booted) return
  booted = true
  newProject()
  markClean()
  startDirtyTracking()
  startAutosave()
  startFileAutosave()
  startProxies()
  startPreviewCacheWatch()
  void connectQuitGuard()
  void connectNative()
  void connectNativeEvents()
  // самопроверка рендера в настольной версии: #selftest=/путь
  const st = decodeURIComponent(location.hash).match(/^#selftest=(.+)$/)
  if (st || location.hash.includes("updatetest") || location.hash.includes("mediatest")) useEditor.setState({ startOpen: false })
  if (st) void import("@/lib/selftest").then((m) => m.runSelfTest(st[1]))
  const mt = decodeURIComponent(location.hash).match(/^#mediatest=(.+)$/)
  if (mt) void import("@/lib/selftest").then((m) => m.runMediaTest(mt[1]))
  const ct = decodeURIComponent(location.hash).match(/^#codectest=(.+)$/)
  if (ct) void import("@/lib/codectest").then((m) => m.runCodecTest(ct[1]))
  const ut = decodeURIComponent(location.hash).match(/^#updatetest=(.+)$/)
  if (ut) void import("@/lib/selftest").then((m) => m.runUpdateTest(ut[1]))
  else if (!st) setTimeout(() => void autoCheckUpdates(), 4000)
}

/**
 * Рабочее пространство из пяти зон:
 * 1 — меню и основная панель инструментов
 * 2 — окно с функциональными вкладками (медиа, переходы, эффекты, генераторы…)
 * 3 — окно предварительного просмотра
 * 4 — таймлайн (монтажный стол)
 * 5 — мастер-шина (управление звуком)
 */
export default function App() {
  useEffect(boot, [])
  useGlobalHotkeys()

  return (
    <TooltipProvider delayDuration={500}>
      <div className="flex h-full flex-col bg-background text-foreground">
        <AppMenuBar />
        <MainToolbar />
        <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1">
          <ResizablePanel defaultSize="46" minSize={160}>
            <ResizablePanelGroup orientation="horizontal">
              <ResizablePanel defaultSize="34" minSize={220}>
                <DockPanel />
              </ResizablePanel>
              <ResizableHandle className="bg-black/60" />
              <ResizablePanel defaultSize="54" minSize={260}>
                <PreviewPanel />
              </ResizablePanel>
              <ResizableHandle className="bg-black/60" />
              <ResizablePanel defaultSize={128} minSize={96} maxSize={260}>
                <MasterBus />
              </ResizablePanel>
            </ResizablePanelGroup>
          </ResizablePanel>
          <ResizableHandle className="h-1 bg-black/60" />
          <ResizablePanel defaultSize="54" minSize={160}>
            <Timeline />
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
      <Dialogs />
      <MotionPanel />
      <EventFxPanel />
      <HistoryPanel />
      <MarkerDialog />
      <SpeedPanel />
      <ColorPage />
      <ShortsStudio />
      <AudioFxPanel />
      <ExportDialog />
      <EventPropsDialog />
      <AboutDialog />
      <UpdateDialog />
      <MissingMediaDialog />
      <StartScreen />
      <SavePromptDialog />
      <Toaster position="bottom-right" />
    </TooltipProvider>
  )
}
