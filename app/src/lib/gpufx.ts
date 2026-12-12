// Эффекты превью на видеокарте (WebGL2): та же цепочка операций, что у нативного рендера (nativeOps) —
// матрица 3×4, таблицы на канал, 3D LUT, хромакей, размытие (3 прохода box blur ≈ гаусс).
// Кадр слоя загружается текстурой, проходы идут между двумя буферами, результат рисуется обратно в слой.
// Если WebGL2 недоступен или операция не поддерживается — вернётся false, и сработает расчёт на процессоре.

import type { Fx } from '@/store/types'
import { lutFor, lutSample, type Lut3D } from '@/lib/curves'
import { nativeOps, type NativeOp } from '@/lib/pixelfx'

const VS = `#version 300 es
in vec2 p;
out vec2 uv;
void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`

const HEAD = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 uv;
out vec4 o;
uniform sampler2D src;
`

const FS: Record<string, string> = {
  copy: HEAD + `void main() { o = texture(src, uv); }`,
  // матрица 3×4 (сдвиг в долях 0..1)
  matrix: HEAD + `uniform mat3 m; uniform vec3 off;
void main() { vec4 c = texture(src, uv); o = vec4(clamp(m * c.rgb + off, 0.0, 1.0), c.a); }`,
  // таблицы 256 на канал: r, g, b в каналах текстуры 256×1
  lut: HEAD + `uniform sampler2D tab;
void main() { vec4 c = texture(src, uv); ivec3 i = ivec3(c.rgb * 255.0 + 0.5);
  o = vec4(texelFetch(tab, ivec2(i.r, 0), 0).r, texelFetch(tab, ivec2(i.g, 0), 0).g, texelFetch(tab, ivec2(i.b, 0), 0).b, c.a); }`,
  // 3D LUT n³ с аппаратной трилинейной интерполяцией; mixv — сила
  lut3d: HEAD + `uniform sampler3D cube; uniform float n; uniform float mixv;
void main() { vec4 c = texture(src, uv); vec3 t = (c.rgb * (n - 1.0) + 0.5) / n;
  o = vec4(mix(c.rgb, texture(cube, t).rgb, mixv), c.a); }`,
  // хромакей: расстояние в плоскости Cb/Cr (BT.709) в шкале 0..255, как в pixelfx/jcenc
  chroma: HEAD + `uniform vec3 key; uniform vec4 k; // tol, soft, spill, mix
float cb(vec3 c) { return -0.1146 * c.r - 0.3854 * c.g + 0.5 * c.b; }
float cr(vec3 c) { return 0.5 * c.r - 0.4542 * c.g - 0.0458 * c.b; }
void main() { vec4 c = texture(src, uv); vec3 v = c.rgb * 255.0;
  float tol = k.x * 180.0; float soft = max(1.0, k.y * 180.0);
  float d = length(vec2(cb(v) - cb(key), cr(v) - cr(key)));
  float a = d <= tol ? 0.0 : d >= tol + soft ? 1.0 : (d - tol) / soft;
  float alpha = 1.0 - k.w * (1.0 - a);
  vec3 col = c.rgb;
  if (k.z > 0.0 && a < 1.0 + 1e-6) {
    int dom = key.g >= key.r && key.g >= key.b ? 1 : key.b >= key.r ? 2 : 0;
    float other = dom == 1 ? (c.r + c.b) * 0.5 : dom == 2 ? (c.r + c.g) * 0.5 : (c.g + c.b) * 0.5;
    if (col[dom] > other) col[dom] = col[dom] - (col[dom] - other) * k.z * k.w;
  }
  o = vec4(col, c.a * alpha); }`,
  // один проход box blur по оси dir радиусом r (край — повтор крайнего пикселя)
  box: HEAD + `uniform vec2 dir; uniform int r;
