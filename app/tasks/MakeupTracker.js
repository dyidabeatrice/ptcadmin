'use client'
import { useState, useEffect } from 'react'
import { fetchJSON, saveJSON } from '../lib/fetchJSON'
import { sessionTypeLabel } from '../lib/labels'

const WEEK_OPTIONS = [2, 4, 6, 8]
const STORAGE_KEY = 'ptc_makeup_weeks'

const REASONS = {
  client: { label: 'Client absent', bg: '#FDE8E8', color: '#8A1C1C' },
  therapist: { label: 'Therapist absent', bg: '#E6F1FB', color: '#0f4c81' },
}

// 'week_2026_11_30' -> Date (local) for that Monday
function weekKeyToMonday(key) {
  const [y, m, d] = key.replace('week_', '').split('_').map(Number)
  return new Date(y, m - 1, d)
}

function weekHeading(key, position) {
  const monday = weekKeyToMonday(key)
  const saturday = new Date(monday)
  saturday.setDate(monday.getDate() + 5)
  const from = monday.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const to = saturday.getMonth() === monday.getMonth()
    ? saturday.getDate()
    : saturday.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const when = position === 0 ? 'This week' : position === 1 ? 'Last week' : `${position} weeks ago`
  return `${when} · ${from}–${to}`
}

function timeRange(s) {
  if (!s.time_start) return ''
  return s.time_end ? `${s.time_start}–${s.time_end}` : s.time_start
}

function shortDay(s) {
  return s.day ? `${s.day.slice(0, 3)}, ${s.date.replace(/, \d{4}$/, '')}` : s.date
}

