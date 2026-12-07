'use client'
import { useState } from 'react'
import { fetchJSON, saveJSON } from '../lib/fetchJSON'
import { sessionTypeLabel } from '../lib/labels'

const WEEKS_SHOWN = 3

const ABSENCE = {
  client: { label: 'Client', bg: '#FDE8E8', color: '#8A1C1C' },
  therapist: { label: 'Therapist', bg: '#E6F1FB', color: '#0f4c81' },
}

// This week's Monday and the ones before it, using Philippine time.
// Returns [{ key: 'week_2026_12_07', heading: 'This week · Dec 7–12' }, ...]
function recentWeeks(count) {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000)
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const monday = new Date(today)
  monday.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7))
  const fmt = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return Array.from({ length: count }, (_, i) => {
    const mon = new Date(monday)
    mon.setUTCDate(monday.getUTCDate() - 7 * i)
    const sat = new Date(mon)
    sat.setUTCDate(mon.getUTCDate() + 5)
    const key = `week_${mon.getUTCFullYear()}_${String(mon.getUTCMonth() + 1).padStart(2, '0')}_${String(mon.getUTCDate()).padStart(2, '0')}`
    const to = sat.getUTCMonth() === mon.getUTCMonth() ? sat.getUTCDate() : fmt(sat)
    const when = i === 0 ? 'This week' : i === 1 ? 'Last week' : `${i} weeks ago`
    return { key, heading: `${when} · ${fmt(mon)}–${to}` }
  })
}

const shortDate = d => String(d || '').replace(/, \d{4}$/, '')
const dayLabel = s => s.day ? `${s.day.slice(0, 3)}, ${shortDate(s.date)}` : shortDate(s.date)
const timeRange = s => s.time_start ? (s.time_end ? `${s.time_start}–${s.time_end}` : s.time_start) : ''

const th = { fontSize: '11px', fontWeight: '700', color: '#666', textTransform: 'uppercase', letterSpacing: '0.04em', textAlign: 'left', padding: '8px 10px', borderBottom: '1px solid #e0e0e0', background: '#f8f9fa' }
const td = { fontSize: '13px', padding: '9px 10px', borderBottom: '1px solid #f0f0f0', verticalAlign: 'top' }

