import { useState } from 'react'
import type { Infer, RendererProps } from '../../src/client.ts'
import { describeDay, type forecast } from './schema.ts'
import { css } from './style.client.ts'

function Sky({ icon, large = false }: { icon: string, large?: boolean }) {
  const sun = icon === 'sun' || icon === 'partly'
  return <svg aria-hidden="true" className={large ? 'wf-sky' : 'wf-icon'} viewBox="0 0 80 70" fill="none">
    {sun && <g transform={icon === 'partly' ? 'translate(9 -6) scale(.88)' : ''}>
      <circle cx="40" cy="35" r="27" fill="#ffd066" opacity=".26"/>
      <circle cx="40" cy="35" r="19" fill="#ffbb44"/>
      <circle cx="39" cy="33" r="17" fill="#ffdb72"/>
      {Array.from({ length: 8 }, (_, i) => <path key={i} d="M40 5v4" stroke="#ffbf54" strokeLinecap="round" strokeWidth="4" transform={`rotate(${45*i} 40 35)`}/>)}
    </g>}
    {icon !== 'sun' && <g transform={icon === 'partly' ? 'translate(0 13) scale(.92)' : ''}>
      <path fill={large ? '#c4ddfb' : '#92b4e3'} d="M23 43a12 12 0 0 1 0-24 19 19 0 0 1 36 3 11 11 0 0 1 1 22Z"/>
      <path fill={large ? '#fff' : '#c3daf6'} d="M17 48a10 10 0 0 1 0-20 16 16 0 0 1 30-2 12 12 0 1 1 5 22Z"/>
      {icon === 'storm' && <path fill="#ffbe44" d="M39 37 27 54h9l-3 14 18-20h-9l6-11Z"/>}
      {icon === 'rain' && <path d="M25 53l-4 8m20-8-6 12m22-12-4 8" stroke={large ? '#cbeeff' : '#468afa'} strokeWidth="5" strokeLinecap="round"/>}
      {icon === 'snow' && [22,39,56].map(x => <circle key={x} cx={x} cy="57" r="4" fill="#84c4ed"/>)}
      {icon === 'fog' && <path d="M16 54h43m-30 8h31" stroke="#b4c7dd" strokeWidth="4" strokeLinecap="round"/>}
    </g>}
  </svg>
}

function weekday(date: string) {
  return '周' + '日一二三四五六'[new Date(date).getUTCDay()]
}

export function WeatherCard({ data, selected, saveSelection }: RendererProps<Infer<typeof forecast>>) {
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const day = data.days[index]
  const min = Math.min(...data.days.map(d => d.low))
  const range = Math.max(1, Math.max(...data.days.map(d => d.high)) - min)
  const id = `${data.city}/${day.date}`
  const added = selected?.some(item => item.id === id)
  async function toggle() {
    if (!saveSelection || busy) return
    setBusy(true)
    setError('')
    try {
      await saveSelection(added ? [] : [{ id, label: `${data.city} · ${describeDay(day)}，最大风速 ${day.wind} km/h` }])
    } catch (err) {
      setError(err instanceof Error ? err.message : '选中失败')
    } finally {
      setBusy(false)
    }
  }

  const updated = new Date(data.updatedAt).toLocaleString('zh-CN', {
    timeZone: data.timezone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  })
  const live = data.source === 'Open-Meteo'
  return <article className="wf" aria-label={data.city + '天气预报'}>
    <style>{css}</style>
    <header className={'wf-hero wf-' + day.icon}>
      <svg className="wf-hills" viewBox="0 0 470 86" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 70Q112 17 256 52T470 8V86H0" fill="#fff" opacity=".12"/>
        <path d="M0 82Q100 65 199 72T370 54T470 46V86H0" fill="#244aa1" opacity=".15"/>
      </svg>
      <Sky icon={day.icon} large />
      <div className="wf-place">{data.city} {!live && <small>离线样例</small>}</div>
      <div className="wf-date">{day.date.slice(5).replace('-', ' 月 ')} 日 · {weekday(day.date)}</div>
      <div className="wf-temp"><b>{day.high}°</b><span> / {day.low}°</span> <strong>{day.condition}</strong></div>
      <div className="wf-metrics"><span>降水概率 {day.rain}%</span><span>最大风速 {day.wind} km/h</span></div>
    </header>
    <div className="wf-days">
      <div className="wf-caption"><strong>{data.days.length} 天预报</strong><span>最低 / 最高 · °C</span></div>
      {data.days.map((d, i) => (
        <button type="button" key={d.date} aria-pressed={i === index} className="wf-row"
          aria-label={describeDay(d)} onClick={() => { setIndex(i); setError('') }}>
          <strong>{weekday(d.date)}</strong><span>{d.date.slice(5).replace('-', '/')}</span>
          <Sky icon={d.icon}/><span className="wf-condition">{d.condition}</span>
          <span className="wf-low">{d.low}°</span>
          <span className="wf-track"><i style={{
            left: (d.low - min) / range * 100 + '%', right: (1 - (d.high - min) / range) * 100 + '%',
          }}/></span>
          <strong>{d.high}°</strong>
        </button>
      ))}
    </div>
    <footer>
      <div>{live ? <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo ↗</a> : data.source}
        <br/>当地 {updated} 获取</div>
      {saveSelection && <button type="button" className="wf-add" disabled={busy} onClick={() => void toggle()}>
        {busy ? '保存中…' : added ? '移出对话' : '＋ 加入对话'}
      </button>}
    </footer>
    {error && <p role="alert">{error}</p>}
  </article>
}