export default function MakeupTracker({ clients = [] }) {
  const [weeks, setWeeks] = useState(null) // set on mount from this browser's saved choice
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [filter, setFilter] = useState('all')
  const [showMadeUp, setShowMadeUp] = useState(false)
  const [drafting, setDrafting] = useState(null)

  // Remember the "Keep for" choice on this browser (best effort)
  useEffect(() => {
    let saved = 4
    try {
      const stored = parseInt(localStorage.getItem(STORAGE_KEY), 10)
      if (WEEK_OPTIONS.includes(stored)) saved = stored
    } catch {}
    setWeeks(saved)
  }, [])

  useEffect(() => { if (weeks) load(weeks) }, [weeks])

  async function load(w) {
    setLoading(true)
    setLoadError(false)
    const json = await fetchJSON(`/api/makeups?weeks=${w}`)
    if (json.success) setData(json.data)
    else setLoadError(true)
    setLoading(false)
  }

  function changeWeeks(w) {
    setWeeks(w)
    try { localStorage.setItem(STORAGE_KEY, String(w)) } catch {}
  }

  async function draftMessage(clientName, key) {
    setDrafting(key)
    const client = clients.find(c => c.name === clientName)
    const json = await saveJSON('/api/messages', 'POST', {
      action: 'create_draft',
      client_name: clientName,
      psid: client?.psid || '',
      type: 'makeup',
      message: `Hello po! Pwede po ba si ${clientName} for make up on **DATE & TIME** with T. **THERAPIST**. Please confirm as soon as possible.`
    }, 'Draft message')
    setDrafting(null)
    if (json.success) alert('Make-up message added to drafts!')
  }

  const pending = data?.pending || []
  const madeUp = data?.made_up || []
  const counts = {
    all: pending.length,
    client: pending.filter(p => p.reason === 'client').length,
    therapist: pending.filter(p => p.reason === 'therapist').length,
  }
  const shown = filter === 'all' ? pending : pending.filter(p => p.reason === filter)

  // Group: week (newest first) -> client
  const weekKeys = data?.week_keys || []
  const groups = weekKeys.map((key, position) => {
    const inWeek = shown.filter(p => p.week_key === key)
    const byClient = {}
    inWeek.forEach(p => { (byClient[p.client_name] ||= []).push(p) })
    return { key, position, clients: Object.entries(byClient).sort(([a], [b]) => a.localeCompare(b)) }
  }).filter(g => g.clients.length > 0)

  const chip = active => ({
    padding: '6px 12px', borderRadius: '16px', cursor: 'pointer', fontSize: '12px', fontWeight: '600',
    border: active ? '1px solid #0f4c81' : '1px solid #ddd',
    background: active ? '#E6F1FB' : 'white',
    color: active ? '#0f4c81' : '#555'
  })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: '12px' }}>
        <div>
          <div style={{ fontSize: '18px', fontWeight: '700', color: '#0f4c81' }}>Make-ups needed</div>
          <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>
            Missed sessions from the last <strong>{weeks || 4} weeks</strong> with no extra session attended since.
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
          <button onClick={() => setFilter('all')} style={chip(filter === 'all')}>All · {counts.all}</button>
          <button onClick={() => setFilter('client')} style={chip(filter === 'client')}>Client absent · {counts.client}</button>
          <button onClick={() => setFilter('therapist')} style={chip(filter === 'therapist')}>Therapist absent · {counts.therapist}</button>
          <label style={{ fontSize: '12px', color: '#666', display: 'flex', alignItems: 'center', gap: '6px', marginLeft: '6px' }}>
            Keep for
            <select value={weeks || 4} onChange={e => changeWeeks(Number(e.target.value))}
              style={{ padding: '5px 8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '12px', background: 'white' }}>
              {WEEK_OPTIONS.map(w => <option key={w} value={w}>{w} weeks</option>)}
            </select>
          </label>
          <button onClick={() => weeks && load(weeks)} disabled={loading} style={{ ...chip(false), opacity: loading ? 0.6 : 1 }}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
      </div>

      {loadError ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#791F1F', background: '#FCEBEB', borderRadius: '12px' }}>
          Couldn't load make-ups. <button onClick={() => weeks && load(weeks)} style={{ background: 'none', border: 'none', color: '#0f4c81', textDecoration: 'underline', cursor: 'pointer', fontSize: 'inherit' }}>Tap to retry</button>
        </div>
      ) : loading && !data ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#999' }}>Loading...</div>
      ) : groups.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#999', background: '#f8f9fa', borderRadius: '12px' }}>
          No make-ups needed{filter !== 'all' ? ' in this filter' : ''} 🎉
        </div>
      ) : groups.map(g => (
        <div key={g.key} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
            <div style={{ fontSize: '12px', fontWeight: '700', color: '#0f4c81', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              {weekHeading(g.key, g.position)}
            </div>
            {g.position === weeks - 1 && (
              <span style={{ fontSize: '11px', fontWeight: '600', background: '#FAEEDA', color: '#633806', border: '1px solid #EF9F27', borderRadius: '4px', padding: '2px 6px' }}>
                Drops off the list next week
              </span>
            )}
          </div>

          {g.clients.map(([clientName, sessions]) => {
            const key = `${g.key}|${clientName}`
            const reasons = [...new Set(sessions.map(s => s.reason))]
            return (
              <div key={key} style={{ background: 'white', border: '1px solid #e0e0e0', borderRadius: '12px', padding: '12px 14px', display: 'flex', flexWrap: 'wrap', gap: '12px', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0, flex: '1 1 380px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '14px' }}>{clientName}</strong>
                    {reasons.map(r => (
                      <span key={r} style={{ fontSize: '11px', fontWeight: '600', background: REASONS[r].bg, color: REASONS[r].color, borderRadius: '4px', padding: '2px 6px' }}>{REASONS[r].label}</span>
                    ))}
                    {sessions.length > 1 && <span style={{ fontSize: '11px', fontWeight: '600', color: '#666' }}>{sessions.length} to make up</span>}
                  </div>
                  {sessions.map(s => (
                    <div key={s.id} style={{ fontSize: '13px', color: '#3e4954' }}>
                      Missed <strong>{shortDay(s)}</strong>{timeRange(s) && ` · ${timeRange(s)}`} · {sessionTypeLabel(s.session_type) || 'Session'} · {s.therapist}
                    </div>
                  ))}
                </div>
                <button onClick={() => draftMessage(clientName, key)} disabled={drafting === key} style={{
                  minHeight: '36px', padding: '6px 12px', borderRadius: '6px', border: '1px solid #C9B8C4',
                  background: '#F5EFF3', color: '#4a2d42', cursor: 'pointer', fontSize: '12px', fontWeight: '600',
                  opacity: drafting === key ? 0.6 : 1
                }}>{drafting === key ? 'Drafting…' : 'Draft make-up message'}</button>
              </div>
            )
          })}
        </div>
      ))}

      {madeUp.length > 0 && (
        <div style={{ background: 'white', border: '1px solid #e0e0e0', borderRadius: '12px', overflow: 'hidden' }}>
          <button onClick={() => setShowMadeUp(v => !v)} aria-expanded={showMadeUp} style={{
            width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 14px',
            border: 'none', background: '#F0F7EC', color: '#27500A', fontSize: '13px', fontWeight: '700', cursor: 'pointer', textAlign: 'left'
          }}>
            Made up recently · {madeUp.length}<span style={{ fontSize: '12px' }}>{showMadeUp ? '▼' : '▶'}</span>
          </button>
          {showMadeUp && (
            <div style={{ padding: '4px 14px 12px' }}>
              {[...madeUp].reverse().map((m, i) => (
                <div key={m.id} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px', padding: '10px 0', borderTop: i ? '1px solid #eef1f3' : 'none', fontSize: '13px' }}>
                  <div>
                    <strong>{m.client_name}</strong> · missed {shortDay(m)} {sessionTypeLabel(m.session_type)}
                    {m.reason === 'therapist' && <span style={{ color: '#0f4c81', fontWeight: '600' }}> (therapist absent)</span>}
                  </div>
                  <div style={{ color: '#3e4954' }}>
                    Made up <strong>{shortDay(m.made_up_by)}</strong>{m.made_up_by.time_start && `, ${m.made_up_by.time_start}`} · {sessionTypeLabel(m.made_up_by.session_type)} · {m.made_up_by.therapist}{' '}
                    {m.made_up_by.how === 'MU'
                      ? <span style={{ fontSize: '10px', fontWeight: '700', background: '#C9B8C4', color: '#4a2d42', borderRadius: '3px', padding: '1px 4px' }}>MU</span>
                      : <span style={{ fontSize: '11px', color: '#666' }}>· not in regular schedule</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div style={{ fontSize: '12px', lineHeight: 1.6, color: '#666', background: 'white', border: '1px dashed #ddd', borderRadius: '8px', padding: '10px 12px' }}>
        <strong style={{ color: '#3e4954' }}>How it's counted:</strong> a session counts as missed when the client is marked Absent, or the therapist was marked absent that day.
        It's cleared once the client <em>attends</em> (marked Present) an extra session — one that isn't in their regular weekly schedule, or that's tagged MU — with any therapist, on or after the missed date.
        Each extra session clears one missed session, oldest first. Missed sessions older than the "Keep for" window drop off the list.
      </div>
    </div>
  )
}