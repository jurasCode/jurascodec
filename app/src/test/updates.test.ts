import { expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { checkForUpdate, DEFAULT_UPDATE_URL } from '@/lib/updates'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

it('пустой адрес при ручной проверке использует стандартный канал', async () => {
  await checkForUpdate('  ')
  expect(invoke).toHaveBeenLastCalledWith('check_update', { url: DEFAULT_UPDATE_URL })
})
it('проверяет именно тот адрес, который будет сохранён в настройках', async () => {
  const url = 'https://example.org/latest.json'
  await checkForUpdate(' ' + url + ' ')
  expect(invoke).toHaveBeenLastCalledWith('check_update', { url })
})
