import type { ChannelMode, TLEvent } from '@/store/types'

export const channelNames:Record<ChannelMode,string>={
  stereo:'Исходные каналы',left:'Левый в оба',right:'Правый в оба',mono:'Сумма в моно',swap:'Поменять местами',
}

type AudioOptions=Pick<TLEvent,'pitch'|'preservePitch'|'rate'|'channels'|'invertPhase'>
export function pitchFactor(e:AudioOptions) {
  return 2**((e.pitch??0)/12) / (e.preservePitch && e.rate && e.rate>0 ? e.rate : 1)
}

export function mapChannels(src:Float32Array[],mode:ChannelMode):Float32Array[] {
  const [l,r=l]=src
  if(mode==='stereo')return src
  if(mode==='swap')return [r,l]
  if(mode==='left')return [l,l]
  if(mode==='right')return [r,r]
  const mono=new Float32Array(l.length)
  for(let i=0;i<mono.length;i++)mono[i]=(l[i]+r[i])*.5
  return [mono,mono]
}

// При повышении тона подавляем составляющие выше новой частоты Найквиста.
function lowpass(samples:Float32Array,ratio:number) {
  if(ratio<=1)return samples
  const out=new Float32Array(samples.length)
  const w=Math.PI*.94/ratio,c=Math.cos(w),s=Math.sin(w)
  for(const q of [.5411961,1.306563]){
    const a=s/(2*q),b0=(1-c)*.5/(1+a),a1=-2*c/(1+a),a2=(1-a)/(1+a)
    let p=0,pp=0,y=0,yy=0
    for(let i=0;i<samples.length;i++){
      const v=samples[i]
      const f=b0*(v+2*p+pp)-a1*y-a2*yy
      out[i]=f
      pp=p;p=v;yy=y;y=f
    }
    samples=out
  }
  return out
}

function cubic(data:Float32Array,t:number) {
  const i=Math.floor(t),u=t-i
  const a=data[i-1]??data[0], b=data[i]??data[data.length-1], c=data[i+1]??b,d=data[i+2]??c
  return b+.5*u*(c-a+u*(2*a-5*b+4*c-d+u*(3*(b-c)+d-a)))
}

// WSOLA. Один сдвиг для всех каналов сохраняет фазу стереопары.
// Поиск сначала по разреженной сетке, затем с точностью до отсчёта.
function aligned(ref:Float32Array,base:number,ideal:number,limit:number,radius:number,overlap:number){
  const lo=Math.max(0,ideal-radius),hi=Math.min(limit,ideal+radius)
  const step=Math.max(1,Math.floor(overlap/60))
  let refPower=0
  for(let i=0;i<overlap;i+=step){const a=ref[base+i];refPower+=a*a}
  if(refPower<1e-10)return ideal
  let best=ideal,score=-Infinity
  function test(pos:number){
    let energy=1e-14,cross=0
    for(let i=0;i<overlap;i+=step){
      const x=ref[pos+i]
      energy+=x*x
      cross+=x*ref[base+i]
    }
    const value=cross/Math.sqrt(energy*refPower)-.022*((pos-ideal)/radius)**2
    if(value>score){best=pos;score=value}
  }
  const stride=Math.max(1,Math.round(radius/125))
  test(ideal)
  for(let k=lo;k<=hi;k+=stride)test(k)
  const first=best
  for(let k=Math.max(lo,first-stride);k<=Math.min(hi,first+stride);k++)test(k)
  return best
}

// Две несвязанные записи (типичный вариант с двумя микрофонами) требуют
// собственного выравнивания. Для общей стереосцены оставляем один сдвиг.
function dualMono(l:Float32Array,r:Float32Array,rate:number){
  if(l===r||l.length<rate*.08)return false
  const block=Math.round(rate*.08)
  let tested=0
  for(let b=0;b+block<=l.length;b+=Math.max(block,Math.floor(l.length/6))){
    let energyL=0,energyR=0
    const lag=Math.max(2,Math.round(rate*.001))
    for(let i=lag;i<block-lag;i+=3){
      energyL+=l[b+i]**2;energyR+=r[b+i]**2
    }
    const norm=Math.sqrt(energyL*energyR)
    if(norm<1e-8)continue
    for(let d=-lag;d<=lag;d+=2){
      let cross=0
      for(let i=lag;i<block-lag;i+=3)cross+=l[b+i]*r[b+i+d]
      if(Math.abs(cross)>.18*norm)return false
    }
    tested++
  }
  return tested>0
}

export function transpose(source:Float32Array[],output:Float32Array[],sampleRate:number,ratio:number) {
  const n=source[0].length
  if(!Number.isFinite(ratio)||ratio<=0)throw Error('Неверная высота звука')
  if(Math.abs(ratio-1)<1e-7||n<16){
    for(let c=0;c<output.length;c++)output[c].set(source[c])
    return
  }
  if(source.length===2&&dualMono(source[0],source[1],sampleRate)){
    for(let c=0;c<2;c++)transpose([source[c]],[output[c]],sampleRate,ratio)
    return
  }
  const src=source.map(s=>lowpass(s,ratio))
  const hop=Math.max(1,Math.floor(Math.min(.020*sampleRate,n/4)/Math.max(1,ratio)))
  const blend=Math.max(1,Math.floor(hop*.65))
  const radius=Math.max(1,Math.round(.010*sampleRate))
  const window=Float32Array.from({length:blend},(_,i)=>.5-.5*Math.cos(Math.PI*(i+1)/(blend+1)))
  const inputHop=Math.floor(hop*ratio)
  const overlap=Math.max(1,Math.floor(blend*ratio))
  let previous=0
  for(let start=0;start<n;start+=hop) {
    const count=Math.min(hop+blend,n-start)
    const limit=Math.max(0,n-Math.ceil(count*ratio))
    const ideal=Math.min(start,limit)
    const at=Math.min(n-overlap,previous+inputHop)
    let ref=0,energy=0
    for(let c=0;c<src.length;c++){
      let total=0
      for(let i=0;i<overlap;i+=13){const v=src[c][at+i];total+=v*v}
      if(total>energy){ref=c;energy=total}
    }
    const offset=start===0 ? 0 : aligned(src[ref],at,ideal,limit,radius,overlap)
    for(let c=0;c<src.length;c++){
      const input=src[c],out=output[c]
      for(let i=0;i<count;i++){
        const v=cubic(input,offset+i*ratio)
        const j=start+i
        out[j]=start&&i<blend ? out[j]+(v-out[j])*window[i] : v
      }
    }
    previous=offset
  }
}

const cache=new WeakMap<AudioBuffer,{key:string;value:AudioBuffer}>()
export function eventBuffer(ctx:BaseAudioContext,raw:AudioBuffer,e:AudioOptions) {
  const ratio=pitchFactor(e)
  const mode=e.channels??'stereo'
  if(mode==='stereo'&&Math.abs(ratio-1)<1e-7)return raw
  const key=mode+'/'+ratio
  const found=cache.get(raw)
  if(found?.key===key)return found.value
  const channels=mapChannels(Array.from({length:raw.numberOfChannels},(_,c)=>raw.getChannelData(c)),mode)
  const value=ctx.createBuffer(channels.length,raw.length,raw.sampleRate)
  transpose(channels,channels.map((_,c)=>value.getChannelData(c)),raw.sampleRate,ratio)
  cache.set(raw,{key,value})
  return value
}