export default function MakeupTracker({ clients = [] }) {
  const [weeks] = useState(() => recentWeeks(WEEKS_SHOWN))
  const [open, setOpen] = useState({})          // weekKey -> true when expanded
  const [byWeek, setByWeek] = useState({})      // weekKey -> { loading, error, exists, rows }
  const [hideChecked, setHideChecked] = useState({})
  const [busy, setBusy] = useState(null)        // id of the row being saved / drafted

  async function load(weekKey) {
    setByWeek(prev => ({ ...prev, [weekKey]: { ...(prev[weekKey] || {}), loading: true, error: false } }))
    const json = await fetchJSON(`/api/makeups?week=${weekKey}`)
    setByWeek(prev => ({
      ...prev,
      [weekKey]: json.success
        ? { loading: false, error: false, exists: json.data.exists, rows: json.data.rows }
        : { ...(prev[weekKey] || {}), loading: false, error: true }
    }))
  }

  function toggleWeek(weekKey) {
    const willOpen = !open[weekKey]
    setOpen(prev => ({ ...prev, [weekKey]: willOpen }))
    if (willOpen && !byWeek[weekKey]?.rows) load(weekKey)
  }

  function setRow(weekKey, id, changes) {
    setByWeek(prev => ({
      ...prev,
      [weekKey]: { ...prev[weekKey], rows: prev[weekKey].rows.map(r => r.id === id ? { ...r, ...changes } : r) }
    }))
  }

  async function toggleMadeUp(weekKey, row) {
    const done = !row.made_up
    setBusy(row.id)
    setRow(weekKey, row.id, { made_up: done ? '…' : '' })
    const json = await saveJSON('/api/makeups', 'PATCH', { week_key: weekKey, session_id: row.id, done }, 'Updating make-up')
    setRow(weekKey, row.id, { made_up: json.success ? json.data.made_up : row.made_up })
    setBusy(null)
  }

  async function draftMessage(row) {
    setBusy(`draft-${row.id}`)
    const client = clients.find(c => c.name === row.client_name)
    const json = await saveJSON('/api/messages', 'POST', {
      action: 'create_draft',
      client_name: row.client_name,
      psid: client?.psid || '',
      type: 'makeup',
      message: `Hello po! Pwede po ba si ${row.client_name} for make up on **DATE & TIME** with T. **THERAPIST**. Please confirm as soon as possible.`
    }, 'Draft message')
    setBusy(null)
    if (json.success) alert('Make-up message added to drafts!')
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div>
        <div style={{ fontSize: '18px', fontWeight: '700', color: '#0f4c81' }}>Make-ups</div>
        <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>Missed sessions per week. Tick a row once the make-up is done.</div>
      </div>

      {weeks.map(({ key, heading }) => {
        const state = byWeek[key] || {}
        const rows = state.rows || []
        const doneCount = rows.filter(r => r.made_up).length
        const todo = rows.length - doneCount
        const shown = hideChecked[key] ? rows.filter(r => !r.made_up) : rows
        const isOpen = !!open[key]

        let summary = 'Tap to load'
        if (state.loading) summary = 'Loading…'
        else if (state.error) summary = "Couldn't load"
        else if (state.rows) summary = rows.length === 0 ? 'No missed sessions' : `${todo} to follow up · ${doneCount} done`

        return (
          <div key={key} style={{ background: 'white', border: '1px solid #e0e0e0', borderRadius: '12px', overflow: 'hidden' }}>
            <button onClick={() => toggleWeek(key)} aria-expanded={isOpen} style={{
              width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px',
              padding: '14px 16px', border: 'none', background: 'white', cursor: 'pointer', textAlign: 'left',
              borderBottom: isOpen ? '1px solid #e0e0e0' : 'none'
            }}>
              <span style={{ fontSize: '14px', fontWeight: '700', color: '#0f4c81' }}>{heading}</span>
              <span style={{ fontSize: '12px', color: todo > 0 && !state.loading ? '#8A1C1C' : '#888', fontWeight: todo > 0 ? '600' : '400' }}>
                {summary} {isOpen ? '▼' : '▶'}
              </span>
            </button>

            {isOpen && (
              state.error ? (
                <div style={{ padding: '1.25rem', textAlign: 'center', color: '#791F1F', background: '#FCEBEB', fontSize: '13px' }}>
                  Couldn't load this week. <button onClick={() => load(key)} style={{ background: 'none', border: 'none', color: '#0f4c81', textDecoration: 'underline', cursor: 'pointer', fontSize: 'inherit' }}>Tap to retry</button>
                </div>
              ) : state.loading && !state.rows ? (
                <div style={{ padding: '1.25rem', textAlign: 'center', color: '#999', fontSize: '13px' }}>Loading…</div>
              ) : state.exists === false ? (
                <div style={{ padding: '1.25rem', textAlign: 'center', color: '#999', fontSize: '13px' }}>This week's schedule hasn't been created yet.</div>
              ) : rows.length === 0 ? (
                <div style={{ padding: '1.25rem', textAlign: 'center', color: '#999', fontSize: '13px' }}>No missed sessions this week 🎉</div>
              ) : (
                <>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '700px' }}>
                      <thead>
                        <tr>
                          <th style={th}>Day</th><th style={th}>Client</th><th style={th}>Session</th>
                          <th style={th}>Therapist</th><th style={th}>Absence</th><th style={th}>Made up</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shown.map(r => {
                          const done = !!r.made_up
                          const muted = done ? { color: '#888' } : {}
                          return (
                            <tr key={r.id} style={{ background: done ? '#F6FBF3' : 'white' }}>
                              <td style={{ ...td, whiteSpace: 'nowrap' }}>{dayLabel(r)}</td>
                              <td style={{ ...td, ...muted }}><strong>{r.client_name}</strong></td>
                              <td style={{ ...td, ...muted }}>{[timeRange(r), sessionTypeLabel(r.session_type)].filter(Boolean).join(' · ')}</td>
                              <td style={{ ...td, ...muted }}>{r.therapist}</td>
                              <td style={td}>
                                <span style={{ fontSize: '11px', fontWeight: '600', background: ABSENCE[r.absence].bg, color: ABSENCE[r.absence].color, borderRadius: '4px', padding: '2px 6px', whiteSpace: 'nowrap' }}>
                                  {ABSENCE[r.absence].label}
                                </span>
                              </td>
                              <td style={{ ...td, whiteSpace: 'nowrap' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: '600', color: '#27500A', cursor: 'pointer' }}>
                                    <input type="checkbox" checked={done} disabled={busy === r.id}
                                      onChange={() => toggleMadeUp(key, r)}
                                      aria-label={`Mark ${r.client_name}'s ${dayLabel(r)} session as made up`}
                                      style={{ width: '18px', height: '18px', accentColor: '#3B6D11', cursor: 'pointer' }} />
                                    {done && shortDate(r.made_up)}
                                  </label>
                                  {!done && (
                                    <button onClick={() => draftMessage(r)} disabled={busy === `draft-${r.id}`} style={{
                                      minHeight: '30px', padding: '3px 8px', borderRadius: '6px', border: '1px solid #C9B8C4',
                                      background: '#F5EFF3', color: '#4a2d42', cursor: 'pointer', fontSize: '11px', fontWeight: '600',
                                      opacity: busy === `draft-${r.id}` ? 0.6 : 1
                                    }}>{busy === `draft-${r.id}` ? 'Drafting…' : 'Draft message'}</button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 16px' }}>
                    <button onClick={() => load(key)} disabled={state.loading} style={{ background: 'none', border: 'none', color: '#0f4c81', cursor: 'pointer', fontSize: '12px', padding: 0 }}>
                      {state.loading ? 'Refreshing…' : 'Refresh'}
                    </button>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#666', cursor: 'pointer' }}>
                      <input type="checkbox" checked={!!hideChecked[key]} onChange={e => setHideChecked(prev => ({ ...prev, [key]: e.target.checked }))}
                        style={{ width: '16px', height: '16px' }} />
                      Hide checked
                    </label>
                  </div>
                </>
              )
            )}
          </div>
        )
      })}
    </div>
  )
}