import { describe, expect, it } from 'vitest'
import { buildSrt, parseSrt, parseWebVtt, buildWebVtt } from '@/lib/exchange'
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


describe('WebVTT',()=>{
  it('передаёт кириллицу, перенос строки, литералы и длинный таймкод',()=>{
    const items=[{start:0,end:3.52,text:'2 < 3 и 4 > 1\nДубль & кадр'},{start:7200,end:7201,text:'Ещё кадр'}]
    expect(parseWebVtt(buildWebVtt(items))).toEqual(items)
  })
  it('разбирает короткое время, оформление, голос и параметры строки, пропускает примечания',()=>{
    const text='\ufeffWEBVTT Тест\r\n\r\nNOTE test\r\n01:03.500 --> 02:50.130\r\nне читать\r\n\r\ncue 1\r\n00:04.100 --> 00:07.250 align:start\r\n<v Анна><c.yellow>Текст</c> <00:05.000>здесь</v>'
    expect(parseWebVtt(text)).toEqual([{start:4.1,end:7.25,text:'Текст здесь'}])
  })
  it('отбрасывает неверные границы',()=>{
    expect(parseWebVtt('WEBVTT\n\n00:07.300 --> 00:00.900\nОшибка\n\n00:80.000 --> 00:90.000\nОшибка')).toEqual([])
  })
})
