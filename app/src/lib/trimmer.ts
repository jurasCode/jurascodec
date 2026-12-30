import { useEditor } from '@/store/editor'

/** Открыть медиа в окне Trimmer (весь файл выделен). */
export function openInTrimmer(mediaId: string, range?:{in:number;out:number}) {
  const m = useEditor.getState().media.find((x) => x.id === mediaId)
  if (!m) return
  const dur = Number.isFinite(m.duration) ? m.duration : 5
  useEditor.setState({ trimmer: { mediaId, in: range?.in??0, out: range?.out??dur }, dockTab: 'trimmer' })
}
