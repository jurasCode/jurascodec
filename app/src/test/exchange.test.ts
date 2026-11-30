import { describe, expect, it } from 'vitest'
import { buildSrt, parseSrt } from '@/lib/exchange'
import { curve } from '@/lib/fades'

describe('SRT', () => {
  const srt = '﻿1\r\n00:00:01,000 --> 00:00:03,500\r\nПривет\r\n<i>мир</i>\r\n\r\n2\n00:01:02.250 --> 00:01:04,000\nВторой\n'
  it('разбирает время, многострочный текст, теги и BOM', () => {
    const it2 = parseSrt(srt)
    expect(it2).toHaveLength(2)
    expect(it2[0]).toEqual({ start: 1, end: 3.5, text: 'Привет\nмир' })
    expect(it2[1].start).toBeCloseTo(62.25)
  })
  it('сборка и разбор обратно дают то же', () => {
    const items = parseSrt(srt)
    expect(parseSrt(buildSrt(items))).toEqual(items)
    expect(buildSrt(items)).toContain('00:01:02,250 --> 00:01:04,000')
  })
})

describe('кривые фейдов', () => {
  it('все кривые идут от 0 к 1', () => {
    for (const c of ['linear', 'fast', 'slow', 'smooth', 'sharp'] as const) {
      expect(curve(0, c)).toBeCloseTo(0)
      expect(curve(1, c)).toBeCloseTo(1)
    }
    expect(curve(0.5, 'fast')).toBeGreaterThan(0.5)
    expect(curve(0.5, 'slow')).toBeLessThan(0.5)
  })
})
