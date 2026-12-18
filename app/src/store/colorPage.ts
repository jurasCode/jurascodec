import { create } from 'zustand'

export const useColorPage = create<{ open: boolean }>(() => ({ open: false }))
export const toggleColorPage = () => useColorPage.setState((s) => ({ open: !s.open }))
