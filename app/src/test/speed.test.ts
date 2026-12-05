import { describe, expect, it } from 'vitest'
import { speedIntegral, srcTime } from '@/store/editor'

const base = { offset: 10, length: 4, rate: 1 }

describe('скорость и реверс', () => {
  it('без кривой — обычное время, с реверсом — с конца', () => {
    expect(srcTime(base, 1)).toBe(11)
    expect(srcTime({ ...base, reverse: true }, 1)).toBe(13)
    expect(srcTime({ ...base, reverse: true }, 4)).toBe(10)
  })
  it('кривая скорости: интеграл и время исходника', () => {
    const e = { ...base, speedEnv: [{ t: 0, v: 1 }, { t: 2, v: 3 }] } // разгон с 1× до 3× за 2 с, дальше 3×
    expect(speedIntegral(e, 2)).toBeCloseTo(4) // (1+3)/2·2
    expect(speedIntegral(e, 4)).toBeCloseTo(10)
    expect(srcTime(e, 2)).toBeCloseTo(14)
    expect(srcTime({ ...e, rate: 0.5 }, 4)).toBeCloseTo(15)
  })
})

describe('фразы субтитров', () => {
  it('разрыв на точке и паузе, перенос длинной фразы на 2 строки', async () => {
    const { wordsToPhrases } = await import('@/lib/subtitles')
    const w = (s: string, t: number) => ({ w: s, t, d: 0.3 })
    const p = wordsToPhrases([w('Привет.', 0), w('Сегодня', 0.5), w('мы', 0.85), w('монтируем', 1.2), w('видео', 1.6), w('в', 1.95), w('программе', 2.3), w('пауза', 4)])
    expect(p[0].text).toBe('Привет.')
    expect(p[1].text).toContain('\n')
    expect(p[p.length - 1].text).toBe('пауза')
  })
})
