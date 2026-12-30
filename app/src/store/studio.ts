import { create } from 'zustand'

export type StudioTool = 'frame' | 'text' | 'ad' | 'pub'

interface StudioState {
  open: boolean
  sel: string | null
  tool: StudioTool
  /** экспорт или автообработка: что делается, прогресс 0..1, номер из скольких */
  busy: { what: string; p: number; i: number; n: number } | null
}

export const useStudio = create<StudioState>(() => ({ open: false, sel: null, tool: 'frame', busy: null }))
export const toggleStudio = () => useStudio.setState((s) => ({ open: !s.open }))
