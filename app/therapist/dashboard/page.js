'use client'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { statusLabel, sessionTypeLabel } from '../../lib/labels'

const DAYS = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']

// "3:00 PM" -> minutes since midnight
function toMinutes(t) {
  if (!t) return 0
  const [time, period] = String(t).trim().split(' ')
  let [h, m] = time.split(':').map(Number)
  if (period === 'PM' && h !== 12) h += 12
  if (period === 'AM' && h === 12) h = 0
  return h * 60 + (m || 0)
}

// minutes since midnight -> "3:00 PM"
function fromMinutes(min) {
  let h = Math.floor(min / 60)
  const m = min % 60
  const period = h >= 12 ? 'PM' : 'AM'
  h = h % 12 || 12
  return `${h}:${String(m).padStart(2, '0')} ${period}`
}

// Recurring open slots: work hours minus regular (Master Template) sessions
// minus blocked/admin slots, keeping free stretches of 1 hour or more —
// the same rule as the admin's "Available slots". A slot admin marked
// "Open for decking" adds its note.
function computeOpenSlots(workHours, masterSlots, markedSlots) {
  const slots = []
  DAYS.forEach(day => {
    const work = workHours.find(w => w.day === day)
    if (!work) return
    const taken = [
      ...masterSlots.filter(m => m.day === day),
      ...markedSlots.filter(b => b.day === day && b.type !== 'open')
    ].map(x => [toMinutes(x.time_start), toMinutes(x.time_end)]).sort((a, b) => a[0] - b[0])
    const notes = markedSlots.filter(b => b.day === day && b.type === 'open')
    const end = toMinutes(work.time_end)
    let cursor = toMinutes(work.time_start)
    const addGap = (from, to) => {
      if (to - from < 60) return
      const note = notes.find(n => toMinutes(n.time_start) < to && toMinutes(n.time_end) > from)?.label || ''
      slots.push({ key: `${day}-${from}`, day, time_start: fromMinutes(from), time_end: fromMinutes(to), label: note })
    }
    taken.forEach(([ts, te]) => {
      if (ts > cursor) addGap(cursor, Math.min(ts, end))
      cursor = Math.max(cursor, te)
    })
    if (end > cursor) addGap(cursor, end)
  })
  return slots
}

function daysUntil(deadline) {
  if (!deadline) return null
  const d = new Date(deadline)
  const diff = Math.ceil((d - new Date()) / (1000 * 60 * 60 * 24))
  return diff
}

