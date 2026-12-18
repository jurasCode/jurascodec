import { describe, expect, it } from 'vitest'
import { formatTimecode, parseTimecode, quantize } from '@/lib/time'
import { envAt, motionAt } from '@/lib/automation'

describe('таймкод', () => {
  it('29,97 drop-frame пропускает кадры 0 и 1 каждую минуту, кроме десятой', () => {
    expect(formatTimecode(1800 / 29.97, 29.97)).toBe('00:01:00;02')
    expect(formatTimecode(17982 / 29.97, 29.97)).toBe('00:10:00;00')
    expect(formatTimecode(0, 29.97)).toBe('00:00:00;00')
  })
  it('целые частоты — без пропусков и с двоеточием', () => {
    expect(formatTimecode(61.5, 30)).toBe('00:01:01:15')
    expect(formatTimecode(3600, 25)).toBe('01:00:00:00')
  })
  it('разбор таймкода и секунд', () => {
    expect(parseTimecode('00:00:02:15', 30)).toBeCloseTo(2.5)
    expect(parseTimecode('1.25', 30)).toBe(1.25)
    expect(parseTimecode('abc', 30)).toBeNull()
  })
  it('квантование по кадрам', () => {
    expect(quantize(1.017, 30)).toBeCloseTo(1.0333, 3)
  })
})

describe('автоматизация', () => {
  it('огибающая: линейная интерполяция и крайние значения', () => {
    const env = [{ t: 0, v: 1 }, { t: 2, v: 0 }]
    expect(envAt(env, -1, 0.5)).toBe(1)
    expect(envAt(env, 1, 0.5)).toBeCloseTo(0.5)
    expect(envAt(env, 5, 0.5)).toBe(0)
    expect(envAt(null, 1, 0.7)).toBe(0.7)
  })
  it('Pan/Crop: сглаженная интерполяция ключей', () => {
    const kf = [{ t: 0, x: 0, y: 0, scale: 1, rotation: 0 }, { t: 2, x: 1, y: 0, scale: 2, rotation: 90 }]
    const mid = motionAt(kf, 1)
    expect(mid.x).toBeCloseTo(0.5)
    expect(mid.scale).toBeCloseTo(1.5)
    expect(motionAt(kf, 3).rotation).toBe(90)
  })
})

describe('обратное преобразование таймкода', () => {
  it.each([23.976, 25, 29.97, 30, 59.94])('возвращает исходный кадр при %f к/с', (fps) => {
    for (const frame of [0, 1, 1799, 1800, 3599, 3600, 17982, 107892, 215784, 654321]) {
      const t = frame / fps
      expect(parseTimecode(formatTimecode(t, fps), fps)).toBeCloseTo(t, 6)
    }
  })
  it('принимает минуты и секунды и отклоняет несуществующие номера кадров', () => {
    expect(parseTimecode('01:05', 30)).toBe(65)
    expect(parseTimecode('00:01:00;00', 29.97)).toBeNull()
    expect(parseTimecode('00:00:02:30', 30)).toBeNull()
    expect(parseTimecode('01:15xx', 25)).toBeNull()
  })
})
