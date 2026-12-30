import {useStudio} from '@/store/studio'
import {useColorPage} from '@/store/colorPage'
import { startProxies } from '@/lib/proxy'
import { startPreviewCacheWatch } from '@/lib/previewCache'
import { lazy, Suspense, useEffect } from 'react'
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
import { EventFxPanel } from "@/components/FxChain"
import { UpdateDialog } from "@/components/UpdateDialog"
import { MissingMediaDialog } from "@/components/MissingMediaDialog"
import { StartScreen } from "@/components/StartScreen"
import { autoCheckUpdates } from "@/lib/updates"
import { useWorkspace } from '@/hooks/useWorkspace'
import { useGlobalHotkeys } from '@/hooks/useGlobalHotkeys'
import { startAutosave, startFileAutosave } from "@/lib/projectFile"
import { connectQuitGuard, markClean, startDirtyTracking } from "@/lib/dirty"
import { SavePromptDialog } from "@/components/SavePromptDialog"
import { connectNativeEvents } from "@/lib/nativeEvents"
import { newProject, useEditor } from "@/store/editor"
import { connectNative } from "@/lib/native"

const WorkspaceDialog=lazy(()=>import('@/components/WorkspaceDialog'))
const MotionPanel=lazy(()=>import('@/components/MotionPanel').then(m=>({default:m.MotionPanel})))
const SpeedPanel=lazy(()=>import('@/components/SpeedPanel').then(m=>({default:m.SpeedPanel})))
const ColorPage=lazy(()=>import('@/components/ColorPage').then(m=>({default:m.ColorPage})))
const ShortsStudio=lazy(()=>import('@/components/ShortsStudio').then(m=>({default:m.ShortsStudio})))
const AudioFxPanel=lazy(()=>import('@/components/AudioFxPanel').then(m=>({default:m.AudioFxPanel})))
const ExportDialog=lazy(()=>import('@/components/ExportDialog').then(m=>({default:m.ExportDialog})))
const EventPropsDialog=lazy(()=>import('@/components/EventPropsDialog').then(m=>({default:m.EventPropsDialog})))
const HistoryPanel=lazy(()=>import('@/components/HistoryPanel').then(m=>({default:m.HistoryPanel})))
const MarkerDialog=lazy(()=>import('@/components/MarkerDialog').then(m=>({default:m.MarkerDialog})))
const AboutDialog=lazy(()=>import('@/components/AboutDialog').then(m=>({default:m.AboutDialog})))

const PasteAttributesDialog=lazy(()=>import('@/components/PasteAttributesDialog').then(m=>({default:m.PasteAttributesDialog})))
function EditorPanels(){
  const pasteOptions=useEditor(s=>s.pasteOptionsOpen)
  const color=useColorPage(s=>s.open)
  const shorts=useStudio(s=>s.open)
  const showMotionPanel=useEditor(s=>!!s.motionTarget)
  const showSpeedPanel=useEditor(s=>!!s.speedTarget)
  const showAudioFxPanel=useEditor(s=>!!s.afxTarget)
  const showExportDialog=useEditor(s=>!!s.renderOpen)
  const showEventPropsDialog=useEditor(s=>!!s.eventPropsId)
  const showHistoryPanel=useEditor(s=>!!s.historyOpen)
  const showMarkerDialog=useEditor(s=>!!s.markerEdit)
  const showAboutDialog=useEditor(s=>!!s.aboutOpen)
  return <>
    {pasteOptions&&<Suspense fallback={null}><PasteAttributesDialog/></Suspense>}
    {showMotionPanel && <Suspense fallback={null}><MotionPanel/></Suspense>}
    {showSpeedPanel && <Suspense fallback={null}><SpeedPanel/></Suspense>}
    {color && <Suspense fallback={null}><ColorPage/></Suspense>}
    {shorts && <Suspense fallback={null}><ShortsStudio/></Suspense>}
    {showAudioFxPanel && <Suspense fallback={null}><AudioFxPanel/></Suspense>}
    {showExportDialog && <Suspense fallback={null}><ExportDialog/></Suspense>}
    {showEventPropsDialog && <Suspense fallback={null}><EventPropsDialog/></Suspense>}
    {showHistoryPanel && <Suspense fallback={null}><HistoryPanel/></Suspense>}
    {showMarkerDialog && <Suspense fallback={null}><MarkerDialog/></Suspense>}
    {showAboutDialog && <Suspense fallback={null}><AboutDialog/></Suspense>}
  </>
}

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
  const layout=useWorkspace()

  return (
    <TooltipProvider delayDuration={500}>
      <div className="flex h-full flex-col bg-background text-foreground">
        <AppMenuBar />
        <MainToolbar profiles={layout.profiles}/>
        {layout.manager!==null&&<Suspense fallback={null}><WorkspaceDialog initial={layout.manager} profiles={layout.profiles} save={layout.save} close={layout.close}/></Suspense>}
        <ResizablePanelGroup {...layout.vertical} orientation="vertical" className="min-h-0 flex-1">
          <ResizablePanel id="top" defaultSize="46" minSize={160}>
            <ResizablePanelGroup {...layout.horizontal} orientation="horizontal">
              <ResizablePanel id="dock" defaultSize="34" minSize={220}>
                <DockPanel />
              </ResizablePanel>
              <ResizableHandle className="bg-black/60" />
              <ResizablePanel id="preview" defaultSize="54" minSize={290}>
                <PreviewPanel />
              </ResizablePanel>
              <ResizableHandle className="bg-black/60" />
              <ResizablePanel id="master" defaultSize={116} minSize={98} maxSize={220}>
                <MasterBus />
              </ResizablePanel>
            </ResizablePanelGroup>
          </ResizablePanel>
          <ResizableHandle className="h-1 bg-black/60" />
          <ResizablePanel id="timeline" defaultSize="54" minSize={160}>
            <Timeline />
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
      <Dialogs />
      <EditorPanels/>
      <EventFxPanel />
      <UpdateDialog />
      <MissingMediaDialog />
      <StartScreen />
      <SavePromptDialog />
      <Toaster position="bottom-right" />
    </TooltipProvider>
  )
}