void main() { vec2 px = dir / vec2(textureSize(src, 0)); vec4 acc = vec4(0.0);
  for (int k = -r; k <= r; k++) acc += texture(src, clamp(uv + px * float(k), vec2(0.0), vec2(1.0)));
  o = acc / float(2 * r + 1); }`,
}

interface Ctx {
  canvas: HTMLCanvasElement
  gl: WebGL2RenderingContext
  progs: Record<string, WebGLProgram>
  locs: Record<string, Record<string, WebGLUniformLocation | null>>
  tex: WebGLTexture[] // 0 — исходный слой, 1/2 — промежуточные
  fbo: WebGLFramebuffer[]
  tab: WebGLTexture
  w: number
  h: number
}

let ctx: Ctx | null = null
let broken = false
// ограниченные LRU-кэши 3D LUT и грейдов с освобождением GPU-текстур (без утечек VRAM и без пересчёта на кроссфейде)
const MAX_CUBES = 16
const MAX_GRADES = 8
const cubes = new Map<Lut3D, WebGLTexture>()
const gradeCubes = new Map<Lut3D, WebGLTexture>()

function compile(gl: WebGL2RenderingContext, fs: string): WebGLProgram {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
    return s
  }
  const p = gl.createProgram()!
  gl.attachShader(p, mk(gl.VERTEX_SHADER, VS))
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs))
  gl.bindAttribLocation(p, 0, 'p')
  gl.linkProgram(p)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link')
  return p
}

function tex2d(gl: WebGL2RenderingContext, filter: number) {
  const t = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, t)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return t
}

function init(): Ctx | null {
  if (ctx || broken) return ctx
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, alpha: true, antialias: false, depth: false, preserveDrawingBuffer: true })
    if (!gl) throw new Error('нет WebGL2')
    const progs: Record<string, WebGLProgram> = {}
    const locs: Record<string, Record<string, WebGLUniformLocation | null>> = {}
    const uniformNames: Record<string, string[]> = {
      copy: ['src'],
      matrix: ['src', 'm', 'off'],
      lut: ['src', 'tab'],
      lut3d: ['src', 'cube', 'n', 'mixv'],
      chroma: ['src', 'key', 'k'],
      box: ['src', 'dir', 'r'],
    }
    for (const [k, fs] of Object.entries(FS)) {
      const p = compile(gl, fs)
      progs[k] = p
      locs[k] = Object.fromEntries((uniformNames[k] ?? []).map((u) => [u, gl.getUniformLocation(p, u)]))
    }
    const vb = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, vb)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    const tex = [tex2d(gl, gl.NEAREST), tex2d(gl, gl.NEAREST), tex2d(gl, gl.NEAREST)]
    const fbo = [null, gl.createFramebuffer()!, gl.createFramebuffer()!] as WebGLFramebuffer[]
    const tab = tex2d(gl, gl.NEAREST)
    ctx = { canvas, gl, progs, locs, tex, fbo, tab, w: 0, h: 0 }
  } catch (e) {
    console.warn('GPU-превью недоступно:', e)
    broken = true
    ctx = null
  }
  return ctx
}

function resize(c: Ctx, w: number, h: number) {
  if (c.w === w && c.h === h) return
  const { gl } = c
  c.canvas.width = w
  c.canvas.height = h
  for (const i of [1, 2]) {
    gl.bindTexture(gl.TEXTURE_2D, c.tex[i])
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, c.fbo[i])
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, c.tex[i], 0)
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  c.w = w
  c.h = h
}

function cubeTex(c: Ctx, l: Lut3D, temp = false): WebGLTexture {
  const pool = temp ? gradeCubes : cubes
  const limit = temp ? MAX_GRADES : MAX_CUBES
  const hit = pool.get(l)
  if (hit) {
    pool.delete(l)
    pool.set(l, hit)
    return hit
  }
  const { gl } = c
  // таблица → RGB8 n³ (значения LUT уже в своём диапазоне; входные — 0..1)
  const n = l.n
  const data = new Uint8Array(n * n * n * 3)
  const o = [0, 0, 0]
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        lutSample(l, r / (n - 1), g / (n - 1), b / (n - 1), o)
        const i = (r + g * n + b * n * n) * 3
        data[i] = Math.round(Math.min(1, Math.max(0, o[0])) * 255)
        data[i + 1] = Math.round(Math.min(1, Math.max(0, o[1])) * 255)
        data[i + 2] = Math.round(Math.min(1, Math.max(0, o[2])) * 255)
      }
  let t: WebGLTexture
  if (pool.size >= limit) {
    const oldest = pool.keys().next().value!
    t = pool.get(oldest)!
    pool.delete(oldest)
  } else {
    t = gl.createTexture()!
  }
  gl.bindTexture(gl.TEXTURE_3D, t)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, n, n, n, 0, gl.RGB, gl.UNSIGNED_BYTE, data)
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  pool.set(l, t)
  return t
}

/** Выполнима ли цепочка на видеокарте (все LUT загружены). */
function supported(ops: NativeOp[]) {
  return ops.every((op) => op.k !== 'lut3d' || !!lutFor(op.path))
}

/**
 * Применить эффекты к содержимому canvas на видеокарте. false — не получилось (вызвать расчёт на процессоре).
 */
export function applyFxGpu(canvas: HTMLCanvasElement, fx: Fx[], scale: number): boolean {
  const ops = nativeOps(fx, scale)
  if (!ops || !supported(ops)) return false
  if (!ops.length) return true
  const c = init()
  if (!c) return false
  const { gl } = c
  const W = canvas.width
  const H = canvas.height
  try {
    resize(c, W, H)
    gl.viewport(0, 0, W, H)
    // слой → текстура 0 (без умножения на альфу, переворот по Y — чтобы итог в canvas был прямым)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, c.tex[0])
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    // проходы: каждый читает cur и пишет в следующий буфер; последний — в сам canvas WebGL
    const passes: { prog: string; set: (loc: Record<string, WebGLUniformLocation | null>) => void }[] = []
    for (const op of ops) {
      if (op.k === 'matrix') {
        const m = op.m
        passes.push({
          prog: 'matrix',
          set: (loc) => {
            // mat3 в GLSL — по столбцам
            gl.uniformMatrix3fv(loc.m, false, [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]])
            gl.uniform3f(loc.off, m[3], m[7], m[11])
          },
        })
      } else if (op.k === 'lut') {
        const data = new Uint8Array(256 * 4)
        for (let i = 0; i < 256; i++) {
          data[i * 4] = op.r[i]
          data[i * 4 + 1] = op.g[i]
          data[i * 4 + 2] = op.b[i]
          data[i * 4 + 3] = 255
        }
        passes.push({
          prog: 'lut',
          set: (loc) => {
            gl.activeTexture(gl.TEXTURE1)
            gl.bindTexture(gl.TEXTURE_2D, c.tab)
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data)
            gl.uniform1i(loc.tab, 1)
            gl.activeTexture(gl.TEXTURE0)
          },
        })
      } else if (op.k === 'lut3d') {
        const l = lutFor(op.path)!
        passes.push({
          prog: 'lut3d',
          set: (loc) => {
            gl.activeTexture(gl.TEXTURE2)
            gl.bindTexture(gl.TEXTURE_3D, cubeTex(c, l, op.path.startsWith('grade:')))
            gl.uniform1i(loc.cube, 2)
            gl.uniform1f(loc.n, l.n)
            gl.uniform1f(loc.mixv, op.m[0])
            gl.activeTexture(gl.TEXTURE0)
          },
        })
      } else if (op.k === 'chroma') {
        const m = op.m
        passes.push({
          prog: 'chroma',
          set: (loc) => {
            gl.uniform3f(loc.key, m[0], m[1], m[2])
            gl.uniform4f(loc.k, m[3], m[4], m[5], Math.max(0, Math.min(1, m[6])))
          },
        })
      } else if (op.k === 'blur') {
        const r = op.radius
        for (let i = 0; i < 3; i++)
          for (const d of [
            [1, 0],
            [0, 1],
          ])
            passes.push({
              prog: 'box',
              set: (loc) => {
                gl.uniform2f(loc.dir, d[0], d[1])
                gl.uniform1i(loc.r, r)
              },
            })
      }
    }
    let cur = 0
    passes.forEach((ps, i) => {
      const last = i === passes.length - 1
      const dst = last ? -1 : cur === 1 ? 2 : 1
      gl.bindFramebuffer(gl.FRAMEBUFFER, last ? null : c.fbo[dst])
      const p = c.progs[ps.prog]
      const loc = c.locs[ps.prog]
      gl.useProgram(p)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, c.tex[cur])
      gl.uniform1i(loc.src, 0)
      ps.set(loc)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      cur = dst
    })
    // результат → обратно в слой
    const c2 = canvas.getContext('2d')!
    c2.save()
    c2.setTransform(1, 0, 0, 1, 0, 0)
    c2.globalCompositeOperation = 'copy'
    c2.drawImage(c.canvas, 0, 0)
    c2.restore()
    return true
  } catch (e) {
    console.warn('GPU-превью: ошибка, переход на процессор', e)
    broken = true
    return false
  }
}

/** Доступно ли GPU-превью (для настроек и проверки). */
export const gpuAvailable = () => !!init()