function ReportSection({ title, reports, borderColor, urgentBg, badgeColor, uploading, setUploading, onUploaded }) {
  if (reports.length === 0) return null
  return (
    <div style={{ background: urgentBg, border: `1px solid ${borderColor}`, borderRadius: '12px', padding: '1rem 1.25rem', marginBottom: '1rem' }}>
      <div style={{ fontWeight: '600', color: badgeColor, marginBottom: '8px', fontSize: '14px' }}>
        {title} — {reports.length} pending
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {reports.map((r, i) => {
          const days = daysUntil(r.deadline)
          const urgent = days !== null && days <= 3
          return (
            <div key={i} style={{
              background: 'white', borderRadius: '8px', padding: '10px 14px',
              border: `1px solid ${urgent ? '#F09595' : r.file_url ? '#97C459' : borderColor}`,
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px'
            }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: '500', fontSize: '13px', color: '#0f4c81' }}>{r.client_name} · {r.doc_type}</div>
                <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>Requested {r.request_date}</div>
                {r.file_url && (
                  <div style={{ fontSize: '11px', color: '#27500A', marginTop: '4px' }}>✓ Uploaded {r.uploaded_at}</div>
                )}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px', flexShrink: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <div style={{
                    fontSize: '11px', fontWeight: '600', padding: '3px 10px', borderRadius: '10px',
                    background: r.file_url ? '#EAF3DE' : urgent ? '#FCEBEB' : '#EAF3DE',
                    color: r.file_url ? '#27500A' : urgent ? '#791F1F' : '#27500A'
                  }}>
                    {r.file_url ? '✓ Uploaded' : days === null ? 'No deadline' : days < 0 ? 'Overdue' : days === 0 ? 'Due today' : `${days} day${days !== 1 ? 's' : ''} left`}
                  </div>
                  {!r.file_url && (r.status === 'Ready for Release' || r.status === 'Pending Submission') && (
                    <label style={{
                      padding: '5px 12px', borderRadius: '6px', border: 'none',
                      background: '#0f4c81', color: 'white', cursor: 'pointer',
                      fontSize: '11px', fontWeight: '500'
                    }}>
                      {uploading === r.id ? 'Uploading...' : 'Upload PDF'}
                      <input type="file" accept=".pdf" style={{ display: 'none' }}
                        disabled={uploading === r.id}
                        onChange={async e => {
                          const file = e.target.files[0]
                          if (!file) return
                          if (file.type !== 'application/pdf') return alert('Please upload a PDF file only')
                          setUploading(r.id)
                          const formData = new FormData()
                          formData.append('file', file)
                          formData.append('report_id', r.id)
                          formData.append('report_index', r.index)
                          const res = await fetch('/api/documents/upload', { method: 'POST', body: formData })
                          const json = await res.json()
                          if (json.success) {
                            alert('Report uploaded successfully!')
                            await onUploaded()
                          } else {
                            alert('Upload failed: ' + json.error)
                          }
                          setUploading(null)
                        }} />
                    </label>
                  )}
                </div>
                <div style={{ fontSize: '11px', color: '#999' }}>Due {r.deadline}</div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function TherapistDashboard() {
  const [therapistName, setTherapistName] = useState('')
  const [sessions, setSessions] = useState([])
  const [reports, setReports] = useState([])
  const [weeks, setWeeks] = useState([])
  const [selectedWeek, setSelectedWeek] = useState(null)
  const [selectedDay, setSelectedDay] = useState(() => {
    const day = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Manila', weekday: 'long' })
    return DAYS.includes(day) ? day : 'Monday'
  })
  const [loading, setLoading] = useState(true)
  const [fees, setFees] = useState({})
  const [pfReleases, setPfReleases] = useState([])

  async function confirmCut(monthKey, period, cut, currentlyConfirmed) {
    if (!currentlyConfirmed && !confirm(`Confirm that your cut of ₱${cut.toLocaleString()} for this period is correct?`)) return
    const res = await fetch('/api/therapist/pf-confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ month_key: monthKey, period, confirmed: !currentlyConfirmed })
    })
    const json = await res.json()
    if (!json.success) { alert(json.error || 'Something went wrong. Please try again.'); return }
    const today = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric' })
    setPfReleases(prev => {
      const idx = prev.findIndex(r => r.month_key === monthKey && r.period === String(period))
      if (idx !== -1) return prev.map((r, i) => i === idx ? { ...r, confirmed_at: currentlyConfirmed ? '' : today } : r)
      return currentlyConfirmed ? prev : [...prev, { month_key: monthKey, period: String(period), confirmed_at: today, released: false }]
    })
  }

  const [activeTab, setActiveTab] = useState('schedule')
  const [expandedFeeMonths, setExpandedFeeMonths] = useState(new Set())
  const [uploading, setUploading] = useState(null)
  const [announcements, setAnnouncements] = useState({})
  const [workHours, setWorkHours] = useState([])     // this therapist's rows from the therapists sheet (one per working day)
  const [markedSlots, setMarkedSlots] = useState([]) // this therapist's recurring blocked / admin / open-for-decking slots
  const [masterSlots, setMasterSlots] = useState([]) // this therapist's regular weekly sessions (Master Template)
  const router = useRouter()

  useEffect(() => {
    const name = sessionStorage.getItem('therapist_name')
    if (!name) { router.push('/therapist/login'); return }
    setTherapistName(name)
    initializePage(name)
  }, [])

  async function initializePage(name) {
    setLoading(true)
    try {
      const [weeksRes, rRes, aRes, tRes, bRes, mRes] = await Promise.all([
        fetch('/api/weeks'),
        fetch('/api/documents'),
        fetch('/api/announcements'),
        fetch('/api/therapists'),
        fetch('/api/blocked'),
        fetch('/api/master')
      ])
      const [weeksJson, rJson, aJson, tJson, bJson, mJson] = await Promise.all([weeksRes.json(), rRes.json(), aRes.json(), tRes.json(), bRes.json(), mRes.json()])
      if (mJson.success) setMasterSlots(mJson.data.filter(m => m.therapist === name))
      if (tJson.success) setWorkHours(tJson.data.filter(t => t.name === name))
      if (bJson.success) setMarkedSlots(bJson.data.filter(b => b.therapist === name && ['blocked', 'admin', 'open'].includes(b.type)))

      if (rJson.success) setReports(rJson.data.filter(r => r.therapist === name))
      if (aJson.success) setAnnouncements(aJson.data)

      const [feesRes, pfRes] = await Promise.all([
        fetch(`/api/ledger`),
        fetch(`/api/pf-releases?therapist=${encodeURIComponent(name)}`)
      ])
      const [feesJson, pfJson] = await Promise.all([feesRes.json(), pfRes.json()])
      if (feesJson.success) setFees(feesJson.data[name] || {})
      if (pfJson.success) setPfReleases(pfJson.data)

      if (weeksJson.success && weeksJson.data.length > 0) {
        setWeeks(weeksJson.data)
        const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }))
        const day = today.getDay()
        const monday = new Date(today)
        monday.setDate(today.getDate() - (day === 0 ? 6 : day - 1))
        const y = monday.getFullYear()
        const m = String(monday.getMonth() + 1).padStart(2, '0')
        const d = String(monday.getDate()).padStart(2, '0')
        const currentKey = `week_${y}_${m}_${d}`
        const current = weeksJson.data.find(w => w.key === currentKey) || weeksJson.data[weeksJson.data.length - 1]
        setSelectedWeek(current)
        await fetchSessions(current.key, name)
      }
    } catch (e) {
      console.error('init error:', e)
    }
    setLoading(false)
  }

  async function fetchSessions(weekKey, name) {
    const res = await fetch(`/api/sessions?week=${weekKey}`)
    const json = await res.json()
    if (json.success) setSessions(json.data.filter(s => s.therapist === (name || therapistName)))
  }

  async function switchWeek(week) {
    setSelectedWeek(week)
    setSessions([])
    await fetchSessions(week.key, therapistName)
  }

  async function logout() {
    sessionStorage.removeItem('therapist_name')
    await fetch('/api/therapist/auth', { method: 'DELETE' })
    router.push('/therapist/login')
  }

  const daySessions = sessions
    .filter(s => s.day === selectedDay)
    .sort((a, b) => {
      const toMin = t => {
        if (!t) return 0
        const [time, period] = t.split(' ')
        let [h, m] = time.split(':').map(Number)
        if (period === 'PM' && h !== 12) h += 12
        if (period === 'AM' && h === 12) h = 0
        return h * 60 + m
      }
      return toMin(a.time_start) - toMin(b.time_start)
    })

    const pendingReports = reports
      .filter(r => r.status !== 'Completed')
      .sort((a, b) => {
        if (!a.deadline) return 1
        if (!b.deadline) return -1
        return new Date(a.deadline) - new Date(b.deadline)
      })

  return (
    <div style={{ minHeight: '100vh', background: '#f8f9fa', fontFamily: 'sans-serif' }}>

      <nav style={{
        background: '#efefef', padding: '0 1.5rem',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        height: '56px', borderBottom: '3px solid #fcc200'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <img src="/logobig.png" alt="PTC" style={{ height: '36px', width: 'auto' }} />
          <span style={{ color: '#0f4c81', fontSize: '14px', fontWeight: '500' }}>{therapistName}</span>
        </div>
        <button onClick={logout} style={{
          background: '#0f4c81', border: '1px solid #fcc200',
          color: 'white', padding: '6px 14px', borderRadius: '6px',
          cursor: 'pointer', fontSize: '12px'
        }}>Sign out</button>
      </nav>

      <div style={{ maxWidth: '800px', margin: '0 auto', padding: '1.5rem' }}>

        {loading ? (
          <div style={{ textAlign: 'center', padding: '3rem', color: '#999' }}>Loading your schedule...</div>
        ) : (
          <>
        <ReportSection
          title="Progress Reports"
          reports={pendingReports.filter(r => r.doc_type !== 'IE Report')}
          borderColor="#EF9F27"
          urgentBg="#FAEEDA"
          badgeColor="#633806"
          uploading={uploading}
          setUploading={setUploading}
          onUploaded={async () => {
            const rRes = await fetch('/api/documents')
            const rJson = await rRes.json()
            if (rJson.success) setReports(rJson.data.filter(rep => rep.therapist === therapistName))
          }}
        />

        <ReportSection
          title="IE Reports"
          reports={pendingReports.filter(r => r.doc_type === 'IE Report')}
          borderColor="#B5D4F4"
          urgentBg="#E6F1FB"
          badgeColor="#0C447C"
          uploading={uploading}
          setUploading={setUploading}
          onUploaded={async () => {
            const rRes = await fetch('/api/documents')
            const rJson = await rRes.json()
            if (rJson.success) setReports(rJson.data.filter(rep => rep.therapist === therapistName))
          }}
        />

            <div style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', padding: '1.25rem' }}>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '1.25rem', padding: '4px', background: '#f0f0f0', borderRadius: '10px', width: 'fit-content', flexWrap: 'wrap' }}>
              {[
                { key: 'schedule', label: 'My Schedule' },
                { key: 'fees', label: 'My Fees' },
                { key: 'policies', label: 'Therapist-Center Agreement' },
                ...(announcements.therapist_reminder?.value ? [{ key: 'reminders', label: 'Reminders' }] : [])
              ].map(tab => (
                <button key={tab.key} onClick={() => setActiveTab(tab.key)} style={{
                  padding: '8px 20px', borderRadius: '8px', border: 'none', cursor: 'pointer',
                  fontSize: '13px', fontWeight: '500',
                  background: activeTab === tab.key ? 'white' : 'transparent',
                  color: activeTab === tab.key ? '#0f4c81' : '#666',
                  boxShadow: activeTab === tab.key ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
                }}>{tab.label}</button>
              ))}
            </div>
            {activeTab === 'schedule' && (<>
              <div style={{ padding: '12px 14px', background: '#FAEEDA', border: '1px solid #EF9F27', borderRadius: '8px', marginBottom: '1rem', fontSize: '12px', color: '#633806', lineHeight: '1.6' }}>
                <strong>Disclaimer:</strong> Please refer to the color guide below, and <strong>wait for confirmation</strong> from the admin assistants.
                <br />
                For schedules already confirmed on your end, kindly coordinate with the admin assistants so they can update them here.
                <br />
                <u>Admin will continue its best to schedule new clients on agreed open slots of therapists for decking.</u>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '8px' }}>
                <h2 style={{ margin: 0, color: '#0f4c81', fontSize: '16px' }}>My schedule</h2>
                {weeks.length > 0 && (
                  <select
                    value={selectedWeek?.key || ''}
                    onChange={e => {
                      const w = weeks.find(x => x.key === e.target.value)
                      if (w) switchWeek(w)
                    }}
                    style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '13px', cursor: 'pointer' }}
                  >
                    {weeks.map(w => (
                      <option key={w.key} value={w.key}>{w.label}</option>
                    ))}
                  </select>
                )}
              </div>

              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '1.25rem' }}>
                {DAYS.map(day => {
                  const count = sessions.filter(s => s.day === day && s.status !== 'Absent').length
                  return (
                    <button key={day} onClick={() => setSelectedDay(day)} style={{
                      padding: '6px 14px', borderRadius: '20px', border: 'none',
                      cursor: 'pointer', fontSize: '12px', fontWeight: '500',
                      background: selectedDay === day ? '#0f4c81' : '#f0f0f0',
                      color: selectedDay === day ? 'white' : '#666'
                    }}>
                      {day} {count > 0 && <span style={{ opacity: 0.7 }}>({count})</span>}
                    </button>
                  )
                })}
              </div>

              {daySessions.length === 0 && !workHours.some(w => w.day === selectedDay) ? (
                <div style={{ textAlign: 'center', padding: '2rem', color: '#999', fontSize: '13px' }}>
                  No sessions scheduled for {selectedDay}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {(() => {
                    const parseT = t => {
                      if (!t) return 0
                      const [time, period] = t.split(' ')
                      let [h, m] = time.split(':').map(Number)
                      if (period === 'PM' && h !== 12) h += 12
                      if (period === 'AM' && h === 12) h = 0
                      return h * 60 + m
                    }
                    const formatT = mins => {
                      let h = Math.floor(mins / 60)
                      const m = mins % 60
                      const period = h >= 12 ? 'PM' : 'AM'
                      if (h > 12) h -= 12
                      if (h === 0) h = 12
                      return `${h}:${m.toString().padStart(2, '0')} ${period}`
                    }

                    // Absent sessions go below the line; No Show stays in its slot
                    // (the therapist is still paid for it).
                    const sorted = [...daySessions].sort((a, b) => parseT(a.time_start) - parseT(b.time_start))
                    const activeSessions = sorted.filter(s => s.status !== 'Absent')
                    const absentSessions = sorted.filter(s => s.status === 'Absent')

                    // Recurring blocked slots for this day, minus any part already taken
                    // by a session. (Open-for-decking slots are NOT shown here — they're
                    // listed once in the "My open slots for decking" box instead.)
                    const sessionRanges = activeSessions.map(s => [parseT(s.time_start), parseT(s.time_end)])
                    const dayMarks = markedSlots.filter(b => b.day === selectedDay && b.type !== 'open')
                    const markRows = []
                    dayMarks.forEach(b => {
                      let pieces = [[parseT(b.time_start), parseT(b.time_end)]]
                      sessionRanges.forEach(([ss, se]) => {
                        pieces = pieces.flatMap(([ps, pe]) => (se <= ps || ss >= pe) ? [[ps, pe]]
                          : [[ps, Math.min(ss, pe)], [Math.max(se, ps), pe]].filter(([x, y]) => y > x))
                      })
                      pieces.forEach(([ps, pe]) => markRows.push({
                        isMark: true,
                        start: ps, end: pe, time_start: formatT(ps), time_end: formatT(pe)
                      }))
                    })

                    const items = [
                      ...activeSessions.map(s => ({ ...s, start: parseT(s.time_start), end: parseT(s.time_end) })),
                      ...markRows
                    ].sort((a, b) => a.start - b.start)

                    // Free time between items, and from the start to the end of the workday
                    const work = workHours.find(w => w.day === selectedDay)
                    const dayStart = work ? parseT(work.time_start) : (items[0]?.start ?? 0)
                    const dayEnd = work ? parseT(work.time_end) : (items.length ? Math.max(...items.map(x => x.end)) : 0)
                    const freeRow = (from, to) => ({
                      isFree: true, time_start: formatT(from), time_end: formatT(to),
                      becauseAbsent: absentSessions.some(x => parseT(x.time_start) < to && parseT(x.time_end) > from)
                    })
                    const result = []
                    let cursor = dayStart
                    items.forEach(it => {
                      if (it.start > cursor) result.push(freeRow(cursor, it.start))
                      result.push({ ...it, isFree: false })
                      cursor = Math.max(cursor, it.end)
                    })
                    if (dayEnd > cursor) result.push(freeRow(cursor, dayEnd))

                    if (absentSessions.length > 0) {
                      result.push({ isSeparator: true })
                      absentSessions.forEach(s => result.push({ ...s, isFree: false }))
                    }

                    return result.map((s, i) => s.isSeparator ? (
                      <div key={`sep-${i}`} style={{ 
                        display: 'flex', alignItems: 'center', gap: '8px', margin: '4px 0' 
                      }}>
                        <div style={{ flex: 1, height: '2px', background: '#E06666' }} />
                        <span style={{ fontSize: '10px', color: '#C0392B', fontWeight: '500', whiteSpace: 'nowrap' }}>Absent</span>
                        <div style={{ flex: 1, height: '2px', background: '#E06666' }} />
                      </div>
                    ) : s.isFree ? (
                      <div key={`free-${i}`} style={{
                        display: 'flex', alignItems: 'center', gap: '10px',
                        padding: '8px 14px', borderRadius: '8px',
                        background: '#f8f9fa', border: '1px dashed #ddd'
                      }}>
                        <div style={{ fontSize: '11px', color: '#aaa', whiteSpace: 'nowrap', minWidth: '90px' }}>
                          {s.time_start} – {s.time_end}
                        </div>
                        <div style={{ fontSize: '12px', color: '#999', fontStyle: 'italic' }}>Free{s.becauseAbsent && <span style={{ fontStyle: 'normal' }}> · client absent</span>}</div>
                      </div>
                    ) : s.isMark ? (
                      <div key={`blocked-${i}`} style={{
                        display: 'flex', alignItems: 'center', gap: '10px',
                        padding: '8px 14px', borderRadius: '8px', background: '#EEEEEE', border: '1px solid #D4D4D4'
                      }}>
                        <div style={{ fontSize: '11px', color: '#666', whiteSpace: 'nowrap', minWidth: '90px' }}>{s.time_start} – {s.time_end}</div>
                        <div style={{ fontSize: '12px', color: '#444' }}>Blocked</div>
                      </div>
                    ) : (

                      <div key={i} style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        padding: '10px 14px', borderRadius: '8px',
                        background: s.status === 'Absent' ? '#F4CCCC' : s.status === 'Cancelled' ? '#FCE5CD' : s.status === 'Pencil' ? '#FFFBE6' : s.status === 'Present' ? '#D9EAD3' : '#E6F1FB',
                        border: `1px solid ${s.status === 'Absent' ? '#E06666' : s.status === 'Cancelled' ? '#E69138' : s.status === 'Pencil' ? '#FFD666' : s.status === 'Present' ? '#6AA84F' : '#B5D4F4'}`
                      }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                            <div style={{ fontSize: '11px', color: '#888', whiteSpace: 'nowrap', minWidth: '90px', paddingTop: '2px' }}>
                              {s.time_start} – {s.time_end}
                            </div>
                            <div>
                            <div style={{ fontWeight: '500', fontSize: '13px', color: '#0f4c81' }}>{s.client_name}</div>
                            <div style={{ fontSize: '11px', color: '#888', marginTop: '1px' }}>
                              {s.session_type || 'Regular'}{(s.notes || '').includes('makeup') && <span style={{ fontStyle: 'italic' }}> • Make-up session</span>}
                            </div>
                            </div>
                          </div>
                        </div>
                        <span style={{
                          fontSize: '11px', padding: '3px 10px', borderRadius: '10px', fontWeight: '500',
                          background: s.status === 'Present' ? '#EAF3DE' : s.status === 'Absent' ? '#FCEBEB' : s.status === 'Cancelled' ? '#FFF3E6' : '#E6F1FB',
                          color: s.status === 'Present' ? '#27500A' : s.status === 'Absent' ? '#791F1F' : s.status === 'Cancelled' ? '#7F3F00' : '#0C447C'
                        }}>{statusLabel(s.status)}</span>
                      </div>
                    ))
                  })()}
                </div>
              )}
              </>)}

          {activeTab === 'fees' && (
            <div>
              <div style={{ background: '#FFF8E6', border: '1px solid #F0D78C', borderRadius: '10px', padding: '12px 14px', marginBottom: '1rem', fontSize: '12px', color: '#5C4A12', lineHeight: '1.6' }}>
                <div><strong>CONFIRM MY CUT:</strong> Click the button before each cut-off (15th and last day of the month).</div>
                <div style={{ marginTop: '6px' }}>⚠️ <strong>DISCREPANCY:</strong> Inform admin staff <em>before the cut-off</em> through your assigned admin group chat. PF release follows the amount shown below, and no adjustments can be made after the cut-off.</div>
              </div>
              <h2 style={{ margin: '0 0 1rem', color: '#0f4c81', fontSize: '16px' }}>My Fees</h2>
              {Object.keys(fees).length === 0 ? (
                <div style={{ textAlign: 'center', padding: '2rem', color: '#999', fontSize: '13px' }}>
                  No fees recorded yet.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {Object.entries(fees).sort(([a], [b]) => b.localeCompare(a)).map(([monthKey, monthData]) => {
                    const allSessions = Object.values(monthData.dates).flat()
                    const totalCut = allSessions.reduce((sum, s) => sum + (s.therapist_cut || 0), 0)
                    const isExpanded = expandedFeeMonths.has(monthKey)
                    return (
                      <div key={monthKey} style={{ background: '#f8f9fa', borderRadius: '12px', border: '1px solid #e0e0e0', overflow: 'hidden' }}>
                        <div onClick={() => setExpandedFeeMonths(prev => {
                          const next = new Set(prev)
                          if (next.has(monthKey)) next.delete(monthKey)
                          else next.add(monthKey)
                          return next
                        })} style={{ padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
                          <span style={{ fontWeight: '600', color: '#0f4c81', fontSize: '14px' }}>{monthData.label}</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                            <span style={{ fontSize: '13px', fontWeight: '600', color: '#1D9E75' }}>₱{totalCut.toLocaleString()}</span>
                            <span style={{ color: '#999', fontSize: '12px' }}>{isExpanded ? '▼' : '▶'}</span>
                          </div>
                        </div>
                        {isExpanded && (
                          <div>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', background: 'white' }}>
                              <thead>
                                <tr style={{ background: '#f0f4f8' }}>
                                  {['Date', 'Client', 'Type of Service', 'Cut', 'Comments'].map(h => (
                                    <th key={h} style={{ padding: '8px 10px', textAlign: 'left', color: '#666', fontWeight: '500', borderBottom: '1px solid #e0e0e0', fontSize: '11px' }}>{h}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {(() => {
                                  const period1Sessions = []
                                  const period2Sessions = []
                                  Object.entries(monthData.dates).sort(([a], [b]) => {
                                    const months = { Jan:0, Feb:1, Mar:2, Apr:3, May:4, Jun:5, Jul:6, Aug:7, Sep:8, Oct:9, Nov:10, Dec:11 }
                                    const parse = d => { const p = d.replace(',','').split(' '); return new Date(parseInt(p[2]), months[p[0]], parseInt(p[1])) }
                                    return parse(a) - parse(b)
                                  }).forEach(([date, sessions]) => {
                                    sessions.forEach(s => {
                                      const day = parseInt((s.date || '').split(' ')[1] || '1')
                                      if (day <= 15) period1Sessions.push(s)
                                      else period2Sessions.push(s)
                                    })
                                  })

                                  const renderRow = (s, i, key) => (
                                    <tr key={key} style={{ borderBottom: '1px solid #f0f0f0', opacity: s.status === 'Absent' ? 0.6 : 1 }}>
                                      <td style={{ padding: '8px 10px', color: '#666', whiteSpace: 'nowrap' }}>{s.date}</td>
                                      <td style={{ padding: '8px 10px', fontWeight: '500', color: '#0f4c81' }}>{s.client_name}</td>
                                      <td style={{ padding: '8px 10px', color: '#555' }}>{sessionTypeLabel(s.session_type)}</td>
                                      <td style={{ padding: '8px 10px', fontWeight: '500', color: '#1D9E75' }}>₱{(s.therapist_cut || 0).toLocaleString()}</td>
                                      <td style={{ padding: '8px 10px', color: '#999', fontSize: '11px' }}>{s.comments || '—'}</td>
                                    </tr>
                                  )

                                  const period1Cut = period1Sessions.reduce((sum, s) => sum + (s.therapist_cut || 0), 0)
                                  const period2Cut = period2Sessions.reduce((sum, s) => sum + (s.therapist_cut || 0), 0)
                                  const release1 = pfReleases.find(r => r.month_key === monthKey && r.period === '1' && r.released)
                                  const release2 = pfReleases.find(r => r.month_key === monthKey && r.period === '2' && r.released)
                                  const confirm1 = pfReleases.find(r => r.month_key === monthKey && r.period === '1' && r.confirmed_at)
                                  const confirm2 = pfReleases.find(r => r.month_key === monthKey && r.period === '2' && r.confirmed_at)
                                  const confirmationFor = p => (p === 1 ? confirm1 : confirm2)

                                  const periodRow = (period, cut, release) => (
                                    <tr key={`period-${period}`} style={{ background: '#f0f4f8', borderTop: '2px solid #e0e0e0', borderBottom: '2px solid #e0e0e0' }}>
                                      <td colSpan={3} style={{ padding: '6px 10px', fontSize: '11px', color: '#666', fontWeight: '500' }}>
                                        {monthData.label} ({period === 1 ? '1–15' : '16–end'}) · ₱{cut.toLocaleString()}
                                      </td>
                                      <td colSpan={2} style={{ padding: '6px 10px', textAlign: 'right' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', flexWrap: 'wrap' }}>
                                          {release ? (
                                            <span style={{ fontSize: '11px', padding: '2px 8px', borderRadius: '8px', background: '#EAF3DE', color: '#27500A', fontWeight: '500' }}>
                                              ✓ Released {release.date_sent} via {release.sent_via}
                                            </span>
                                          ) : (
                                            <span style={{ fontSize: '11px', padding: '2px 8px', borderRadius: '8px', background: '#FAEEDA', color: '#633806' }}>
                                              ⏳ Not yet released
                                            </span>
                                          )}
                                          {(() => {
                                            const confirmation = confirmationFor(period)
                                            return (
                                              <button onClick={() => confirmCut(monthKey, period, cut, !!confirmation)}
                                                title={confirmation ? 'Click to undo' : 'Optional: confirm this amount is correct'} style={{
                                                  fontSize: '11px', padding: '2px 8px', borderRadius: '8px', cursor: 'pointer', fontWeight: '500',
                                                  border: confirmation ? '1px solid #97C459' : '1px solid #0f4c81',
                                                  background: confirmation ? '#EAF3DE' : 'white',
                                                  color: confirmation ? '#27500A' : '#0f4c81'
                                                }}>{confirmation ? `✓ Confirmed · ${confirmation.confirmed_at}` : 'Confirm my cut'}</button>
                                            )
                                          })()}
                                        </div>
                                      </td>
                                    </tr>
                                  )

                                  return (
                                    <>
                                      {period1Sessions.sort((a, b) => {
                                        const aAbsent = a.status === 'Absent' ? 1 : 0
                                        const bAbsent = b.status === 'Absent' ? 1 : 0
                                        const months = { Jan:0, Feb:1, Mar:2, Apr:3, May:4, Jun:5, Jul:6, Aug:7, Sep:8, Oct:9, Nov:10, Dec:11 }
                                        const parse = d => { const p = (d || '').replace(',','').split(' '); return p.length < 3 ? 0 : new Date(parseInt(p[2]), months[p[0]], parseInt(p[1])) }
                                        return aAbsent !== bAbsent ? aAbsent - bAbsent : parse(a.date) - parse(b.date)
                                      }).map((s, i) => renderRow(s, i, `p1-${i}`))}
                                      {period1Sessions.length > 0 && periodRow(1, period1Cut, release1)}
                                      {period2Sessions.sort((a, b) => {
                                        const aAbsent = a.status === 'Absent' ? 1 : 0
                                        const bAbsent = b.status === 'Absent' ? 1 : 0
                                        const months = { Jan:0, Feb:1, Mar:2, Apr:3, May:4, Jun:5, Jul:6, Aug:7, Sep:8, Oct:9, Nov:10, Dec:11 }
                                        const parse = d => { const p = (d || '').replace(',','').split(' '); return p.length < 3 ? 0 : new Date(parseInt(p[2]), months[p[0]], parseInt(p[1])) }
                                        return aAbsent !== bAbsent ? aAbsent - bAbsent : parse(a.date) - parse(b.date)
                                      }).map((s, i) => renderRow(s, i, `p2-${i}`))}
                                      {period2Sessions.length > 0 && periodRow(2, period2Cut, release2)}
                                    </>
                                  )
                                })()}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === 'reminders' && (
            <div
              style={{ background: 'white', borderRadius: '12px', border: '1px solid #B5D4F4', padding: '1.5rem', fontSize: '14px', color: '#0C447C', lineHeight: '1.7' }}
              dangerouslySetInnerHTML={{ __html: announcements.therapist_reminder?.value || '' }}
            />
          )}

          {activeTab === 'policies' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', fontSize: '13px' }}>

              {/* Attendance */}
              <div style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', padding: '1.25rem' }}>
                <h3 style={{ margin: '0 0 12px', color: '#0f4c81', fontSize: '14px' }}>📅 Attendance & Absences</h3>
                <ul style={{ margin: 0, paddingLeft: '18px', lineHeight: '1.8', color: '#444' }}>
                  <li>Planned leave — inform admin <strong>at least 1 week prior</strong></li>
                  <li>Sick leave — inform admin <strong>at least the day prior</strong></li>
                  <li>Emergency absence — inform admin <strong>immediately</strong></li>
                  <li>Coordinate with admin for client <strong>make-up sessions</strong> for any absence</li>
                  <li>If late, extend time or coordinate with admin and client's guardian</li>
                  <li>Consultants with a pattern of frequent absences shall undergo an <strong>employment review</strong></li>
                </ul>
              </div>

              {/* Documentation */}
              <div style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', padding: '1.25rem' }}>
                <h3 style={{ margin: '0 0 12px', color: '#0f4c81', fontSize: '14px' }}>📄 Documentation </h3>
                <div style={{ overflowX: 'auto' }}>
                <div style={{ textAlign: 'center', marginBottom: '12px' }}>
                <a href="https://drive.google.com/drive/u/2/folders/14VfZ9AZx2ct1oyTMfgLyp1Ew8Xq9IeYK" target="_blank" rel="noopener noreferrer"
                  style={{ display: 'inline-block', padding: '10px 10px', borderRadius: '8px', background: '#0f4c81', color: 'white', textDecoration: 'none', fontSize: '13px', fontWeight: '1000' }}>
                  Access document templates
                </a>
                </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                    <thead>
                      <tr style={{ background: '#f0f4f8' }}>
                        <th style={{ padding: '8px 12px', textAlign: 'left', color: '#666', fontWeight: '500', borderBottom: '1px solid #e0e0e0' }}>Document</th>
                        <th style={{ padding: '8px 12px', textAlign: 'left', color: '#666', fontWeight: '500', borderBottom: '1px solid #e0e0e0' }}>Deadline</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        { doc: 'Initial Evaluation / Re-evaluation Report', deadline: '1 month (not exceeding 6 months)' },
                        { doc: 'Progress Report (regular) / Discharge Notes / Endorsement Notes', deadline: '2 weeks advance notice' },
                        { doc: 'Progress Report (rushed)', deadline: 'Day before appointment' },
                        { doc: 'Daily / Session Notes', deadline: 'Within the day of session' },
                        { doc: 'Home Instructions Program', deadline: '1 week' },
                        { doc: 'Incident Report', deadline: 'Immediate verbal report + written report within the day' },
                      ].map((r, i) => (
                        <tr key={i} style={{ borderBottom: '1px solid #f0f0f0', background: i % 2 === 0 ? 'white' : '#fafafa' }}>
                          <td style={{ padding: '8px 12px', color: '#333' }}>{r.doc}</td>
                          <td style={{ padding: '8px 12px', color: '#0f4c81', fontWeight: '500' }}>{r.deadline}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p style={{ margin: '10px 0 0', fontSize: '12px', color: '#999' }}>Submit all documents via <strong>therapist portal</strong> or <strong>potentialstherapycenter@gmail.com</strong> (if uploading is not available)</p>
              </div>

              {/* Professional Fees */}
              <div style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', padding: '1.25rem' }}>
                <h3 style={{ margin: '0 0 12px', color: '#0f4c81', fontSize: '14px' }}>💰 Professional Fees</h3>
                <ul style={{ margin: 0, paddingLeft: '18px', lineHeight: '1.8', color: '#444' }}>
                  <li>Cut-off: <strong>Day 1–15</strong> and <strong>Day 16–last day</strong> of the month</li>
                  <li>Released within <strong>1–5 days</strong> after cut-off</li>
                  <li>IE: <strong>50%</strong> upon evaluation, remaining <strong>50%</strong> upon report submission (forfeited if submitted after 6 months)</li>
                  <li>Consultants must issue official receipt when requested. Separate receipts from therapist and clinic. No official receipt issued = <strong>10% deduction</strong> from professional fee</li>
                  <li>Either in cash or via bank transfer (submit bank details (BDO preferred) account to admin)</li>
                </ul>
              </div>

              {/* Confidentiality */}
              <div style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', padding: '1.25rem' }}>
                <h3 style={{ margin: '0 0 12px', color: '#0f4c81', fontSize: '14px' }}>🔒 Confidentiality</h3>
                <ul style={{ margin: 0, paddingLeft: '18px', lineHeight: '1.8', color: '#444' }}>
                  <li>All patient data and clinic information must be kept <strong>strictly confidential</strong></li>
                  <li>Do not disclose any information to unauthorized persons</li>
                  <li>Improper disposal of patient information is a violation of the <strong>Data Privacy Act of 2012 (R.A. 10173)</strong></li>
                </ul>
              </div>

              {/* Termination of agreement */}
              <div style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', padding: '1.25rem' }}>
                <h3 style={{ margin: '0 0 12px', color: '#0f4c81', fontSize: '14px' }}>📝 Resignation / Termination of Agreement</h3>
                <ul style={{ margin: 0, paddingLeft: '18px', lineHeight: '1.8', color: '#444' }}>
                  <li>Submit a formal resignation letter <strong>at least 1 month</strong> in advance</li>
                  <li>Submit all pending documents and endorsements before clearance</li>
                  <li><strong>30% of professional fees</strong> for remaining cut-off will be held until all documents are submitted</li>
                  <li>Immediate termination may occur if the consultant engages in unethical or illegal conduct. This includes but not limited to: (1) misconduct or willful disobedience of the lawful orders of the clinic administration or his representative or assigned department heads, (2) breach of contract/agreement, (3) gross negligence, (4) dishonesty or fraud, (5) commission of a crime, (6) any action that materially harms the center, its reputation, other staff and/or its clients, (7) breach of data privacy, (8) notorious absences and/or tardiness, (9) and similar causes are analogous to the foregoing.</li>
                </ul>
              </div>

              {/* Full agreement button */}
              <div style={{ textAlign: 'center', padding: '1rem' }}>
                <p style={{ fontSize: '12px', color: '#999', marginBottom: '12px', fontStyle: 'italic' }}>
                  This is an excerpt of the most important points from the Therapist–Center Agreement. <br />Please refer to the full document for complete details.
                </p>
                <a href="https://drive.google.com/file/d/1b1JJqnANNZidIvx9tnPB8epJ7M74-VuZ/view?usp=share_link" target="_blank" rel="noopener noreferrer"
                  style={{ display: 'inline-block', padding: '12px 24px', borderRadius: '8px', background: '#0f4c81', color: 'white', textDecoration: 'none', fontSize: '13px', fontWeight: '1000' }}>
                  view full Therapist–Center Agreement
                </a>
              </div>

            </div>
          )}

        </div>

        {activeTab === 'schedule' && (() => {
          const w = announcements.weather_reminder
          if (!w?.value || !w?.start_date || !w?.end_date) return null
          const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
          if (todayStr < w.start_date) return null
          if (todayStr > w.end_date) return null
          return (
            <div style={{ marginTop: '1rem', padding: '12px 14px', background: '#FFF3CD', border: '1px solid #FFD666', borderRadius: '8px', fontSize: '13px', color: '#7C5800', whiteSpace: 'pre-wrap', lineHeight: '1.6' }}>
              ⚠️ {w.value}
            </div>
          )
        })()}

        {activeTab === 'schedule' && computeOpenSlots(workHours, masterSlots, markedSlots).length > 0 && (
          <div style={{ marginTop: '1rem', background: 'white', border: '1px solid #AFA9EC', borderRadius: '12px', padding: '14px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '6px', marginBottom: '4px' }}>
              <div style={{ fontSize: '14px', fontWeight: '600', color: '#3C3489' }}>Slots open for new clients / decking</div>
            </div>
            <div style={{ fontSize: '12px', color: '#666', marginBottom: '10px', lineHeight: '1.5' }}>
              Should you like to make changes to these slots, let admin know through your group chat.
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '8px' }}>
              {computeOpenSlots(workHours, masterSlots, markedSlots)
                .map(b => (
                  <div key={b.key} style={{ background: '#EEEDFE', border: '1px solid #7F77DD', borderRadius: '8px', padding: '8px 12px' }}>
                    <div style={{ fontSize: '13px', fontWeight: '600', color: '#3C3489' }}>{b.day}</div>
                    <div style={{ fontSize: '13px', color: '#222' }}>{b.time_start} – {b.time_end}</div>
                    {b.label && <div style={{ fontSize: '11px', color: '#555', fontStyle: 'italic' }}>{b.label}</div>}
                  </div>
                ))}
            </div>
          </div>
        )}

        <div style={{ marginTop: '1rem', padding: '12px 14px', background: '#f8f9fa', borderRadius: '8px', border: '1px solid #e0e0e0' }}>
        <div style={{ fontSize: '11px', fontWeight: '500', color: '#666', marginBottom: '8px' }}>Color guide</div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
          {[
            { bg: '#FFFBE6', border: '#FFD666', label: 'Pencil — tentative' },
            { bg: '#E6F1FB', border: '#B5D4F4', label: 'Scheduled/Confirmed' },
            { bg: '#D9EAD3', border: '#6AA84F', label: 'Present' },
            { bg: '#F4CCCC', border: '#E06666', label: 'Absent' },
            { bg: '#FCE5CD', border: '#E69138', label: 'No Show' },
            { bg: '#EEEEEE', border: '#D4D4D4', label: 'Blocked' },
            { bg: '#f8f9fa', border: '#ddd', label: 'Free' },
          ].map((c, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div style={{ width: '14px', height: '14px', borderRadius: '3px', background: c.bg, border: `1px solid ${c.border}`, flexShrink: 0 }} />
              <span style={{ fontSize: '11px', color: '#666' }}>{c.label}</span>
            </div>
          ))}
        </div>
      </div>
      </>
    )}
  </div>
</div>
  )
}