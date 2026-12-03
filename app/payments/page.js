'use client'
import { useState, useEffect, useRef } from 'react'
import { ALL_SESSION_TYPE_OPTIONS } from '../lib/sessionTypes'
import { fetchJSON, saveJSON } from '../lib/fetchJSON'
import { statusLabel, sessionTypeLabel } from '../lib/labels'

const MOP_OPTIONS = ['Cash', 'BDO', 'Union Bank']

function getRowColor(session) {
  if (!session.is_paid) return '#f99c9c'
  if ((session.mop === 'BDO' || session.mop === 'Union Bank') && !session.reference) return '#fbff00'
  return 'white'
}

// "9:00 AM" -> minutes since midnight
function timeToMin(t) {
  const [time, period] = String(t).trim().split(' ')
  let [h, m] = time.split(':').map(Number)
  if (period === 'PM' && h !== 12) h += 12
  if (period === 'AM' && h === 12) h = 0
  return h * 60 + (m || 0)
}

// minutes since midnight -> "9:00 AM"
function minToTime(min) {
  let h = Math.floor(min / 60)
  const m = min % 60
  const period = h >= 12 ? 'PM' : 'AM'
  h = h % 12 || 12
  return `${h}:${String(m).padStart(2, '0')} ${period}`
}

// Builds the session list for a balance reminder message.
// - Back-to-back sessions on the same day with the same therapist and type
//   (e.g. a 2-hour block) become ONE line: "• Dec 1, 9:00 AM–11:00 AM — OT Session, 2 hours (T. Ana)"
// - When a date still has more than one line, each line shows its time so they
//   don't look like duplicates.
// - A date with a single session keeps the usual short line.
function outstandingReminderLines(sessions) {
  const sorted = [...sessions].sort((a, b) =>
    (parseDate(a.date) - parseDate(b.date)) ||
    ((a.time_start ? timeToMin(a.time_start) : 0) - (b.time_start ? timeToMin(b.time_start) : 0)))

  const groups = []
  for (const s of sorted) {
    const type = sessionTypeLabel(s.session_type) || 'Session'
    const start = s.time_start ? timeToMin(s.time_start) : null
    const end = s.time_end ? timeToMin(s.time_end) : null
    const last = groups[groups.length - 1]
    const continuesLast = last && !s.is_document && !last.is_document &&
      last.date === s.date && last.therapist === s.therapist && last.type === type &&
      start !== null && last.end !== null && last.end === start
    if (continuesLast) {
      last.end = end
      last.count++
      continue
    }
    groups.push({ date: s.date, therapist: s.therapist, type, start, end, count: 1, is_document: s.is_document })
  }

  const linesPerDate = {}
  groups.forEach(g => { linesPerDate[g.date] = (linesPerDate[g.date] || 0) + 1 })

  return groups.map(g => {
    const hasTimes = g.start !== null && g.end !== null
    const showTime = hasTimes && (g.count > 1 || linesPerDate[g.date] > 1)
    const when = showTime ? `${g.date}, ${minToTime(g.start)}–${minToTime(g.end)}` : g.date
    let what = g.type
    if (g.count > 1) {
      const hours = hasTimes ? (g.end - g.start) / 60 : null
      what += Number.isInteger(hours) ? `, ${hours} hours` : `, ${g.count} sessions`
    }
    return `• ${when} — ${what} (T. ${g.therapist})`
  }).join('\n')
}

function parseDate(dateStr) {
  if (!dateStr) return new Date(0)
  const months = { Jan:0, Feb:1, Mar:2, Apr:3, May:4, Jun:5, Jul:6, Aug:7, Sep:8, Oct:9, Nov:10, Dec:11 }
  const parts = dateStr.replace(',', '').split(' ')
  if (parts.length !== 3) return new Date(0)
  return new Date(parseInt(parts[2]), months[parts[0]], parseInt(parts[1]))
}

function LedgerRow({ session, onPaid, onLoadMonth, clients, onOverride = () => {} }) {
  const [mop, setMop] = useState(session.mop || '')
  const [reference, setReference] = useState(session.reference || '')
  const [comments, setComments] = useState(session.comments || '')
  const [sessionType, setSessionType] = useState(session.session_type || '')
  const [total, setTotal] = useState(session.total || 0)
  const [cut, setCut] = useState(session.therapist_cut || 0)
  const [center, setCenter] = useState(session.center || 0)
  const [saving, setSaving] = useState(false)
  const prevMop = useRef(session.mop || '')
  const [isPaid, setIsPaid] = useState(session.is_paid)
  const [paymentTimeliness, setPaymentTimeliness] = useState(session.is_paid ? (session.payment_timeliness || '') : null)
  const [actualPaymentDate, setActualPaymentDate] = useState(session.actual_payment_date || '')
  const [editingCutoff, setEditingCutoff] = useState(false)
  const [cutoffDateInput, setCutoffDateInput] = useState('')

  const [deleted, setDeleted] = useState(false)
  if (deleted) return <tr style={{ display: 'none' }}><td colSpan={10} /></tr>

  useEffect(() => {
    setMop(session.mop || '')
    setReference(session.reference || '')
    setComments(session.comments || '')
    setTotal(session.total || 0)
    setCut(session.therapist_cut || 0)
    setCenter(session.center || 0)
    setIsPaid(session.is_paid)
    setPaymentTimeliness(session.is_paid ? (session.payment_timeliness || '') : null)
    setActualPaymentDate(session.actual_payment_date || '')
    prevMop.current = session.mop || ''
  }, [session.id, session.is_paid, session.mop])

  const client = clients?.find(c => c.name === session.client_name)
  const creditBalance = client?.credit_balance || 0

  async function savePayment() {
    // If MOP cleared, reverse the payment
    if (!mop && isPaid && session.payment_id) {
      if (!confirm(`Remove payment for ${session.client_name}?`)) {
        setMop(prevMop.current)
        return
      }
      setSaving(true)
      await fetch('/api/sessions', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'unpay',
          week_key: session.week_key,
          rowIndex: session.index,
          session_id: session.id,
          client_name: session.client_name,
          amount: session.total
        })
      })
      setIsPaid(false)
      setReference('')
      prevMop.current = ''
      setSaving(false)
      return
    }    
    
    if (!mop) return
    if (session.is_ie_report || session.is_document) return
    const unchanged = isPaid 
      && mop === prevMop.current 
      && reference === (session.reference || '')
      && Number(total) === Number(session.total)
    if (unchanged) return
    if (unchanged) return
    setSaving(true)
    try {
      if (session.is_paid && session.payment_id) {
        // Already paid — just update existing record
        await fetch('/api/payments', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'update_mop',
            id: session.payment_id,
            mop,
            reference: reference || ''
          })
        })
      } else {
        if (paymentTimeliness === null) {
          alert('Please set whether this payment is On time or Late before saving.')
          setMop(prevMop.current)
          setSaving(false)
          return
        }
        if (paymentTimeliness === 'late' && !actualPaymentDate) {
          alert('Please enter the actual date paid for a late payment.')
          setMop(prevMop.current)
          setSaving(false)
          return
        }
        // New payment — create entry
        await fetch('/api/sessions', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pay',
            week_key: session.week_key,
            rowIndex: session.index,
            session_id: session.id,
            client_name: session.client_name,
            therapist: session.therapist,
            date: session.date,
            session_type: session.session_type || 'Regular',
            mop,
            amount: Number(total),
            use_credit: false,
            split: false,
            split_credit: 0,
            split_cash: Number(total),
            credit_balance: 0,
            reference: reference || '',
            custom_notes: comments || '',
            payment_timeliness: paymentTimeliness,
            actual_payment_date: actualPaymentDate
          })
        })
      }
      prevMop.current = mop
      setIsPaid(true)
    } catch (e) { console.error(e) }
    setSaving(false)
  }

  async function saveAmounts() {
    // Unpaid entry: no payment record yet, so keep the custom cut/center on its tracking row
    if (!session.payment_id && session.override_anchor_id) {
      if (Number(cut) === Number(session.therapist_cut) && Number(center) === Number(session.center)) return
      await fetch('/api/payments', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_custom_amounts',
          id: session.override_anchor_id,
          custom_cut: Number(cut),
          custom_center: Number(center)
        })
      })
      return
    }
    if (!session.payment_id) return
    if (
      Number(total) === Number(session.total) &&
      Number(cut) === Number(session.therapist_cut) &&
      Number(center) === Number(session.center)
    ) return
    await fetch('/api/payments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_amounts',
        id: session.payment_id,
        total: Number(total),
        custom_cut: Number(cut),
        custom_center: Number(center)
      })
    })
  }

  async function applyDeduction(pct) {
    if (!session.payment_id) return
    const normalCut = session.normal_cut ?? session.therapist_cut
    const newCut = Math.round(normalCut * (1 - pct / 100))
    const newCenter = Number(total) - newCut
    setCut(newCut)
    setCenter(newCenter)
    await fetch('/api/payments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_amounts',
        id: session.payment_id,
        total: Number(total),
        custom_cut: newCut,
        custom_center: newCenter
      })
    })
  }

  async function resetDeduction() {
    if (!session.payment_id) return
    const normalCut = session.normal_cut ?? session.therapist_cut
    const newCenter = Number(total) - normalCut
    setCut(normalCut)
    setCenter(newCenter)
    await fetch('/api/payments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_amounts',
        id: session.payment_id,
        total: Number(total),
        custom_cut: normalCut,
        custom_center: newCenter
      })
    })
  }

  async function saveComments() {
    if (comments === session.comments) return
    if (!session.payment_id) return
    await fetch('/api/payments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_comments',
        id: session.payment_id,
        comments
      })
    })
  }

  async function saveTimeliness(timeliness, dateVal) {
    if (!session.payment_id) return
    setPaymentTimeliness(timeliness)
    setActualPaymentDate(dateVal)
    if (timeliness === 'late' && !dateVal) return // wait for date before saving
    await fetch('/api/payments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_timeliness',
        id: session.payment_id,
        payment_timeliness: timeliness,
        actual_payment_date: dateVal
      })
    })
  }

  function monthKeyFromDateStr(dateStr) {
    const d = new Date(dateStr)
    if (isNaN(d)) return null
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  }

  async function saveCutoffOverride(dateVal) {
    if (!session.override_anchor_id) return
    await fetch('/api/payments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'update_cutoff_override',
        id: session.override_anchor_id,
        cutoff_date_override: dateVal,
        cutoff_week_key: dateVal ? session.week_key : ''
      })
    })
    setEditingCutoff(false)

    // Refresh both the month it's leaving and the month it's landing in, so
    // both update live without needing a full page reload.
    const originMonth = monthKeyFromDateStr(session.date)
    const targetMonth = monthKeyFromDateStr(dateVal || session.original_date)
    if (onLoadMonth) {
      if (originMonth) onLoadMonth(originMonth, true)
      if (targetMonth && targetMonth !== originMonth) onLoadMonth(targetMonth, true)
    } else if (onPaid) {
      onPaid() // fallback if onLoadMonth wasn't passed down for some reason
    }
  }

  async function sendRemind() {
    const res = await fetch('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create_draft',
        client_name: session.client_name,
        psid: client?.psid || '',
        type: 'outstanding',
        message: `Hi! This is a reminder that ${session.client_name} has an outstanding balance for their session on ${session.date}. Please settle at your earliest convenience. Thank you!`
      })
    })
    const json = await res.json()
    if (json.success) alert('Reminder added to message drafts!')
  }

  const bg = !isPaid ? '#f99c9c'
    : (mop === 'BDO' || mop === 'Union Bank') && !reference ? '#fbff00'
    : paymentTimeliness === 'late' ? '#FCE5CD'
    : 'white'

  return (
    <tr style={{ background: bg, borderBottom: '1px solid #eee' }}>
      <td style={{ padding: '8px 10px', fontSize: '12px', color: '#666', whiteSpace: 'nowrap' }}>{session.time_start}</td>
      <td style={{ padding: '8px 10px', fontSize: '13px', fontWeight: '500', color: '#0f4c81' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          {session.client_name}
          {session.override_anchor_id && (
            <button onClick={() => { setEditingCutoff(!editingCutoff); setCutoffDateInput('') }} title="Pick a later date (e.g. the next cut-off) to hold this fee until then. Clear the date to put it back."
              style={{ border: 'none', background: 'none', color: session.cutoff_overridden ? '#9C27B0' : '#ccc', cursor: 'pointer', fontSize: '11px', padding: 0 }}>✎</button>
          )}
          {session.cutoff_overridden && (
            <span title={`Originally ${session.original_date}`} style={{ fontSize: '9px', padding: '1px 6px', borderRadius: '8px', background: '#F3E6FB', color: '#4C0C7C' }}>moved</span>
          )}
          {editingCutoff && (
            <span style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
              <input type="date" value={cutoffDateInput} onChange={e => setCutoffDateInput(e.target.value)}
                style={{ fontSize: '10px', padding: '2px 4px', borderRadius: '4px', border: '1px solid #ddd', width: '110px' }} />
              <button onClick={() => saveCutoffOverride(cutoffDateInput ? new Date(cutoffDateInput + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '')}
                style={{ fontSize: '10px', padding: '2px 8px', borderRadius: '4px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer' }}>Save</button>
              <button onClick={() => saveCutoffOverride('PENDING')} title="Hold this fee out of the totals until you release it"
                style={{ fontSize: '10px', padding: '2px 8px', borderRadius: '4px', border: '1px solid #EF9F27', background: '#FFF6E5', color: '#633806', cursor: 'pointer' }}>⏳ Pending</button>
              <button onClick={() => { if (window.confirm('Drop this fee? It will be removed from the totals and will not appear in Pending.')) saveCutoffOverride('DROPPED') }} title="Write this fee off"
                style={{ fontSize: '10px', padding: '2px 8px', borderRadius: '4px', border: '1px solid #E24B4A', background: '#FCEBEB', color: '#791F1F', cursor: 'pointer' }}>✕ Drop</button>
              {session.cutoff_overridden && (
                <button onClick={() => saveCutoffOverride('')} title="Reset to original date"
                  style={{ fontSize: '10px', padding: '2px 8px', borderRadius: '4px', border: '1px solid #ddd', background: 'white', cursor: 'pointer' }}>Reset</button>
              )}
            </span>
          )}
          {creditBalance > 0 && (
            <span style={{ fontSize: '10px', padding: '1px 5px', borderRadius: '6px', background: '#EAF3DE', color: '#27500A' }}>
              💳 ₱{creditBalance.toLocaleString()}
            </span>
          )}
          {!session.is_paid && (
            <button onClick={sendRemind} title="Send reminder" style={{
              padding: '2px 6px', borderRadius: '4px', border: '1px solid #EF9F27',
              background: '#FAEEDA', color: '#633806', cursor: 'pointer', fontSize: '10px'
            }}>Remind</button>
          )}
        </div>
      </td>
      <td style={{ padding: '8px 10px' }}>
      <select value={sessionType} onChange={async e => {
        setSessionType(e.target.value)
        if (session.payment_id) {
          // Paid session — update payments sheet
          await fetch('/api/payments', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'update_session_type', id: session.payment_id, session_type: e.target.value })
          })
        } else if (session.week_key && session.index !== undefined) {
          // Unpaid session — update week sheet
          await fetch('/api/sessions', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'update_type',
              week_key: session.week_key,
              rowIndex: session.index,
              session_type: e.target.value,
              amount: session.total
            })
          })
        }
      }}
      style={{ fontSize: '11px', padding: '3px 6px', borderRadius: '6px', border: '1px solid #B5D4F4', cursor: 'pointer', background: '#E6F1FB', color: '#0C447C' }}>
          <option value="">— type —</option>
          {ALL_SESSION_TYPE_OPTIONS.map(([val, label]) => (
            <option key={val} value={val}>{label}</option>
          ))}
        </select>
      </td>
      <td style={{ padding: '8px 10px' }}>
        <select value={mop} onChange={e => setMop(e.target.value)} onBlur={savePayment}
          style={{ fontSize: '12px', padding: '4px 6px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white', minWidth: '90px' }}>
          <option value="">— MOP —</option>
          {MOP_OPTIONS.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
      </td>
      <td style={{ padding: '8px 10px' }}>
        <input value={reference} onChange={e => setReference(e.target.value)} onBlur={savePayment}
          placeholder="Ref no."
          disabled={!mop || mop === 'Cash'}
          style={{
            fontSize: '12px', padding: '4px 6px', borderRadius: '6px',
            border: (mop === 'BDO' || mop === 'Union Bank') && !reference ? '1px solid #EF9F27' : '1px solid #ddd',
            width: '130px', boxSizing: 'border-box',
            background: (!mop || mop === 'Cash') ? '#6b6a6a' : 'white',
            opacity: (!mop || mop === 'Cash') ? 0.6 : 1,
            cursor: (!mop || mop === 'Cash') ? 'not-allowed' : 'text'
          }} />
      </td>
      <td style={{ padding: '8px 10px' }}>
        <input type="number" value={total} onChange={e => { const v = Number(e.target.value); setTotal(v); setCenter(v - cut); onOverride(session.id, v, cut, v - cut) }}
          onBlur={saveAmounts}
          style={{ fontSize: '12px', padding: '4px 6px', borderRadius: '6px', border: '1px solid #ddd', width: '70px', boxSizing: 'border-box', fontWeight: '500' }} />
      </td>
      <td style={{ padding: '8px 10px' }}>
        <input type="number" value={cut} onChange={e => { const v = Number(e.target.value); setCut(v); setCenter(total - v); onOverride(session.id, total, v, total - v) }}
          onBlur={saveAmounts}
          style={{ fontSize: '12px', padding: '4px 6px', borderRadius: '6px', border: '1px solid #ddd', width: '70px', boxSizing: 'border-box' }} />
      </td>
      <td style={{ padding: '8px 10px' }}>
        <input type="number" value={center} onChange={e => { const v = Number(e.target.value); setCenter(v); onOverride(session.id, total, cut, v) }}
          onBlur={saveAmounts}
          style={{ fontSize: '12px', padding: '4px 6px', borderRadius: '6px', border: '1px solid #ddd', width: '70px', boxSizing: 'border-box' }} />
      </td>
      <td style={{ padding: '8px 10px' }}>
        <input value={comments} onChange={e => setComments(e.target.value)} onBlur={saveComments}
          placeholder="Notes..." style={{ fontSize: '12px', padding: '4px 6px', borderRadius: '6px', border: '1px solid #ddd', width: '100px', boxSizing: 'border-box' }} />
      </td>
      <td style={{ padding: '8px 10px', background: bg }}>
        {!isPaid ? (
          <div style={{ display: 'flex', gap: '4px', flexWrap: 'nowrap', alignItems: 'center' }}>
            <button onClick={() => setPaymentTimeliness(paymentTimeliness === 'late' ? null : (paymentTimeliness === null ? '' : 'late'))} style={{
              fontSize: '10px', padding: '3px 10px', borderRadius: '5px', flexShrink: 0,
              border: paymentTimeliness === null ? '1px solid #ddd' : paymentTimeliness === 'late' ? '1px solid #E69138' : '1px solid #97C459',
              background: paymentTimeliness === null ? '#f5f5f5' : paymentTimeliness === 'late' ? '#FCE5CD' : '#EAF3DE',
              color: paymentTimeliness === null ? '#999' : paymentTimeliness === 'late' ? '#7F3F00' : '#27500A', cursor: 'pointer', fontWeight: '500'
            }}>{paymentTimeliness === null ? 'Set...' : paymentTimeliness === 'late' ? 'Late' : 'On time'}</button>
            {paymentTimeliness === 'late' && (
              <input type="date" value={actualPaymentDate} onChange={e => setActualPaymentDate(e.target.value)}
                style={{ fontSize: '9px', padding: '3px 2px', borderRadius: '5px', border: !actualPaymentDate ? '1px solid #EF9F27' : '1px solid #ddd', width: '78px', flexShrink: 0 }} />
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', gap: '4px', flexWrap: 'nowrap', alignItems: 'center' }}>
            <button onClick={() => paymentTimeliness === 'late' ? saveTimeliness('', '') : saveTimeliness('late', actualPaymentDate)} style={{
              fontSize: '10px', padding: '3px 10px', borderRadius: '5px', flexShrink: 0,
              border: paymentTimeliness === 'late' ? '1px solid #E69138' : '1px solid #97C459',
              background: paymentTimeliness === 'late' ? '#FCE5CD' : '#EAF3DE',
              color: paymentTimeliness === 'late' ? '#7F3F00' : '#27500A', cursor: 'pointer', fontWeight: '500'
            }}>{paymentTimeliness === 'late' ? 'Late' : 'On time'}</button>
            {paymentTimeliness === 'late' && (
              <input type="date" value={actualPaymentDate} onChange={e => saveTimeliness('late', e.target.value)}
                style={{ fontSize: '9px', padding: '3px 2px', borderRadius: '5px', border: !actualPaymentDate ? '1px solid #EF9F27' : '1px solid #ddd', width: '78px', flexShrink: 0 }} />
            )}
          </div>
        )}
      </td>
      <td style={{ padding: '8px 10px', background: bg }}>
        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
          <button onClick={() => applyDeduction(10)} title="Deduct 10% from cut, add to center"
            style={{ fontSize: '10px', padding: '3px 7px', borderRadius: '5px', border: '1px solid #EF9F27', background: '#FAEEDA', color: '#633806', cursor: 'pointer', fontWeight: '500' }}>-10%</button>
          <button onClick={() => applyDeduction(5)} title="Deduct 5% from cut, add to center"
            style={{ fontSize: '10px', padding: '3px 7px', borderRadius: '5px', border: '1px solid #EF9F27', background: '#FAEEDA', color: '#633806', cursor: 'pointer', fontWeight: '500' }}>-5%</button>
          {Number(cut) !== Number(session.normal_cut ?? session.therapist_cut) && (
            <button onClick={resetDeduction} title="Restore original cut"
              style={{ fontSize: '10px', padding: '3px 7px', borderRadius: '5px', border: '1px solid #ddd', background: 'white', color: '#666', cursor: 'pointer' }}>Reset</button>
          )}
        </div>
      </td>
    </tr>
  )
}

function LedgerTab({ therapistData, therapistName, onPaid, allMonths = [], loadedMonths = new Set(), loadingMonths = new Set(), onLoadMonth, clients, pfReleases = [], onToggleConfirm, onRelease }) {
  const currentMonthKey = (() => {
    const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }))
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  })()

  const [collapsed, setCollapsed] = useState({})
  const [releaseModal, setReleaseModal] = useState(null)
  const [releaseForm, setReleaseForm] = useState({ sent_via: 'Cash', date_sent: '', notes: '' })
  const [savingRelease, setSavingRelease] = useState(false)
  const [overrides, setOverrides] = useState({})

  function getPeriod(dateStr) {
    if (!dateStr) return 1
    const day = parseInt(dateStr.split(' ')[1] || dateStr.split('/')[1] || '1')
    return day <= 15 ? 1 : 2
  }

  function getPeriodLabel(monthLabel, period) {
    return `${monthLabel} (${period === 1 ? '1–15' : '16–end'})`
  }

  function getPeriodSessions(sessions, period) {
    return sessions.filter(s => getPeriod(s.date) === period)
  }

  function formatMonthLabel(monthKey) {
    const [y, m] = monthKey.split('-').map(Number)
    return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  }

  // Every known month (from allMonths), merged with whichever ones actually
  // have loaded session data for this therapist right now.
  const loadedMonthEntries = Object.entries(therapistData || {})
  const allMonthKeys = [...new Set([...allMonths, ...loadedMonthEntries.map(([k]) => k)])].sort((a, b) => b.localeCompare(a))

  const months = allMonthKeys.map(key => {
    const existing = loadedMonthEntries.find(([k]) => k === key)
    return [key, existing ? existing[1] : { label: formatMonthLabel(key), dates: {}, __unloaded: !loadedMonths.has(key) }]
  })

  useEffect(() => {
    const initial = {}
    months.forEach(([key]) => {
      initial[key] = key !== currentMonthKey
    })
    setCollapsed(initial)
  }, [therapistName])

  if (months.length === 0) {
    return (
      <div style={{ textAlign: 'center', padding: '3rem', color: '#999', background: '#f8f9fa', borderRadius: '12px' }}>
        No sessions recorded for {therapistName} yet.
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {releaseModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '380px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>Mark as released</h3>
            <p style={{ margin: '0 0 1.25rem', fontSize: '13px', color: '#999' }}>{releaseModal.label}</p>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '6px' }}>Sent via</label>
              <div style={{ display: 'flex', gap: '8px' }}>
                {['Cash', 'Bank Transfer'].map(opt => (
                  <button key={opt} onClick={() => setReleaseForm({ ...releaseForm, sent_via: opt })} style={{
                    padding: '7px 16px', borderRadius: '20px', cursor: 'pointer', fontSize: '13px',
                    border: releaseForm.sent_via === opt ? '2px solid #0f4c81' : '1px solid #ddd',
                    background: releaseForm.sent_via === opt ? '#E6F1FB' : 'white',
                    color: releaseForm.sent_via === opt ? '#0f4c81' : '#666',
                    fontWeight: releaseForm.sent_via === opt ? '500' : '400'
                  }}>{opt}</button>
                ))}
              </div>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Date sent</label>
              <input type="date" value={releaseForm.date_sent} onChange={e => setReleaseForm({ ...releaseForm, date_sent: e.target.value })}
                style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
            </div>
            <div style={{ marginBottom: '1.5rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Notes (optional)</label>
              <input value={releaseForm.notes} onChange={e => setReleaseForm({ ...releaseForm, notes: e.target.value })}
                placeholder="Any notes..."
                style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
            </div>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => setReleaseModal(null)} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={async () => {
                if (!releaseForm.date_sent) return alert('Please enter a date')
                setSavingRelease(true)
                await onRelease(releaseModal.monthKey, releaseModal.period, releaseForm.sent_via, releaseForm.date_sent, releaseForm.notes)
                setReleaseModal(null)
                setSavingRelease(false)
              }} disabled={savingRelease} style={{
                padding: '8px 20px', borderRadius: '6px', border: 'none',
                background: '#0f4c81', color: 'white', cursor: 'pointer', fontWeight: '500',
                opacity: savingRelease ? 0.5 : 1
              }}>{savingRelease ? 'Saving...' : 'Confirm release'}</button>
            </div>
          </div>
        </div>
      )}
      {months.map(([monthKey, monthData]) => {
        const isUnloaded = monthData.__unloaded
        const isLoadingThisMonth = loadingMonths.has(monthKey)
        const allSessions = Object.values(monthData.dates).flat()
        const unpaidCount = allSessions.filter(s => !s.is_paid).length
        const isCollapsed = collapsed[monthKey]

        const sortedDates = Object.entries(monthData.dates)
          .sort(([a], [b]) => parseDate(a) - parseDate(b))

        return (
          <div key={monthKey} style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', overflow: 'hidden' }}>
            {/* Month header */}
            <div onClick={() => {
              const willExpand = isCollapsed
              setCollapsed(prev => ({ ...prev, [monthKey]: !prev[monthKey] }))
              if (willExpand && isUnloaded && onLoadMonth) onLoadMonth(monthKey)
            }}
              style={{ padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', background: '#f8f9fa', userSelect: 'none' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontWeight: '600', color: '#0f4c81', fontSize: '14px' }}>{monthData.label}</span>
                {!isUnloaded && unpaidCount > 0 && (
                  <span style={{ fontSize: '11px', padding: '2px 8px', borderRadius: '10px', background: '#FFE4EF', color: '#791F1F', fontWeight: '500' }}>
                    {unpaidCount} unpaid
                  </span>
                )}
              </div>
              <span style={{ color: '#999', fontSize: '12px' }}>{isCollapsed ? '▶' : '▼'}</span>
            </div>

            {!isCollapsed && isUnloaded && (
              <div style={{ padding: '2rem', textAlign: 'center', color: '#999', fontSize: '13px' }}>
                {isLoadingThisMonth ? 'Loading…' : 'Click to load this month'}
              </div>
            )}

            {!isCollapsed && !isUnloaded && (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ background: '#f0f4f8' }}>
                        {['Time', 'Client', 'Type of Service', 'MOP', 'Ref No.', 'Total', 'Cut', 'Center', 'Comments', 'Paid When', 'Deduction'].map(h => (
                        <th key={h} style={{ padding: '8px 10px', textAlign: 'left', color: '#666', fontWeight: '500', borderBottom: '1px solid #e0e0e0', whiteSpace: 'nowrap', fontSize: '12px' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const period1Dates = sortedDates.filter(([date]) => {
                        const day = parseInt((date || '').split(' ')[1] || '1')
                        return day <= 15
                      })
                      const period2Dates = sortedDates.filter(([date]) => {
                        const day = parseInt((date || '').split(' ')[1] || '1')
                        return day > 15
                      })

                      const renderDateRows = ([date, sessions]) => {
                        const dateTotal = sessions.reduce((sum, s) => sum + (overrides[s.id]?.total ?? s.total ?? 0), 0)
                        const dateCut = sessions.reduce((sum, s) => sum + (overrides[s.id]?.cut ?? s.therapist_cut ?? 0), 0)
                        const dateCenter = sessions.reduce((sum, s) => sum + (overrides[s.id]?.center ?? s.center ?? 0), 0)
                        const parseT = t => {
                          if (!t) return 0
                          const [time, period] = t.split(' ')
                          let [h, m] = time.split(':').map(Number)
                          if (period === 'PM' && h !== 12) h += 12
                          if (period === 'AM' && h === 12) h = 0
                          return h * 60 + m
                        }
                        const sortedSessions = [...sessions].sort((a, b) => {
                          const aAbsent = a.status === 'Absent' ? 1 : 0
                          const bAbsent = b.status === 'Absent' ? 1 : 0
                          if (aAbsent !== bAbsent) return aAbsent - bAbsent
                          return parseT(a.time_start) - parseT(b.time_start)
                        })
                        return [
                          <tr key={`date-${date}`} style={{ background: '#E6F1FB' }}>
                            <td colSpan={11} style={{ padding: '6px 10px', fontSize: '12px', fontWeight: '600', color: '#0f4c81' }}>
                              {date} <span style={{ fontWeight: '400', color: '#666', marginLeft: '8px' }}>({sessions.length} session{sessions.length !== 1 ? 's' : ''})</span>
                            </td>
                          </tr>,
                          ...sortedSessions.map((s, i) => (
                            <LedgerRow
                              key={s.id}
                              session={s}
                              onPaid={onPaid}
                              onLoadMonth={onLoadMonth}
                              clients={clients}
                              onOverride={(id, t, c, ce) => setOverrides(prev => ({ ...prev, [id]: { total: t, cut: c, center: ce } }))}
                            />
                          )),
                          <tr key={`subtotal-${date}`} style={{ background: '#f8f9fa', borderTop: '2px solid #e0e0e0' }}>
                            <td colSpan={5} style={{ padding: '6px 10px', fontSize: '12px', color: '#666', fontStyle: 'italic' }}>{date} subtotal</td>
                            <td style={{ padding: '6px 10px', fontSize: '12px', fontWeight: '600', color: '#0f4c81' }}>₱{dateTotal.toLocaleString()}</td>
                            <td style={{ padding: '6px 10px', fontSize: '12px', fontWeight: '600', color: '#1D9E75' }}>₱{dateCut.toLocaleString()}</td>
                            <td colSpan={4} style={{ padding: '6px 10px', fontSize: '12px', fontWeight: '600', color: '#633806' }}>₱{dateCenter.toLocaleString()}</td>
                          </tr>
                        ]
                      }

                      const renderPeriodRow = (period) => {
                        const periodSessions = getPeriodSessions(allSessions, period)
                        if (periodSessions.length === 0) return null
                        const periodTotal = periodSessions.reduce((sum, s) => sum + (overrides[s.id]?.total ?? s.total ?? 0), 0)
                        const periodCut = periodSessions.reduce((sum, s) => sum + (overrides[s.id]?.cut ?? s.therapist_cut ?? 0), 0)
                        const periodCenter = periodSessions.reduce((sum, s) => sum + (overrides[s.id]?.center ?? s.center ?? 0), 0)
                        const periodLabel = getPeriodLabel(monthData.label, period)
                        const release = pfReleases.find(r => r.month_key === monthKey && r.period === String(period) && r.released)
                        const confirmation = pfReleases.find(r => r.month_key === monthKey && r.period === String(period) && r.confirmed_at)
                        return (
                          <tr key={`period-${period}`} style={{ background: '#fffbe6', borderTop: '2px solid #fcc200', borderBottom: '2px solid #fcc200' }}>
                            <td colSpan={5} style={{ padding: '6px 10px', fontSize: '11px', color: '#0f4c81' }}>{periodLabel}</td>
                            <td style={{ padding: '6px 10px', fontSize: '12px', fontWeight: '600', color: '#0f4c81' }}>₱{periodTotal.toLocaleString()}</td>
                            <td style={{ padding: '6px 10px', fontSize: '12px', fontWeight: '600', color: '#1D9E75' }}>₱{periodCut.toLocaleString()}</td>
                            <td style={{ padding: '6px 10px', fontSize: '12px', fontWeight: '600', color: '#633806' }}>₱{periodCenter.toLocaleString()}</td>
                            <td colSpan={3} style={{ padding: '6px 10px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                {release ? (
                                  <span style={{ fontSize: '11px', padding: '2px 8px', borderRadius: '8px', background: '#EAF3DE', color: '#27500A', fontWeight: '500' }}>
                                    ✓ Released {release.date_sent} via {release.sent_via}
                                  </span>
                                ) : (
                                  <button onClick={() => {
                                    setReleaseModal({ monthKey, period, label: periodLabel })
                                    setReleaseForm({ sent_via: 'Cash', date_sent: '', notes: '' })
                                  }} style={{
                                    padding: '4px 10px', borderRadius: '6px', border: '1px solid #0f4c81',
                                    background: '#E6F1FB', color: '#0f4c81', cursor: 'pointer', fontSize: '11px', fontWeight: '500'
                                  }}>Mark as released</button>
                                )}
                                <button onClick={() => onToggleConfirm && onToggleConfirm(monthKey, period, !!confirmation)}
                                  title={confirmation ? 'Click to undo' : 'Mark as confirmed by therapist'} style={{
                                    padding: '4px 10px', borderRadius: '6px', fontSize: '11px', fontWeight: '500', cursor: 'pointer',
                                    border: confirmation ? '1px solid #97C459' : '1px solid #0f4c81',
                                    background: confirmation ? '#EAF3DE' : '#E6F1FB',
                                    color: confirmation ? '#27500A' : '#0f4c81'
                                  }}>{confirmation ? `✓ Confirmed by therapist · ${confirmation.confirmed_at}` : 'Confirmed by therapist'}</button>
                              </div>
                            </td>
                          </tr>
                        )
                      }

                      const mTotal = allSessions.reduce((sum, s) => sum + (overrides[s.id]?.total ?? s.total ?? 0), 0)
                      const mCut = allSessions.reduce((sum, s) => sum + (overrides[s.id]?.cut ?? s.therapist_cut ?? 0), 0)
                      const mCenter = allSessions.reduce((sum, s) => sum + (overrides[s.id]?.center ?? s.center ?? 0), 0)

                      return (
                        <>
                          {period1Dates.flatMap(renderDateRows)}
                          {renderPeriodRow(1)}
                          <tr key="separator-1"><td colSpan={11} style={{ padding: '6px', background: '#f16a6a', borderTop: '1px solid #f16a6a', borderBottom: '1px solid #f16a6a' }}></td></tr>
                          {period2Dates.flatMap(renderDateRows)}
                          {renderPeriodRow(2)}
                          <tr style={{ background: '#0f4c81', borderTop: '3px solid #fcc200' }}>
                            <td colSpan={5} style={{ padding: '8px 10px', fontSize: '12px', fontWeight: '600', color: 'white' }}>{monthData.label} TOTAL</td>
                            <td style={{ padding: '8px 10px', fontSize: '13px', fontWeight: '700', color: 'white' }}>₱{mTotal.toLocaleString()}</td>
                            <td style={{ padding: '8px 10px', fontSize: '13px', fontWeight: '700', color: '#97C459' }}>₱{mCut.toLocaleString()}</td>
                            <td style={{ padding: '8px 10px', fontSize: '13px', fontWeight: '700', color: '#fcc200' }}>₱{mCenter.toLocaleString()}</td>
                            <td colSpan={3} />
                          </tr>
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
  )
}

function SettleModal({ payModal, payForm, setPayForm, clientCredit, creditNotes, saving, onClose, onConfirm }) {
  if (!payModal) return null
  const isPartial = !payForm.use_credit && !payForm.split && payForm.amount < (payModal?.amount || 0)

  return (
    <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '420px', maxWidth: '90vw', maxHeight: '90vh', overflowY: 'auto' }}>
        <h3 style={{ margin: '0 0 1rem', color: '#0f4c81' }}>Settle payment</h3>
        <div style={{ background: '#f8f9fa', borderRadius: '8px', padding: '10px 12px', marginBottom: '1rem' }}>
          <div style={{ fontWeight: '500', color: '#0f4c81' }}>{payModal.client_name}</div>
          <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>{payModal.therapist} · {payModal.date} · {payModal.time_start}</div>
          <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>Status: {payModal.status} · Balance due: ₱{Number(payModal.amount || 0).toLocaleString()}</div>
          <div style={{ marginTop: '8px' }}>
            <label style={{ fontSize: '11px', color: '#666', display: 'block', marginBottom: '3px' }}>Session type</label>
            <select value={payForm.session_type || payModal.session_type || ''}
              onChange={e => setPayForm({ ...payForm, session_type: e.target.value })}
              style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '12px' }}>
              {ALL_SESSION_TYPE_OPTIONS.map(([val, label]) => <option key={val} value={val}>{label}</option>)}
            </select>
          </div>
          {clientCredit > 0 && (
            <div style={{ marginTop: '6px', background: '#EAF3DE', padding: '6px 8px', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <span style={{ fontSize: '12px', color: '#27500A' }}>💳 Credit available: ₱{clientCredit.toLocaleString()}</span>
              {creditNotes?.date && <span style={{ fontSize: '11px', color: '#27500A' }}>📅 {creditNotes.date}</span>}
              {creditNotes?.mop && <span style={{ fontSize: '11px', color: '#27500A' }}>💳 {creditNotes.mop}{creditNotes.reference ? ` · ${creditNotes.reference}` : ''}</span>}
              {creditNotes?.comments && <span style={{ fontSize: '11px', color: '#27500A' }}>📝 {creditNotes.comments}</span>}
            </div>
          )}
        </div>
        <div style={{ marginBottom: '12px' }}>
          <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Amount (₱)</label>
          <input type="number" value={payForm.amount}
            onChange={e => { const val = Number(e.target.value); setPayForm({ ...payForm, amount: val, split_cash: val }) }}
            onFocus={e => { if (payForm.amount === 0) setPayForm({ ...payForm, amount: '', split_cash: '' }) }}
            onBlur={e => { if (payForm.amount === '') setPayForm({ ...payForm, amount: 0, split_cash: 0 }) }}
            style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '16px', fontWeight: '500', boxSizing: 'border-box' }} />
          {payForm.amount > 0 && isPartial && <div style={{ marginTop: '6px', padding: '8px 10px', borderRadius: '6px', background: '#FAEEDA', border: '1px solid #EF9F27', fontSize: '12px', color: '#633806' }}>⚠️ Partial — ₱{((payModal?.amount || 0) - payForm.amount).toLocaleString()} remaining. Will be recorded as advance credit.</div>}
          {payForm.amount > 0 && !isPartial && !payForm.use_credit && !payForm.split && <div style={{ marginTop: '6px', padding: '8px 10px', borderRadius: '6px', background: '#EAF3DE', border: '1px solid #97C459', fontSize: '12px', color: '#27500A' }}>✓ Full payment — session will be marked as paid.</div>}
        </div>
        {clientCredit > 0 && (
          <div style={{ marginBottom: '12px', padding: '10px 12px', background: '#EAF3DE', borderRadius: '8px', border: '1px solid #97C459' }}>
            <div style={{ fontSize: '12px', fontWeight: '500', color: '#27500A', marginBottom: '8px' }}>Use available credit:</div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {[
                ...(clientCredit >= payModal.amount ? [{ key: 'full', label: 'Use full credit', active: payForm.use_credit && !payForm.split }] : []),
                { key: 'split', label: 'Split payment', active: payForm.split },
                { key: 'normal', label: 'Pay normally', active: !payForm.use_credit && !payForm.split },
              ].map(opt => (
                <button key={opt.key} onClick={() => {
                  if (opt.key === 'full') setPayForm({ ...payForm, use_credit: true, split: false, amount: payModal.amount })
                  else if (opt.key === 'split') setPayForm({ ...payForm, split: true, use_credit: false, amount: payModal.amount, split_credit: Math.min(clientCredit, payModal.amount), split_cash: Math.max(0, payModal.amount - clientCredit) })
                  else setPayForm({ ...payForm, use_credit: false, split: false })
                }} style={{ padding: '6px 12px', borderRadius: '20px', cursor: 'pointer', fontSize: '12px', border: 'none', background: opt.active ? '#27500A' : 'white', color: opt.active ? 'white' : '#27500A', fontWeight: '500' }}>{opt.label}</button>
              ))}
            </div>
            {payForm.split && (
              <div style={{ marginTop: '10px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <div>
                  <label style={{ fontSize: '11px', color: '#666', display: 'block', marginBottom: '3px' }}>Credit amount</label>
                  <input type="number" value={payForm.split_credit} onChange={e => setPayForm({ ...payForm, split_credit: Number(e.target.value), split_cash: Math.max(0, payModal.amount - Number(e.target.value)) })} style={{ width: '100%', padding: '6px', borderRadius: '6px', border: '1px solid #97C459', fontSize: '13px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', color: '#666', display: 'block', marginBottom: '3px' }}>Cash amount</label>
                  <input type="number" value={payForm.split_cash} onChange={e => setPayForm({ ...payForm, split_cash: Number(e.target.value), split_credit: Math.max(0, payModal.amount - Number(e.target.value)) })} style={{ width: '100%', padding: '6px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '13px', boxSizing: 'border-box' }} />
                </div>
              </div>
            )}
          </div>
        )}
        {!payForm.use_credit && (
          <div style={{ marginBottom: '1.25rem' }}>
            <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '6px' }}>Mode of payment</label>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {MOP_OPTIONS.map(mop => (
                <button key={mop} onClick={() => setPayForm({ ...payForm, mop, reference: '' })} style={{ padding: '7px 16px', borderRadius: '20px', cursor: 'pointer', fontSize: '13px', border: payForm.mop === mop ? '2px solid #0f4c81' : '1px solid #ddd', background: payForm.mop === mop ? '#E6F1FB' : 'white', color: payForm.mop === mop ? '#0f4c81' : '#666', fontWeight: payForm.mop === mop ? '500' : '400' }}>{mop}</button>
              ))}
            </div>
            {(payForm.mop === 'BDO' || payForm.mop === 'Union Bank') && !payForm.use_credit && (
              <div style={{ marginTop: '8px' }}>
                <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Reference number <span style={{ color: '#E24B4A' }}>*</span></label>
                <input value={payForm.reference || ''} onChange={e => setPayForm({ ...payForm, reference: e.target.value })} style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: !payForm.reference ? '2px solid #EF9F27' : '1px solid #97C459', fontSize: '14px', boxSizing: 'border-box' }} />
              </div>
            )}
          </div>
        )}
        <div style={{ marginBottom: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <label style={{ fontSize: '12px', color: '#666', flexShrink: 0 }}>Payment timing</label>
            <div style={{ display: 'flex', gap: '8px' }}>
            {[{ v: '', label: 'On time' }, { v: 'late', label: 'Late' }].map(opt => (
              <button key={opt.label} onClick={() => setPayForm({ ...payForm, payment_timeliness: opt.v, actual_payment_date: opt.v ? payForm.actual_payment_date : '' })} style={{
                padding: '7px 16px', borderRadius: '20px', cursor: 'pointer', fontSize: '13px',
                border: payForm.payment_timeliness === opt.v ? `2px solid ${opt.v ? '#E69138' : '#97C459'}` : '1px solid #ddd',
                background: payForm.payment_timeliness === opt.v ? (opt.v ? '#FCE5CD' : '#EAF3DE') : 'white',
                color: payForm.payment_timeliness === opt.v ? (opt.v ? '#7F3F00' : '#27500A') : '#666',
                fontWeight: payForm.payment_timeliness === opt.v ? '500' : '400'
              }}>{opt.label}</button>
            ))}
            </div>
          </div>
          {payForm.payment_timeliness === 'late' && (
            <div style={{ marginTop: '8px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Actual date paid <span style={{ color: '#E24B4A' }}>*</span></label>
              <input type="date" value={payForm.actual_payment_date} onChange={e => setPayForm({ ...payForm, actual_payment_date: e.target.value })}
                style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: !payForm.actual_payment_date ? '2px solid #EF9F27' : '1px solid #97C459', fontSize: '14px', boxSizing: 'border-box' }} />
            </div>
          )}
        </div>
        <div style={{ background: '#EAF3DE', borderRadius: '8px', padding: '10px 14px', marginBottom: '1rem', display: 'flex', justifyContent: 'space-between' }}>
          <span style={{ color: '#27500A', fontWeight: '500' }}>Total due</span>
          <span style={{ color: '#27500A', fontWeight: '700', fontSize: '18px' }}>₱{Number(payModal.amount || 0).toLocaleString()}</span>
        </div>
        <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
          <button onClick={onConfirm} disabled={saving || !payForm.amount || ((payForm.mop === 'BDO' || payForm.mop === 'Union Bank') && !payForm.use_credit && !payForm.reference) || payForm.payment_timeliness === null || (payForm.payment_timeliness === 'late' && !payForm.actual_payment_date)} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#1D9E75', color: 'white', cursor: 'pointer', fontWeight: '500', opacity: (saving || !payForm.amount || ((payForm.mop === 'BDO' || payForm.mop === 'Union Bank') && !payForm.use_credit && !payForm.reference) || payForm.payment_timeliness === null || (payForm.payment_timeliness === 'late' && !payForm.actual_payment_date)) ? 0.5 : 1 }}>
            {saving ? 'Saving...' : `Confirm ₱${Number(payForm.amount || 0).toLocaleString()}`}
          </button>
        </div>
      </div>
    </div>
  )
}

function OutstandingByDayTab({ clients, onSettle }) {
  const [unpaidSessions, setUnpaidSessions] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [collapsedDays, setCollapsedDays] = useState({})
  const [creditTransactions, setCreditTransactions] = useState([])
  const [payModal, setPayModal] = useState(null)
  const [payForm, setPayForm] = useState({ mop: 'Cash', amount: 0, use_credit: false, split: false, split_credit: 0, split_cash: 0 })
  const [clientCredit, setClientCredit] = useState(0)
  const [creditNotes, setCreditNotes] = useState({ mop: '', reference: '', comments: '', date: '' })
  const [saving, setSaving] = useState(false)

  useEffect(() => { fetchOutstanding(true) }, [])

  async function fetchOutstanding(showLoading = false) {
    if (showLoading) setLoading(true)
    setLoadError(false)
    const json = await fetchJSON('/api/payments?action=outstanding')
    if (json.success) {
      setUnpaidSessions(json.data)
      setCollapsedDays(prev => {
        if (Object.keys(prev).length > 0) return prev
        const dates = {}
        json.data.forEach(s => { if (s.date) dates[s.date] = true })
        return dates
      })
    } else {
      setLoadError(true)
    }
    setLoading(false)
  }

  async function openSettle(session) {
    setPayModal(session)
    const initialAmount = Number(session.amount) || 0
    setPayForm({ mop: 'Cash', amount: initialAmount, use_credit: false, split: false, split_credit: 0, split_cash: initialAmount, session_type: session.session_type || '', payment_timeliness: null, actual_payment_date: '' })
    const res = await fetch(`/api/credits?client=${encodeURIComponent(session.client_name)}`)
    const json = await res.json()
    if (json.success) setClientCredit(Number(json.credit_balance) || 0)
    const payRes = await fetch(`/api/payments?client=${encodeURIComponent(session.client_name)}&type=advance`)
    const payJson = await payRes.json()
    if (payJson.success) {
      const advances = payJson.data
      const latest = advances.length > 0 ? advances[advances.length - 1] : null
      setCreditNotes({
        mop: latest?.mop || '',
        reference: latest?.reference || '',
        comments: latest?.comments || '',
        date: latest?.date || ''
      })
    }
  }

  async function settlePayment() {
    setSaving(true)
    const isPartial = !payForm.use_credit && !payForm.split && payModal.amount > 0 && Number(payForm.amount) < Number(payModal.amount)
    if (isPartial) {
      const today = new Date().toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric' })
      await fetch('/api/credits', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add_credit', client_name: payModal.client_name, amount: Number(payForm.amount) || Number(payModal.amount), mop: payForm.mop, date: today, note: `Partial payment for ${payModal.date}` })
      })
    } else if (payModal.is_document) {
      const today = new Date().toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric' })
      const mop = payForm.use_credit ? 'Credit' : payForm.split ? 'Split' : payForm.mop
      await saveJSON('/api/documents', 'PATCH', { action: 'pay', index: payModal.index, client_name: payModal.client_name, amount: payModal.amount, mop }, 'Document payment')
      await fetch('/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'log', client_name: payModal.client_name, therapist: payModal.therapist, session_id: `DOC-${payModal.id}`, amount: payModal.amount, mop, session_type: payForm.session_type || payModal.session_type, date: today, payment_type: 'document', reference: payForm.reference || '' }) })
      if (payForm.use_credit || payForm.split) {
        const creditAmount = payForm.split ? payForm.split_credit : payModal.amount
        await fetch('/api/credits', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'apply_credit', client_name: payModal.client_name, amount: creditAmount, credit_balance: clientCredit }) })
      }
    } else {
      let creditRef = ''
      let creditMop = 'Credit'
      if (payForm.use_credit || payForm.split) {
        const payData = await fetch(`/api/payments?client=${encodeURIComponent(payModal.client_name)}&type=advance`).then(r => r.json())
        if (payData.success) {
          const advances = payData.data
          const latestAdvance = advances.length > 0 ? advances[advances.length - 1] : null
          creditRef = latestAdvance?.reference || ''
          creditMop = latestAdvance?.mop || 'Credit'
        }
      }
      await saveJSON('/api/sessions', 'PATCH', { action: 'pay', week_key: payModal.week_key, rowIndex: payModal.index, session_id: payModal.id, client_name: payModal.client_name, therapist: payModal.therapist, date: payModal.date, session_type: payModal.session_type || 'Regular', mop: payForm.use_credit ? creditMop : payForm.split ? 'Split' : payForm.mop, amount: Number(payForm.amount) || Number(payModal.amount), use_credit: payForm.use_credit, split: payForm.split, split_credit: payForm.split_credit, split_cash: payForm.split_cash, credit_balance: clientCredit, reference: payForm.reference || creditRef, payment_timeliness: payForm.payment_timeliness, actual_payment_date: payForm.actual_payment_date }, 'Payment')
    }
    setPayModal(null)
    fetchOutstanding()
    setSaving(false)
  }

  const isPartial = !payForm.use_credit && !payForm.split && payForm.amount < (payModal?.amount || 0)

  return (
    <div>
      <SettleModal
        payModal={payModal}
        payForm={payForm}
        setPayForm={setPayForm}
        clientCredit={clientCredit}
        creditNotes={creditNotes}
        saving={saving}
        onClose={() => setPayModal(null)}
        onConfirm={settlePayment}
      />
      {loading ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#999' }}>Loading outstanding sessions...</div>
      ) : loadError ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#791F1F', background: '#FCEBEB', borderRadius: '12px' }}>
          Couldn't load outstanding balances. <button onClick={() => fetchOutstanding(true)} style={{ background: 'none', border: 'none', color: '#0f4c81', textDecoration: 'underline', cursor: 'pointer', fontSize: 'inherit' }}>Tap to retry</button>
        </div>
      ) : unpaidSessions.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#1D9E75', background: '#EAF3DE', borderRadius: '12px' }}>All caught up — no outstanding balances!</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {(() => {
          const byDate = {}
          unpaidSessions.forEach(s => {
            const key = s.date || 'Unknown'
            if (!byDate[key]) byDate[key] = []
            byDate[key].push(s)
          })

          return Object.entries(byDate)
            .sort(([a], [b]) => parseDate(b) - parseDate(a))
            .map(([date, dateSessions]) => {
              // Group by therapist within each date
              const byTherapist = {}
              dateSessions.forEach(s => {
                const key = s.therapist || 'Unknown'
                if (!byTherapist[key]) byTherapist[key] = []
                byTherapist[key].push(s)
              })
              // Sort each therapist's sessions by time
              Object.values(byTherapist).forEach(sessions => {
              sessions.sort((a, b) => {
                const parseT = t => {
                  if (!t) return 0
                  const [time, period] = t.split(' ')
                  let [h, m] = time.split(':').map(Number)
                  if (period === 'PM' && h !== 12) h += 12
                  if (period === 'AM' && h === 12) h = 0
                  return h * 60 + m
                }
                return parseT(a.time_start) - parseT(b.time_start)
              })
              })
                const totalOwed = dateSessions.reduce((sum, s) => sum + Number(s.amount || 0), 0)
                return (
                  <div key={date}>
                  <div onClick={() => setCollapsedDays(prev => ({ ...prev, [date]: !prev[date] }))}
                    style={{ fontSize: '13px', fontWeight: '600', color: '#0f4c81', marginBottom: '8px', padding: '4px 0', borderBottom: '2px solid #E6F1FB', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', userSelect: 'none' }}>
                    <span>{date} <span style={{ fontSize: '11px', color: '#999', fontWeight: '400' }}>{collapsedDays[date] ? '▶' : '▼'}</span></span>
                    <span style={{ fontSize: '13px', color: '#E24B4A', fontWeight: '700' }}>₱{totalOwed.toLocaleString()} total</span>
                  </div>
                  {!collapsedDays[date] && (() => {
                    const byTherapist = {}
                    dateSessions.forEach(s => {
                      const key = s.therapist || 'Unknown'
                      if (!byTherapist[key]) byTherapist[key] = []
                      byTherapist[key].push(s)
                    })
                    Object.values(byTherapist).forEach(sessions => {
                      sessions.sort((a, b) => {
                        const parseT = t => {
                          if (!t) return 0
                          const [time, period] = t.split(' ')
                          let [h, m] = time.split(':').map(Number)
                          if (period === 'PM' && h !== 12) h += 12
                          if (period === 'AM' && h === 12) h = 0
                          return h * 60 + m
                        }
                        return parseT(a.time_start) - parseT(b.time_start)
                      })
                    })
                    return Object.entries(byTherapist).sort(([a], [b]) => a.localeCompare(b)).map(([therapistName, therapistSessions]) => (
                        <div key={therapistName} style={{ marginBottom: '12px' }}>
                          <div style={{ fontSize: '11px', fontWeight: '600', color: '#0f4c81', padding: '4px 8px', background: '#E6F1FB', borderRadius: '6px', marginBottom: '4px' }}>
                            {therapistName}
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            {therapistSessions.map((s, i) => {
                              const client = clients.find(c => c.name === s.client_name)
                              return (
                                <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderRadius: '8px', background: 'white', border: '1px solid #F09595' }}>
                                  <div>
                                    <div style={{ fontSize: '13px', fontWeight: '500', color: '#791F1F' }}>
                                      {s.client_name}
                                      {client?.credit_balance > 0 && <span style={{ marginLeft: '8px', fontSize: '11px', padding: '2px 6px', borderRadius: '8px', background: '#EAF3DE', color: '#27500A' }}>💳 ₱{Number(client.credit_balance).toLocaleString()} credit</span>}
                                    </div>
                                    <div style={{ fontSize: '11px', color: '#999', marginTop: '3px' }}>{s.time_start}–{s.time_end} · {statusLabel(s.status)} · {sessionTypeLabel(s.session_type || 'Regular')}</div>
                                  </div>
                                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}>
                                    <span style={{ fontSize: '13px', fontWeight: '500', color: '#E24B4A' }}>₱{Number(s.amount || 0).toLocaleString()}</span>
                                    <button onClick={() => openSettle(s)} style={{ padding: '5px 12px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer', fontSize: '12px', fontWeight: '500' }}>Settle</button>
                                    <button onClick={async () => {
                                      if (!confirm(`Mark ${s.client_name} as Absent? This will remove the outstanding balance.`)) return
                                      await fetch('/api/sessions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({ action: 'status', week_key: s.week_key, rowIndex: s.index, status: 'Absent', client_name: s.client_name, amount: s.amount, session_id: s.id }) })
                                      fetchOutstanding()
                                    }} style={{ padding: '5px 10px', borderRadius: '6px', border: '1px solid #fcc', background: '#fff5f5', color: '#c00', cursor: 'pointer', fontSize: '12px' }}>Absent</button>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      ))
                    })()}
                  </div>
                )
              })
          })()}
        </div>
      )}
    </div>
  )
}

function OutstandingTab({ clients }) {
  const [unpaidSessions, setUnpaidSessions] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [expanded, setExpanded] = useState({})
  const [noteOverrides, setNoteOverrides] = useState({})
  const [editingNote, setEditingNote] = useState(null)
  const [noteDraft, setNoteDraft] = useState('')

  async function saveNote(clientName) {
    const text = noteDraft.trim()
    setNoteOverrides(prev => ({ ...prev, [clientName]: text }))
    setEditingNote(null)
    const res = await fetch('/api/client-payment-note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: clientName, note: text })
    })
    const json = await res.json()
    if (!json.success) {
      alert(json.error || 'Could not save the note.')
      setNoteOverrides(prev => { const next = { ...prev }; delete next[clientName]; return next })
    }
  }

  useEffect(() => { fetchOutstanding(true) }, [])

  async function fetchOutstanding(showLoading = false) {
    if (showLoading) setLoading(true)
    setLoadError(false)
    const json = await fetchJSON('/api/payments?action=outstanding')
    if (json.success) setUnpaidSessions(json.data)
    else setLoadError(true)
    setLoading(false)
  }

  return (
    <div>
      {loading ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#999' }}>Loading outstanding sessions...</div>
      ) : loadError ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#791F1F', background: '#FCEBEB', borderRadius: '12px' }}>
          Couldn't load outstanding balances. <button onClick={() => fetchOutstanding(true)} style={{ background: 'none', border: 'none', color: '#0f4c81', textDecoration: 'underline', cursor: 'pointer', fontSize: 'inherit' }}>Tap to retry</button>
        </div>
      ) : unpaidSessions.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#1D9E75', background: '#EAF3DE', borderRadius: '12px' }}>All caught up — no outstanding balances!</div>
      ) : (
        <>
          <div style={{ background: '#E6F1FB', border: '1px solid #B5D4F4', borderRadius: '8px', padding: '10px 14px', fontSize: '12px', color: '#0C447C', marginBottom: '16px' }}>
            ℹ️ This is a summary view only — to record a payment, go to the Schedule page or the By Day tab.
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {(() => {
              const byClient = {}
              unpaidSessions.forEach(s => {
                const key = s.client_name || 'Unknown'
                if (!byClient[key]) byClient[key] = []
                byClient[key].push(s)
              })

              return Object.entries(byClient)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([clientName, clientSessions]) => {
                  const client = clients.find(c => c.name === clientName)
                  const totalOwed = clientSessions.reduce((sum, s) => sum + Number(s.amount || 0), 0)
                  const isExpanded = expanded[clientName]
                  const note = noteOverrides[clientName] ?? client?.payment_note ?? ''
                  const sortedSessions = clientSessions.sort((a, b) => parseDate(a.date) - parseDate(b.date))

                  return (
                    <div key={clientName} style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', overflow: 'hidden' }}>
                      <div onClick={() => setExpanded(prev => ({ ...prev, [clientName]: !prev[clientName] }))}
                        style={{ padding: '6px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', background: '#f8f9fa', userSelect: 'none' }}>
                        <div style={{ minWidth: 0, flex: 1, marginRight: '12px' }}>
                          <span style={{ fontWeight: '600', color: '#0f4c81', fontSize: '12px' }}>{clientName}</span>
                          {editingNote === clientName ? (
                            <div onClick={e => e.stopPropagation()} style={{ display: 'flex', gap: '6px', marginTop: '4px', flexWrap: 'wrap' }}>
                              <input autoFocus value={noteDraft} onChange={e => setNoteDraft(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') saveNote(clientName); if (e.key === 'Escape') setEditingNote(null) }}
                                placeholder="e.g. last settled Sep 12, reminded — no reply"
                                style={{ flex: 1, minWidth: '180px', padding: '4px 8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '12px' }} />
                              <button onClick={() => saveNote(clientName)} style={{ padding: '4px 10px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', fontSize: '11px', cursor: 'pointer' }}>Save</button>
                              <button onClick={() => setEditingNote(null)} style={{ padding: '4px 10px', borderRadius: '6px', border: '1px solid #ddd', background: 'white', fontSize: '11px', cursor: 'pointer' }}>Cancel</button>
                            </div>
                          ) : (
                            <div style={{ fontSize: '11px', color: note ? '#D32F2F' : '#bbb', fontWeight: note ? '600' : '400', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{ fontStyle: note ? 'normal' : 'italic' }}>{note || 'No note'}</span>
                              <button onClick={e => { e.stopPropagation(); setEditingNote(clientName); setNoteDraft(note) }} title="Edit note"
                                style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: '12px', color: '#bbb', padding: 0 }}>✎</button>
                            </div>
                          )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                          <div style={{ fontSize: '12px', color: '#666' }}>
                            Session{clientSessions.length !== 1 ? 's' : ''}: <strong style={{ color: '#0f4c81' }}>{clientSessions.length}</strong>
                          </div>
                          <div style={{ fontSize: '12px', color: '#666' }}>
                            Outstanding: <strong style={{ color: '#791F1F' }}>₱{totalOwed.toLocaleString()}</strong>
                          </div>
                          <button onClick={async (e) => {
                            e.stopPropagation()
                            const sessionDetails = outstandingReminderLines(sortedSessions)
                            await fetch('/api/messages', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                action: 'create_draft',
                                client_name: clientName,
                                psid: client?.psid || '',
                                type: 'outstanding',
                                message: `Hi po! This is a friendly reminder that ${clientName} has an outstanding balance of *₱${totalOwed.toLocaleString()}* for the following:\n\n${sessionDetails}\n\nPlease settle at your earliest convenience. Thank you!`
                              })
                            })
                            alert('Reminder added to message drafts!')
                          }} style={{
                            padding: '5px 12px', borderRadius: '5px', border: '1px solid #EF9F27',
                            background: '#FAEEDA', color: '#633806', cursor: 'pointer', fontSize: '11px', fontWeight: '500'
                          }}>Remind</button>
                          <span style={{ color: '#999', fontSize: '12px' }}>{isExpanded ? '▼' : '▶'}</span>
                        </div>
                      </div>

                      {isExpanded && (
                        <div style={{ borderTop: '1px solid #f0f0f0' }}>
                          {sortedSessions.map((s, i) => (
                            <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 16px', borderBottom: i < sortedSessions.length - 1 ? '1px solid #f5f5f5' : 'none', fontSize: '12px' }}>
                              <div style={{ color: '#555' }}>
                                <span style={{ fontSize: '10px', padding: '1px 8px', borderRadius: '8px', background: '#E6F1FB', color: '#0C447C', fontWeight: '600', marginRight: '6px' }}>{sessionTypeLabel(s.session_type || 'Regular')}</span>
                                {s.date} · {s.time_start}–{s.time_end} · {s.therapist}
                              </div>
                              <span style={{ fontWeight: '600', color: '#791F1F' }}>₱{Number(s.amount || 0).toLocaleString()}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })
            })()}
          </div>
        </>
      )}
    </div>
  )
}

function PendingPaymentNotes({ payment, onSaved }) {
  const [editing, setEditing] = useState(false)
  const [notesForm, setNotesForm] = useState(payment.notes || '')
  const [saving, setSaving] = useState(false)

  async function saveNotes() {
    setSaving(true)
    await fetch('/api/payments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update_pending_notes', id: payment.id, notes: notesForm })
    })
    setEditing(false)
    setSaving(false)
    onSaved()
  }

  return (
    <div style={{ marginTop: 'auto', padding: '10px 16px', fontSize: '12px', color: '#666', borderTop: '1px solid #f0f0f0', background: '#fafafa' }}>
      {!editing ? (
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', flexWrap: 'wrap' }}>
          <span style={{ color: '#999', flexShrink: 0 }}>Notes:</span>
          <span style={{ flex: 1, minWidth: '80px' }}>{payment.notes || '—'}</span>
          <button onClick={() => setEditing(true)} style={{ fontSize: '10px', padding: '1px 6px', borderRadius: '4px', border: '1px solid #ddd', background: 'white', cursor: 'pointer', color: '#666', flexShrink: 0 }}>✎ Edit</button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <textarea value={notesForm} onChange={e => setNotesForm(e.target.value)}
            rows={2} style={{ fontSize: '12px', padding: '6px', borderRadius: '6px', border: '1px solid #ddd', resize: 'vertical', width: '100%', boxSizing: 'border-box' }} />
          <div style={{ display: 'flex', gap: '6px' }}>
            <button onClick={saveNotes} disabled={saving} style={{ fontSize: '11px', padding: '4px 10px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer' }}>{saving ? 'Saving...' : 'Save'}</button>
            <button onClick={() => { setEditing(false); setNotesForm(payment.notes || '') }} style={{ fontSize: '11px', padding: '4px 10px', borderRadius: '6px', border: '1px solid #ddd', background: 'white', cursor: 'pointer' }}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

function CreditHistory({ clientName }) {
  const [latest, setLatest] = useState(null)
  const [editingNotes, setEditingNotes] = useState(false)
  const [notesForm, setNotesForm] = useState('')
  const [saving, setSaving] = useState(false)

  function loadLatest() {
    fetch(`/api/payments?client=${encodeURIComponent(clientName)}&type=advance`)
      .then(r => r.json())
      .then(json => {
        if (json.success) {
          const advances = json.data
          if (advances.length > 0) {
            const l = advances[advances.length - 1]
            setLatest(l)
            setNotesForm(l.comments || '')
          }
        }
      })
  }

  useEffect(() => { loadLatest() }, [clientName])

  async function saveNotes() {
    if (!latest) return
    setSaving(true)
    await fetch('/api/payments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update_comments', id: latest.id, comments: notesForm })
    })
    setEditingNotes(false)
    loadLatest()
    setSaving(false)
  }

  return (
    <div style={{ fontSize: '12px', color: '#666', marginBottom: '10px' }}>
      {latest ? (
        <>
          <div style={{ fontSize: '12px', color: '#666', marginBottom: '4px' }}>
            <div><span style={{ color: '#999' }}>MOP:</span> {latest.mop || '—'}{latest.reference ? ` · ${latest.reference}` : ''}</div>
            {!editingNotes && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ color: '#999' }}>Notes:</span>
                <span>{latest.comments || '—'}</span>
                <button onClick={() => setEditingNotes(true)} style={{ fontSize: '10px', padding: '1px 6px', borderRadius: '4px', border: '1px solid #ddd', background: 'white', cursor: 'pointer', color: '#666' }}>✎ Edit</button>
              </div>
            )}
            {editingNotes && (
              <div style={{ marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <textarea value={notesForm} onChange={e => setNotesForm(e.target.value)}
                  rows={2} style={{ fontSize: '12px', padding: '6px', borderRadius: '6px', border: '1px solid #ddd', resize: 'vertical', width: '100%', boxSizing: 'border-box' }} />
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button onClick={saveNotes} disabled={saving} style={{ fontSize: '11px', padding: '4px 10px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer' }}>{saving ? 'Saving...' : 'Save'}</button>
                  <button onClick={() => { setEditingNotes(false); setNotesForm(latest.comments || '') }} style={{ fontSize: '11px', padding: '4px 10px', borderRadius: '6px', border: '1px solid #ddd', background: 'white', cursor: 'pointer' }}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        <div style={{ color: '#999' }}>Available credit</div>
      )}
    </div>
  )
}

const QUARTERS = {
  1: ['01', '02', '03'], 2: ['04', '05', '06'],
  3: ['07', '08', '09'], 4: ['10', '11', '12']
}
const MONTH_NAMES = { '01':'JANUARY','02':'FEBRUARY','03':'MARCH','04':'APRIL','05':'MAY','06':'JUNE','07':'JULY','08':'AUGUST','09':'SEPTEMBER','10':'OCTOBER','11':'NOVEMBER','12':'DECEMBER' }

function getDayPeriod(dateStr) {
  if (!dateStr) return 1
  const day = parseInt(dateStr.split(' ')[1] || dateStr.split('/')[1] || '1')
  return day <= 15 ? 1 : 2
}

function getBucket(name, specialtyMap) {
  if (name === 'OT INTERNS' || name === 'ST INTERNS') return 'other'
  const specialty = specialtyMap[name]
  if (specialty === 'OT') return 'OT'
  if (specialty === 'ST') return 'ST'
  return 'other' // PT, SPED, or unknown specialty
}

function computePeriods(ledger, therapistName, monthKey) {
  const monthData = ledger[therapistName]?.[monthKey]
  const empty = { p1: { total: 0, cut: 0, center: 0 }, p2: { total: 0, cut: 0, center: 0 } }
  if (!monthData) return empty
  const result = { p1: { total: 0, cut: 0, center: 0 }, p2: { total: 0, cut: 0, center: 0 } }
  Object.values(monthData.dates).flat().forEach(s => {
    const p = getDayPeriod(s.date) === 1 ? 'p1' : 'p2'
    result[p].total += s.total || 0
    result[p].cut += s.therapist_cut || 0
    result[p].center += s.center || 0
  })
  return result
}

function SummaryColumn({ title, therapistNames, ledger, monthKey, bg, headerBg }) {
  let colTotal = 0, colCut = 0, colCenter = 0
  return (
    <div style={{ background: bg, borderRadius: '8px', overflow: 'hidden', border: '1px solid #ddd' }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 1fr 1fr', background: headerBg, fontWeight: '600', fontSize: '11px' }}>
        {[title, 'Total', 'Cut', 'Center'].map(h => <div key={h} style={{ padding: '5px 8px' }}>{h}</div>)}
      </div>
      {therapistNames.length === 0 ? (
        <div style={{ padding: '10px 8px', fontSize: '11px', color: '#888' }}>None</div>
      ) : therapistNames.map(name => {
        const { p1, p2 } = computePeriods(ledger, name, monthKey)
        colTotal += p1.total + p2.total
        colCut += p1.cut + p2.cut
        colCenter += p1.center + p2.center
        return (
          <div key={name}>
            <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 1fr 1fr', fontSize: '12px', borderTop: '1px solid rgba(0,0,0,0.08)' }}>
              <div style={{ padding: '5px 8px', fontWeight: '500' }}>{name}</div>
              <div style={{ padding: '5px 8px' }}>{p1.total || ''}</div>
              <div style={{ padding: '5px 8px' }}>{p1.cut || ''}</div>
              <div style={{ padding: '5px 8px' }}>{p1.center || ''}</div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 1fr 1fr', fontSize: '12px', background: 'rgba(0,0,0,0.06)' }}>
              <div style={{ padding: '5px 8px' }}></div>
              <div style={{ padding: '5px 8px' }}>{p2.total || ''}</div>
              <div style={{ padding: '5px 8px' }}>{p2.cut || ''}</div>
              <div style={{ padding: '5px 8px' }}>{p2.center || ''}</div>
            </div>
          </div>
        )
      })}
      <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 1fr 1fr', fontSize: '12px', fontWeight: '700', background: '#fcc200', borderTop: '2px solid #333' }}>
        <div style={{ padding: '6px 8px' }}>TOTAL</div>
        <div style={{ padding: '6px 8px' }}>{colTotal.toLocaleString()}</div>
        <div style={{ padding: '6px 8px' }}>{colCut.toLocaleString()}</div>
        <div style={{ padding: '6px 8px' }}>{colCenter.toLocaleString()}</div>
      </div>
    </div>
  )
}

function MonthlySummaryTab({ ledger, ledgerTherapists, therapistSpecialtyMap, summaryYear, setSummaryYear, summaryQuarter, setSummaryQuarter, loadedMonths, loadingMonths, onLoadMonth }) {
  const otNames = ledgerTherapists.filter(n => getBucket(n, therapistSpecialtyMap) === 'OT')
  const stNames = ledgerTherapists.filter(n => getBucket(n, therapistSpecialtyMap) === 'ST')
  const otherNames = ledgerTherapists.filter(n => getBucket(n, therapistSpecialtyMap) === 'other')

  const months = QUARTERS[summaryQuarter]
  const monthKeysNeeded = months.map(m => `${summaryYear}-${m}`)

  useEffect(() => {
    monthKeysNeeded.forEach(mk => {
      if (!loadedMonths.has(mk) && onLoadMonth) onLoadMonth(mk)
    })
  }, [summaryYear, summaryQuarter])

  const anyLoading = monthKeysNeeded.some(mk => loadingMonths.has(mk))
  const allLoaded = monthKeysNeeded.every(mk => loadedMonths.has(mk))

  return (
    <div>
      <div style={{ display: 'flex', gap: '10px', marginBottom: '1.5rem', alignItems: 'center' }}>
        <select value={summaryYear} onChange={e => setSummaryYear(Number(e.target.value))}
          style={{ padding: '7px 12px', borderRadius: '8px', border: '1px solid #ddd', fontSize: '13px' }}>
          {[summaryYear - 1, summaryYear, summaryYear + 1].map(y => <option key={y} value={y}>{y}</option>)}
        </select>
        <select value={summaryQuarter} onChange={e => setSummaryQuarter(Number(e.target.value))}
          style={{ padding: '7px 12px', borderRadius: '8px', border: '1px solid #ddd', fontSize: '13px' }}>
          {[1, 2, 3, 4].map(q => <option key={q} value={q}>Quarter {q}</option>)}
        </select>
      </div>

      {anyLoading && (
        <div style={{ textAlign: 'center', padding: '1rem', color: '#999', fontSize: '13px' }}>Loading month data…</div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '28px', opacity: allLoaded ? 1 : 0.5 }}>
        {months.map(m => {
          const monthKey = `${summaryYear}-${m}`
          return (
            <div key={monthKey}>
              <h3 style={{ color: '#0f4c81', marginBottom: '10px', fontSize: '15px' }}>{MONTH_NAMES[m]}</h3>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px', alignItems: 'start' }}>
                <SummaryColumn title="OT" therapistNames={otNames} ledger={ledger} monthKey={monthKey} bg="#E6F1FB" headerBg="#B5D4F4" />
                <SummaryColumn title="ST" therapistNames={stNames} ledger={ledger} monthKey={monthKey} bg="#FFF8E1" headerBg="#FCE9A8" />
                <SummaryColumn title="SPED/PT/Interns" therapistNames={otherNames} ledger={ledger} monthKey={monthKey} bg="#E0EEEA" headerBg="#A9CFC4" />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function PaymentsPage() {
  const [ledger, setLedger] = useState({})
  const [ledgerTherapists, setLedgerTherapists] = useState([])
  const [activeTherapist, setActiveTherapist] = useState(null)
  const [ledgerLoading, setLedgerLoading] = useState(true)
  const [allMonths, setAllMonths] = useState([]) // every month key that has data, from action=months
  const [loadedMonths, setLoadedMonths] = useState(new Set())
  const [loadingMonths, setLoadingMonths] = useState(new Set()) // months currently being fetched
  const [clients, setClients] = useState([])
  const [weeks, setWeeks] = useState([])
  const [selectedWeek, setSelectedWeek] = useState(null)
  const [weekSessions, setWeekSessions] = useState([])
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState('ledger')
  const [advanceModal, setAdvanceModal] = useState(false)
  const [advanceForm, setAdvanceForm] = useState({ client_name: '', amount: '', mop: 'Cash', reference: '', notes: '' })
  const [ieReportModal, setIeReportModal] = useState(false)
  const [ieReportForm, setIeReportForm] = useState({ client_name: '', therapist: '' })
  const [supervisorModal, setSupervisorModal] = useState(false)
  const [supervisorForm, setSupervisorForm] = useState({ therapist: '', amount: '', date: '' })
  const [refundModal, setRefundModal] = useState(null)
  const [refundAmount, setRefundAmount] = useState('')
  const [forfeitModal, setForfeitModal] = useState(null)
  const [forfeitAmount, setForfeitAmount] = useState('')
  const [forfeitNote, setForfeitNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [pendingPayments, setPendingPayments] = useState([])
  const [processModal, setProcessModal] = useState(null)
  const [processForm, setProcessForm] = useState({ client_name: '', mop: 'BDO', amount: '', reference: '', notes: '' })
  const [processSaving, setProcessSaving] = useState(false)
  const [ocrLoading, setOcrLoading] = useState(false)
  const [zoomedImage, setZoomedImage] = useState(null)
  const [pfReleases, setPfReleases] = useState([])
  const [exportMonth, setExportMonth] = useState(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  })
  const [therapistSpecialtyMap, setTherapistSpecialtyMap] = useState({})
  const [summaryYear, setSummaryYear] = useState(new Date().getFullYear())
  const [summaryQuarter, setSummaryQuarter] = useState(Math.floor(new Date().getMonth() / 3) + 1)
  const [summaryPasswordModal, setSummaryPasswordModal] = useState(false)
  const [summaryPasswordInput, setSummaryPasswordInput] = useState('')
  const [summaryPasswordError, setSummaryPasswordError] = useState(false)
  const [summaryChecking, setSummaryChecking] = useState(false)
  const [ledgerError, setLedgerError] = useState(false)
  const [outstandingError, setOutstandingError] = useState(false)

  useEffect(() => { fetchAll() }, [])

  async function fetchAll() {
    setLoading(true)
    const [cJson, wJson, tJson] = await Promise.all([fetchJSON('/api/clients'), fetchJSON('/api/weeks'), fetchJSON('/api/therapists')])
    if (cJson.success) setClients(cJson.data)
    if (tJson.success) {
      const map = {}
      tJson.data.forEach(t => { if (!map[t.name]) map[t.name] = t.specialty })
      setTherapistSpecialtyMap(map)
    }
    if (wJson.success && wJson.data.length > 0) {
      setWeeks(wJson.data)
      const today = new Date()
      const monday = getMondayOf(today)
      const currentKey = getWeekKey(monday)
      const current = wJson.data.find(w => w.key === currentKey) || wJson.data[wJson.data.length - 1]
      setSelectedWeek(current)
      await fetchWeekSessions(current.key)
    }
    await fetchPendingPayments()
    const pfRes = await fetch('/api/pf-releases')
    const pfJson = await pfRes.json()
    if (pfJson.success) setPfReleases(pfJson.data)
    setLoading(false)
    fetchLedger()
  }

  function currentMonthKey() {
    const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }))
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  }

  async function fetchLedger() {
    setLedgerLoading(true)
    setLedgerError(false)
    const monthsJson = await fetchJSON('/api/ledger?action=months')
    if (!monthsJson.success) { setLedgerError(true); setLedgerLoading(false); return }

    setAllMonths(monthsJson.months)
    setLedgerTherapists(monthsJson.therapists)
    if (!activeTherapist && monthsJson.therapists.length > 0) setActiveTherapist(monthsJson.therapists[0])

    const thisMonth = currentMonthKey()
    await loadMonth(thisMonth)
    setLedgerLoading(false)
  }

  async function loadMonth(monthKey, force = false) {
    if (!force && (loadedMonths.has(monthKey) || loadingMonths.has(monthKey))) return
    setLoadingMonths(prev => new Set(prev).add(monthKey))
    const json = await fetchJSON(`/api/ledger?month=${monthKey}`)
    if (json.success) {
      setLedger(prev => {
        const next = { ...prev }
        Object.entries(json.data).forEach(([therapist, months]) => {
          next[therapist] = { ...(next[therapist] || {}), ...months }
        })
        return next
      })
      setLoadedMonths(prev => new Set(prev).add(monthKey))
    }
    setLoadingMonths(prev => { const next = new Set(prev); next.delete(monthKey); return next })
  }

  function getMondayOf(date) {
    const d = new Date(date)
    const day = d.getDay()
    if (day === 0) d.setDate(d.getDate() + 1)
    else d.setDate(d.getDate() - (day - 1))
    return d
  }

  function getWeekKey(monday) {
    const y = monday.getFullYear()
    const m = String(monday.getMonth() + 1).padStart(2, '0')
    const d = String(monday.getDate()).padStart(2, '0')
    return `week_${y}_${m}_${d}`
  }

  async function fetchWeekSessions(weekKey) {
    const json = await fetchJSON(`/api/sessions?week=${weekKey}`)
    if (json.success) setWeekSessions(json.data)
  }

  async function checkSummaryPassword() {
    if (!summaryPasswordInput) return
    setSummaryChecking(true)
    const res = await fetch('/api/verify-summary-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: summaryPasswordInput })
    })
    const json = await res.json()
    setSummaryChecking(false)
    if (json.success) {
      setSummaryPasswordModal(false)
      setActiveTab('summary')
    } else {
      setSummaryPasswordError(true)
    }
  }

  async function toggleConfirmation(therapist, monthKey, period, currentlyConfirmed) {
    await fetch('/api/pf-releases', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'confirm', therapist, month_key: monthKey, period, confirmed: !currentlyConfirmed })
    })
    const pfRes = await fetch('/api/pf-releases')
    const pfJson = await pfRes.json()
    if (pfJson.success) setPfReleases(pfJson.data)
  }

  async function fetchPendingPayments() {
    const json = await fetchJSON('/api/payments?action=pending')
    if (json.success) setPendingPayments(json.data)
  }

  async function openProcessModal(payment) {
    setProcessModal(payment)
    setProcessForm({ client_name: payment.client_name || '', mop: 'BDO', amount: '', reference: '' })
    if (payment.image_url) {
      setOcrLoading(true)
      try {
        const Tesseract = (await import('tesseract.js')).default
        const { data: { text } } = await Tesseract.recognize(payment.image_url, 'eng', { logger: () => {} })
        const amountMatch = text.match(/Transfer\s*[Aa]mount[\s\S]{0,20}?PHP\s*([\d,]+\.?\d*)/i) || text.match(/Amount[\s\n\r]+PHP\s*([\d,]+\.?\d*)/i) || text.match(/[-−]\s*[$₱£P]\s*([\d,]+\.?\d*)/) || text.match(/[$₱£P]\s*([\d,]+\.?\d*)/) || text.match(/PHP\s*([\d,]+\.?\d*)/i)
        const amount = amountMatch ? parseFloat(amountMatch[1].replace(/,/g, '')) : null
        const refPatterns = [/Reference\s*ID\s+([A-Z0-9]+(?:\s+[A-Z0-9]+)*)/i, /Reference\s*No\.?\s+([A-Z0-9\-]+)/i, /Ref:\s*([A-Z0-9\-]+)/i, /Reference\s*[Nn]umber\s*[\n\r]+\s*([A-Z0-9\-]+)/i, /Ref\s*No\.?\s+([0-9]{10,})/i, /InstaPay\s*Ref\.?\s*[Nn]o\.?\s+([0-9]+)/i, /Confirmation\s*[Nn]o\.?\s+([0-9]+)/i, /(IPX-[A-Z0-9\-]+)/i, /(ENT[0-9]+)/i, /(PC-[A-Z0-9\-]+)/i, /(UB[0-9]{4,})/i]
        let reference = null
        for (const p of refPatterns) { const m = text.match(p); if (m) { reference = m[1].trim().replace(/\s+/g, ' '); break } }
        let mop = 'BDO'
        if (text.match(/BDO\s*Unibank|012220028786/i)) mop = 'BDO'
        else if (text.match(/UnionBank|Union Bank/i)) mop = 'Union Bank'
        setProcessForm(prev => ({ ...prev, amount: amount || '', reference: reference || '', mop }))
      } catch (err) { console.error('OCR error:', err) }
      setOcrLoading(false)
    }
  }

  async function confirmProcess() {
    if (!processForm.client_name) return alert('Please select a client')
    if (!processForm.amount) return alert('Please enter an amount')
    setProcessSaving(true)
    const today = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric' })
    await fetch('/api/credits', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add_credit', client_name: processForm.client_name, amount: Number(processForm.amount), mop: processForm.mop, date: today, reference: processForm.reference || '', note: processForm.notes || '' }) })
    await fetch('/api/payments', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'process_pending', id: processModal.id }) })
    setProcessModal(null)
    fetchAll()
    setProcessSaving(false)
  }

  async function recordAdvance() {
    if (!advanceForm.client_name) return alert('Please select a client')
    if (!advanceForm.amount || Number(advanceForm.amount) <= 0) return alert('Please enter an amount')
    setSaving(true)
    const today = new Date().toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric' })
    await fetch('/api/credits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'add_credit',
        client_name: advanceForm.client_name,
        amount: Number(advanceForm.amount),
        mop: advanceForm.mop,
        date: today,
        reference: advanceForm.reference || '',
        note: advanceForm.notes || ''
      })
    })
    setAdvanceModal(false)
    setAdvanceForm({ client_name: '', amount: '', mop: 'Cash', reference: '', notes: '' })
    fetchAll()
    setSaving(false)
  }

  async function processRefund() {
    if (!refundAmount || Number(refundAmount) <= 0) return alert('Please enter a refund amount')
    const client = clients.find(c => c.name === refundModal.name)
    if (Number(refundAmount) > (client?.credit_balance || 0)) return alert('Refund amount exceeds credit balance')
    setSaving(true)
    await fetch('/api/credits', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'refund', client_name: refundModal.name, amount: Number(refundAmount) }) })
    setRefundModal(null)
    setRefundAmount('')
    fetchAll()
    setSaving(false)
  }

  async function processForfeit() {
    if (!forfeitAmount || Number(forfeitAmount) <= 0) return alert('Please enter an amount')
    const client = clients.find(c => c.name === forfeitModal.name)
    if (Number(forfeitAmount) > (client?.credit_balance || 0)) return alert('Amount exceeds credit balance')
    setSaving(true)
    await fetch('/api/credits', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'forfeit', client_name: forfeitModal.name, amount: Number(forfeitAmount), note: forfeitNote }) })
    setForfeitModal(null)
    setForfeitAmount('')
    setForfeitNote('')
    fetchAll()
    fetchLedger()
    setSaving(false)
  }

  const creditClients = clients.filter(c => c.credit_balance > 0)
  const totalCredits = creditClients.reduce((sum, c) => sum + Number(c.credit_balance || 0), 0)
  const unpaidSessions = weekSessions.filter(s => s.payment === 'Unpaid' && s.status !== 'Cancelled' && s.status !== 'Pencil')
  const outstandingClients = clients.filter(c => Number(c.outstanding_balance) >= 1)

  const tabs = [
    { key: 'ledger', label: 'By Therapist' },
    { key: 'outstanding', label: `By Client (${outstandingClients.length})` },
    { key: 'by-day', label: `By Day (${outstandingClients.length})` },
    { key: 'credits', label: 'Advance / Credits (Cash)' },
    { key: 'pending', label: `Advance (Bank) / Pending Payments${pendingPayments.filter(p => p.status === 'pending').length > 0 ? ` (${pendingPayments.filter(p => p.status === 'pending').length})` : ''}` },
    { key: 'summary', label: 'Monthly Summary' },
  ]

  return (
    <div style={{ padding: '2rem', fontFamily: 'sans-serif', maxWidth: activeTab === 'ledger' ? 'min(1900px, 96vw)' : '1400px', margin: '0 auto' }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ color: '#0f4c81', margin: '0 0 4px' }}>Payments</h1>
          <p style={{ margin: 0, fontSize: '13px', color: '#999' }}>Session ledger by therapist</p>
        </div>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button onClick={() => setAdvanceModal(true)} style={{ padding: '9px 16px', borderRadius: '8px', border: '1px solid #1D9E75', cursor: 'pointer', fontSize: '13px', background: '#EAF3DE', color: '#27500A', fontWeight: '500' }}>+ Advance / Partial Payment</button>
          <button onClick={() => setIeReportModal(true)} style={{ background: 'white', border: '1px solid #0f4c81', color: '#0f4c81', padding: '8px 16px', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '500' }}>+ IE Report by Therapist</button>
          <button onClick={() => setSupervisorModal(true)} style={{ background: 'white', border: '1px solid #1D9E75', color: '#1D9E75', padding: '8px 16px', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '500' }}>+ Supervisor Fee</button>
        </div>
      </div>

      {/* Export */}
      <div style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', padding: '1rem 1.25rem', marginBottom: '1.5rem', display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '13px', color: '#666', fontWeight: '500' }}>Export payments:</span>
        <input type="month" value={exportMonth} onChange={e => setExportMonth(e.target.value)} style={{ padding: '7px 12px', borderRadius: '8px', border: '1px solid #ddd', fontSize: '13px' }} />
        <button onClick={async () => {
          const res = await fetch(`/api/export?month=${exportMonth}`)
          if (!res.ok) { alert('Export failed'); return }
          const blob = await res.blob()
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          const [year, month] = exportMonth.split('-')
          const monthName = new Date(Number(year), Number(month) - 1).toLocaleString('en-PH', { month: 'long' })
          a.href = url; a.download = `PTC_Payments_${monthName}_${year}.xlsx`; a.click()
          URL.revokeObjectURL(url)
        }} style={{ padding: '8px 16px', borderRadius: '8px', border: '1px solid #0f4c81', cursor: 'pointer', fontSize: '13px', background: '#E6F1FB', color: '#0f4c81', fontWeight: '500' }}>⬇ Export Excel</button>
      </div>

      {/* Summary cards */}
      {!loading && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px', marginBottom: '1.5rem' }}>
          {[
            { label: 'Credits held', value: `₱${totalCredits.toLocaleString()}`, sub: `${creditClients.length} clients`, color: '#0f4c81' },
            { label: 'Unpaid this week', value: unpaidSessions.length, sub: 'sessions', color: '#E24B4A' },
            { label: 'Outstanding', value: outstandingClients.length, sub: 'clients with balance', color: '#EF9F27' },
            { label: 'Pending screenshots', value: pendingPayments.filter(p => p.status === 'pending').length, sub: 'to process', color: '#633806' },
          ].map((card, i) => (
            <div key={i} style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', padding: '1.25rem', borderTop: `4px solid ${card.color}` }}>
              <div style={{ fontSize: '12px', color: '#999', marginBottom: '6px' }}>{card.label}</div>
              <div style={{ fontSize: '24px', fontWeight: '700', color: '#0f4c81' }}>{card.value}</div>
              <div style={{ fontSize: '11px', color: '#aaa', marginTop: '4px' }}>{card.sub}</div>
            </div>
          ))}
        </div>
      )}

      {/* Main tabs */}
      <div style={{ display: 'flex', gap: '8px', marginBottom: '1rem', padding: '4px', background: '#f0f0f0', borderRadius: '10px', width: 'fit-content' }}>
        {tabs.map(tab => (
          <button key={tab.key} onClick={() => {
            if (tab.key === 'summary') {
              setSummaryPasswordInput('')
              setSummaryPasswordError(false)
              setSummaryPasswordModal(true)
            } else {
              setActiveTab(tab.key)
            }
          }} style={{
            padding: '8px 16px', borderRadius: '8px', border: 'none', cursor: 'pointer',
            fontSize: '13px', fontWeight: '500', transition: 'all 0.15s',
            background: activeTab === tab.key ? 'white' : 'transparent',
            color: activeTab === tab.key ? '#0f4c81' : '#666',
            boxShadow: activeTab === tab.key ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
          }}>{tab.label}</button>
        ))}
      </div>

      {/* Advance modal */}
      {advanceModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '400px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>Record advance / partial payment</h3>
            <p style={{ margin: '0 0 1.25rem', fontSize: '13px', color: '#999' }}>Stored as credit — not tied to a specific session.</p>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Client</label>
              <select value={advanceForm.client_name} onChange={e => setAdvanceForm({ ...advanceForm, client_name: e.target.value })} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px' }}>
                <option value="">Select client...</option>
                {clients.filter(c => c.status !== 'inactive').sort((a, b) => a.name.localeCompare(b.name)).map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
              </select>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Amount (₱)</label>
              <input type="number" value={advanceForm.amount} onChange={e => setAdvanceForm({ ...advanceForm, amount: e.target.value })} style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '16px', fontWeight: '500', boxSizing: 'border-box' }} />
            </div>
            <div style={{ marginBottom: '1.5rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '6px' }}>Mode of payment</label>
              <div style={{ display: 'flex', gap: '8px' }}>
                {MOP_OPTIONS.map(mop => <button key={mop} onClick={() => setAdvanceForm({ ...advanceForm, mop })} style={{ padding: '7px 16px', borderRadius: '20px', cursor: 'pointer', fontSize: '13px', border: advanceForm.mop === mop ? '2px solid #0f4c81' : '1px solid #ddd', background: advanceForm.mop === mop ? '#E6F1FB' : 'white', color: advanceForm.mop === mop ? '#0f4c81' : '#666', fontWeight: advanceForm.mop === mop ? '500' : '400' }}>{mop}</button>)}
              </div>
              {(advanceForm.mop === 'BDO' || advanceForm.mop === 'Union Bank') && (
                <div style={{ marginTop: '8px' }}>
                  <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Reference number <span style={{ color: '#E24B4A' }}>*</span></label>
                  <input value={advanceForm.reference || ''} onChange={e => setAdvanceForm({ ...advanceForm, reference: e.target.value })} style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: !advanceForm.reference ? '2px solid #EF9F27' : '1px solid #97C459', fontSize: '14px', boxSizing: 'border-box' }} />
                </div>
              )}
            </div>
            <div style={{ marginBottom: '1rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Notes</label>
              <input value={advanceForm.notes || ''} onChange={e => setAdvanceForm({ ...advanceForm, notes: e.target.value })} placeholder="e.g., for May sessions, advance for xx but was absent..." style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
            </div>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setAdvanceModal(false); setAdvanceForm({ client_name: '', amount: '', mop: 'Cash', reference: '' }) }} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={recordAdvance} disabled={saving || !advanceForm.amount || ((advanceForm.mop === 'BDO' || advanceForm.mop === 'Union Bank') && !advanceForm.reference)} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#1D9E75', color: 'white', cursor: 'pointer', fontWeight: '500', opacity: (saving || !advanceForm.amount || ((advanceForm.mop === 'BDO' || advanceForm.mop === 'Union Bank') && !advanceForm.reference)) ? 0.5 : 1 }}>
                {saving ? 'Saving...' : `Record ₱${Number(advanceForm.amount || 0).toLocaleString()}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* IE Report modal */}
      {ieReportModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '400px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 1rem', color: '#0f4c81' }}>Record IE Report</h3>
            <p style={{ fontSize: '13px', color: '#666', marginBottom: '1rem' }}>Records therapist's IE report submission. No payment from parent — therapist receives remaining IE fee.</p>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Client</label>
              <input value={ieReportForm.client_name} onChange={e => setIeReportForm({ ...ieReportForm, client_name: e.target.value })} list="ie-client-list" placeholder="Type or select client..." style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
              <datalist id="ie-client-list">{clients.map(c => <option key={c.id} value={c.name} />)}</datalist>
            </div>
            <div style={{ marginBottom: '1.5rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Therapist</label>
              <input value={ieReportForm.therapist} onChange={e => setIeReportForm({ ...ieReportForm, therapist: e.target.value })} list="ie-therapist-list" placeholder="Type or select therapist..." style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
              <datalist id="ie-therapist-list">{[...new Set(clients.flatMap(c => (c.schedule || '').split(';').map(s => s.split('|')[0]).filter(Boolean)))].sort().map(t => <option key={t} value={t} />)}</datalist>
            </div>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setIeReportModal(false); setIeReportForm({ client_name: '', therapist: '' }) }} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={async () => {
                if (!ieReportForm.client_name || !ieReportForm.therapist) return alert('Please fill in all fields')
                const today = new Date().toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric' })
                await fetch('/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'log', client_name: ieReportForm.client_name, therapist: ieReportForm.therapist, session_id: `IE-REPORT-${Date.now()}`, amount: 0, mop: 'N/A', session_type: 'IE REPORT', date: today, payment_type: 'ie_report', reference: '' }) })
                setIeReportModal(false); setIeReportForm({ client_name: '', therapist: '' }); fetchAll()
              }} disabled={!ieReportForm.client_name || !ieReportForm.therapist} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer', fontWeight: '500' }}>Record IE Report</button>
            </div>
          </div>
        </div>
      )}

      {/* Supervisor modal */}
      {supervisorModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '400px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 1rem', color: '#0f4c81' }}>Record Supervisor Fee</h3>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Therapist</label>
              <input value={supervisorForm.therapist} onChange={e => setSupervisorForm({ ...supervisorForm, therapist: e.target.value })}
                list="sup-therapist-list" placeholder="Type or select therapist..."
                style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
                <datalist id="sup-therapist-list">{Object.keys(therapistSpecialtyMap).sort().map(t => <option key={t} value={t} />)}</datalist>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Amount (₱)</label>
              <input type="number" value={supervisorForm.amount} onChange={e => setSupervisorForm({ ...supervisorForm, amount: e.target.value })}
                placeholder="Enter amount"
                style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '16px', fontWeight: '500', boxSizing: 'border-box' }} />
            </div>
            <div style={{ marginBottom: '1.5rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Effective payment date</label>
              <input type="date" value={supervisorForm.date} onChange={e => setSupervisorForm({ ...supervisorForm, date: e.target.value })}
                style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
            </div>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setSupervisorModal(false); setSupervisorForm({ therapist: '', amount: '', date: '' }) }}
                style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={async () => {
                if (!supervisorForm.therapist || !supervisorForm.amount) return alert('Please fill in all fields')
                const today = new Date().toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric' })
                const effectiveDate = supervisorForm.date
                  ? new Date(supervisorForm.date + 'T00:00:00').toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric' })
                  : today
                await fetch('/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
                  action: 'log',
                  client_name: '-',
                  therapist: supervisorForm.therapist,
                  session_id: `SUPERVISOR-${Date.now()}`,
                  amount: 0,
                  mop: 'N/A',
                  session_type: 'SUPERVISOR FEE',
                  date: effectiveDate,
                  payment_type: 'supervisor_fee',
                  reference: '',
                  custom_cut: Number(supervisorForm.amount),
                  custom_center: null,
                  custom_notes: ''
                })})
                setSupervisorModal(false)
                setSupervisorForm({ therapist: '', amount: '', date: '' })
                fetchAll()
              }} disabled={!supervisorForm.therapist || !supervisorForm.amount}
                style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#1D9E75', color: 'white', cursor: 'pointer', fontWeight: '500', opacity: !supervisorForm.therapist || !supervisorForm.amount ? 0.5 : 1 }}>
                Record ₱{Number(supervisorForm.amount || 0).toLocaleString()}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Refund modal */}
      {refundModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '380px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>Process refund</h3>
            <p style={{ margin: '0 0 0.5rem', fontSize: '14px', color: '#333' }}>{refundModal.name}</p>
            <p style={{ margin: '0 0 0.75rem', fontSize: '13px', color: '#999' }}>Available credit: ₱{Number(refundModal.credit_balance || 0).toLocaleString()}</p>
            <div style={{ marginBottom: '1rem', padding: '10px 12px', background: '#FAEEDA', border: '1px solid #EF9F27', borderRadius: '8px', fontSize: '12px', color: '#633806' }}>
              ⚠️ This should only be used to refund <strong>advance/credit payments</strong> not tied to a specific session. If a client paid for a session and wants an immediate refund, use the <strong>✕ button on the Schedule page</strong> to reverse and delete the session instead.
            </div>
            <div style={{ marginBottom: '1.5rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Refund amount (₱)</label>
              <input type="number" value={refundAmount} onChange={e => setRefundAmount(e.target.value)} style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '16px', fontWeight: '500', boxSizing: 'border-box' }} />
            </div>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setRefundModal(null); setRefundAmount('') }} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={processRefund} disabled={saving} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#E24B4A', color: 'white', cursor: 'pointer', fontWeight: '500' }}>
                {saving ? 'Processing...' : `Refund ₱${Number(refundAmount || 0).toLocaleString()}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Forfeit reservation fee modal */}
      {forfeitModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '380px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>Forfeit reservation fee</h3>
            <p style={{ margin: '0 0 0.5rem', fontSize: '14px', color: '#333' }}>{forfeitModal.name}</p>
            <p style={{ margin: '0 0 0.75rem', fontSize: '13px', color: '#999' }}>Available credit: ₱{Number(forfeitModal.credit_balance || 0).toLocaleString()}</p>
            <div style={{ marginBottom: '1rem', padding: '10px 12px', background: '#FAEEDA', border: '1px solid #EF9F27', borderRadius: '8px', fontSize: '12px', color: '#633806' }}>
              ⚠️ This amount will <strong>not</strong> be refunded to the client. It will be recorded as clinic income under the <strong>FORFEITED FEES</strong> tab in the ledger, with no therapist cut.
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Amount to forfeit (₱)</label>
              <input type="number" value={forfeitAmount} onChange={e => setForfeitAmount(e.target.value)} style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '16px', fontWeight: '500', boxSizing: 'border-box' }} />
            </div>
            <div style={{ marginBottom: '1.5rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Note (optional)</label>
              <input value={forfeitNote} onChange={e => setForfeitNote(e.target.value)} placeholder="e.g. Did not show up for IE" style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
            </div>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setForfeitModal(null); setForfeitAmount(''); setForfeitNote('') }} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={processForfeit} disabled={saving} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#633806', color: 'white', cursor: 'pointer', fontWeight: '500' }}>
                {saving ? 'Processing...' : `Forfeit ₱${Number(forfeitAmount || 0).toLocaleString()}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Process screenshot modal */}
      {processModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '560px', maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 1rem', color: '#0f4c81' }}>Process payment screenshot</h3>
            {processModal.image_url && <div style={{ marginBottom: '1rem' }}><img src={processModal.image_url} alt="Payment screenshot" style={{ width: '100%', maxHeight: '300px', objectFit: 'contain', borderRadius: '8px', border: '1px solid #e0e0e0' }} /></div>}
            {ocrLoading && <div style={{ marginBottom: '1rem', padding: '10px 14px', background: '#E6F1FB', borderRadius: '8px', fontSize: '13px', color: '#0C447C' }}>⏳ Reading payment details from screenshot...</div>}
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Client</label>
              <select value={processForm.client_name} onChange={e => setProcessForm({ ...processForm, client_name: e.target.value })} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px' }}>
                <option value="">Select client...</option>
                {clients.sort((a, b) => a.name.localeCompare(b.name)).map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
              </select>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Amount (₱)</label>
              <input type="number" value={processForm.amount} onChange={e => setProcessForm({ ...processForm, amount: e.target.value })} style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '16px', fontWeight: '500', boxSizing: 'border-box' }} />
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '6px' }}>Mode of payment</label>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {MOP_OPTIONS.map(mop => <button key={mop} onClick={() => setProcessForm({ ...processForm, mop })} style={{ padding: '7px 16px', borderRadius: '20px', cursor: 'pointer', fontSize: '13px', border: processForm.mop === mop ? '2px solid #0f4c81' : '1px solid #ddd', background: processForm.mop === mop ? '#E6F1FB' : 'white', color: processForm.mop === mop ? '#0f4c81' : '#666', fontWeight: processForm.mop === mop ? '500' : '400' }}>{mop}</button>)}
              </div>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Reference number</label>
              <input value={processForm.reference} onChange={e => setProcessForm({ ...processForm, reference: e.target.value })} style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
            </div>
            <div style={{ marginBottom: '1.5rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Notes</label>
              <input value={processForm.notes || ''} onChange={e => setProcessForm({ ...processForm, notes: e.target.value })} placeholder="e.g., for May sessions, advance for xx..." style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
            </div>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => setProcessModal(null)} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={confirmProcess} disabled={processSaving || !processForm.client_name || !processForm.amount} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#1D9E75', color: 'white', cursor: 'pointer', fontWeight: '500', opacity: processSaving || !processForm.client_name || !processForm.amount ? 0.5 : 1 }}>
                {processSaving ? 'Processing...' : `Record ₱${Number(processForm.amount || 0).toLocaleString()} as credit`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Monthly Summary password gate */}
      {summaryPasswordModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 150, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '340px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>🔒 Monthly Summary</h3>
            <p style={{ margin: '0 0 1.25rem', fontSize: '13px', color: '#999' }}>Enter the password to view this section.</p>
            <input
              type="password"
              value={summaryPasswordInput}
              onChange={e => { setSummaryPasswordInput(e.target.value); setSummaryPasswordError(false) }}
              onKeyDown={async e => { if (e.key === 'Enter') await checkSummaryPassword() }}
              autoFocus
              placeholder="Password"
              style={{ width: '100%', padding: '9px 12px', borderRadius: '6px', border: summaryPasswordError ? '2px solid #E24B4A' : '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box', marginBottom: '6px' }}
            />
            {summaryPasswordError && <p style={{ margin: '0 0 12px', fontSize: '12px', color: '#E24B4A' }}>Incorrect password.</p>}
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '1rem' }}>
              <button onClick={() => setSummaryPasswordModal(false)} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={checkSummaryPassword} disabled={summaryChecking || !summaryPasswordInput} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer', fontWeight: '500', opacity: (summaryChecking || !summaryPasswordInput) ? 0.6 : 1 }}>
                {summaryChecking ? 'Checking...' : 'Unlock'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Zoomed image */}
      {zoomedImage && (
        <div onClick={() => setZoomedImage(null)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}>
          <img src={zoomedImage} alt="Payment screenshot" style={{ maxWidth: '90vw', maxHeight: '90vh', objectFit: 'contain', borderRadius: '8px' }} />
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#999' }}>Loading...</div>
      ) : (
        <>
          {/* Ledger/By Therapist tab */}
          {activeTab === 'ledger' && (
            <div>
              {ledgerError ? (
                <div style={{ textAlign: 'center', padding: '3rem', color: '#791F1F', background: '#FCEBEB', borderRadius: '12px' }}>
                  Couldn't load the ledger. <button onClick={fetchLedger} style={{ background: 'none', border: 'none', color: '#0f4c81', textDecoration: 'underline', cursor: 'pointer', fontSize: 'inherit' }}>Tap to retry</button>
                </div>
              ) : (
              <>

              {/* Therapist tabs */}
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '1.25rem' }}>
                {ledgerTherapists.map(t => (
                  <button key={t} onClick={() => setActiveTherapist(t)} style={{
                    padding: '7px 14px', borderRadius: '20px', border: 'none', cursor: 'pointer', fontSize: '12px', fontWeight: '500',
                    background: activeTherapist === t ? '#0f4c81' : '#f0f0f0',
                    color: activeTherapist === t ? 'white' : '#666'
                  }}>{t}</button>
                ))}
              </div>
              <PendingFees key={activeTherapist} therapist={activeTherapist} ledger={ledger} loadMonth={loadMonth} monthKeyNow={currentMonthKey()} />
              {ledgerLoading ? (
                <div style={{ textAlign: 'center', padding: '3rem', color: '#999' }}>Loading ledger...</div>
              ) : (
              <LedgerTab
                therapistData={ledger[activeTherapist]}
                therapistName={activeTherapist}
                onPaid={() => loadMonth(currentMonthKey(), true)}
                allMonths={allMonths}
                loadedMonths={loadedMonths}
                loadingMonths={loadingMonths}
                onLoadMonth={loadMonth}
                clients={clients}
                pfReleases={pfReleases.filter(r => r.therapist === activeTherapist)}
                onToggleConfirm={(monthKey, period, current) => toggleConfirmation(activeTherapist, monthKey, period, current)}
                onRelease={async (monthKey, period, sentVia, dateSent, notes) => {
                  await fetch('/api/pf-releases', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      therapist: activeTherapist,
                      month_key: monthKey,
                      period,
                      sent_via: sentVia,
                      date_sent: dateSent,
                      notes: notes || ''
                    })
                  })
                  const pfRes = await fetch('/api/pf-releases')
                  const pfJson = await pfRes.json()
                  if (pfJson.success) setPfReleases(pfJson.data)
                }}
              />
              )}
              </>
              )}
            </div>
          )}

          {/* Monthly Summary tab */}
          {activeTab === 'summary' && (
            <MonthlySummaryTab
              ledger={ledger}
              ledgerTherapists={ledgerTherapists}
              therapistSpecialtyMap={therapistSpecialtyMap}
              summaryYear={summaryYear}
              setSummaryYear={setSummaryYear}
              summaryQuarter={summaryQuarter}
              setSummaryQuarter={setSummaryQuarter}
              loadedMonths={loadedMonths}
              loadingMonths={loadingMonths}
              onLoadMonth={loadMonth}
            />
          )}

          {/* By Client tab */}
          {activeTab === 'outstanding' && <OutstandingTab clients={clients} />}

          {/* By Day tab */}
          {activeTab === 'by-day' && <OutstandingByDayTab clients={clients} onSettle={() => {}} />}

          {/* Credits tab */}
          {activeTab === 'credits' && (
            <div>
              {creditClients.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '3rem', color: '#999', background: '#f8f9fa', borderRadius: '12px' }}>No clients with credit balance</div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '12px' }}>
                  {creditClients.sort((a, b) => b.credit_balance - a.credit_balance).map((c, i) => (
                    <div key={i} style={{ background: 'white', borderRadius: '12px', border: '1px solid #97C459', padding: '1.25rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
                        <div style={{ fontWeight: '500', color: '#0f4c81', fontSize: '14px' }}>{c.name}</div>
                        <div style={{ fontWeight: '700', color: '#1D9E75', fontSize: '18px' }}>₱{Number(c.credit_balance).toLocaleString()}</div>
                      </div>
                      <CreditHistory clientName={c.name} />
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <button onClick={() => setRefundModal(c)} style={{ flex: 1, padding: '7px', borderRadius: '6px', border: '1px solid #E24B4A', background: '#fff5f5', color: '#E24B4A', cursor: 'pointer', fontSize: '12px', fontWeight: '500' }}>Process refund</button>
                        <button onClick={() => { setForfeitModal(c); setForfeitAmount(String(c.credit_balance)) }} style={{ flex: 1, padding: '7px', borderRadius: '6px', border: '1px solid #633806', background: '#FAEEDA', color: '#633806', cursor: 'pointer', fontSize: '12px', fontWeight: '500' }}>Forfeit</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Pending Payments tab */}
          {activeTab === 'pending' && (
            <div>
              {pendingPayments.filter(p => p.status === 'pending').length === 0 ? (
                <div style={{ textAlign: 'center', padding: '3rem', color: '#999', background: '#f8f9fa', borderRadius: '12px' }}>
                  No pending payment screenshots — they'll appear here when clients send them via Messenger.
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '14px' }}>
                  {pendingPayments.filter(p => p.status === 'pending').map((p, i) => (
                    <div key={i} style={{ background: 'white', borderRadius: '12px', border: '1px solid #EF9F27', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                      <div style={{ padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#FAEEDA' }}>
                        <div>
                          <span style={{ fontWeight: '600', color: '#633806', fontSize: '14px' }}>{p.client_name || '❓ Unknown client'}</span>
                          {p.sender_name && <span style={{ marginLeft: '8px', fontSize: '11px', color: '#633806', opacity: 0.7 }}>sent by {p.sender_name}</span>}
                          <span style={{ marginLeft: '8px', fontSize: '11px', color: '#633806', opacity: 0.7 }}>received {p.received_at}</span>
                        </div>
                        <div style={{ display: 'flex', gap: '8px' }}>
                          <button onClick={async () => {
                            if (!confirm('Dismiss this screenshot?')) return
                            await fetch('/api/payments', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'process_pending', id: p.id }) })
                            fetchPendingPayments()
                          }} style={{ padding: '6px 14px', borderRadius: '6px', border: '1px solid #ddd', background: 'white', color: '#666', cursor: 'pointer', fontSize: '12px' }}>Dismiss</button>
                          <button onClick={() => openProcessModal(p)} style={{ padding: '6px 16px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer', fontSize: '12px', fontWeight: '500' }}>Process</button>
                        </div>
                      </div>
                      {p.image_url && (
                        <div style={{ padding: '12px 16px' }}>
                          <img src={p.image_url} alt="Payment screenshot" style={{ maxWidth: '200px', maxHeight: '150px', objectFit: 'contain', borderRadius: '6px', border: '1px solid #e0e0e0', cursor: 'zoom-in' }} onClick={() => setZoomedImage(p.image_url)} />
                        </div>
                      )}
                      <PendingPaymentNotes payment={p} onSaved={fetchPendingPayments} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function PendingFees({ therapist, loadMonth }) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [ies, setIes] = useState([])
  const [held, setHeld] = useState([])
  const [err, setErr] = useState(false)
  const [editId, setEditId] = useState(null)
  const [dateVal, setDateVal] = useState('')
  const [busy, setBusy] = useState(false)

  if (!therapist || therapist === 'FORFEITED FEES') return null

  const groupName = n => (n || '').includes('OT INTERN') ? 'OT INTERNS' : (n || '').includes('ST INTERN') ? 'ST INTERNS' : n
  const peso = n => '₱' + Number(n || 0).toLocaleString()
  const fmt = iso => iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'

  async function load() {
    setLoading(true); setErr(false)
    try {
      const [a, b] = await Promise.all([
        fetch('/api/ledger?action=pending_ie').then(r => r.json()),
        fetch('/api/ledger?action=pending_held').then(r => r.json())
      ])
      if (a.success && b.success) { setIes(a.data); setHeld(b.data) } else setErr(true)
    } catch { setErr(true) }
    setLoading(false)
  }
  function toggle() {
    const next = !open
    setOpen(next)
    if (next) load()
  }
  async function patch(item, value) {
    setBusy(true)
    await fetch('/api/payments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update_cutoff_override', id: item.id, cutoff_date_override: value, cutoff_week_key: item.week_key })
    })
    setBusy(false)
  }
  async function release(item) {
    if (!dateVal) return alert('Pick a date first')
    const label = new Date(dateVal + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    await patch(item, label)
    setEditId(null); setDateVal('')
    loadMonth(dateVal.slice(0, 7), true)
    load()
  }
  async function drop(item) {
    if (!window.confirm(`Drop ${item.client_name}'s fee? It will be removed from Pending and from the totals.`)) return
    await patch(item, 'DROPPED')
    load()
  }

  const myHeld = held.filter(x => groupName(x.therapist) === therapist)
  const myIes = ies.filter(x => groupName(x.therapist) === therapist)
  const heldTot = myHeld.reduce((s, x) => s + x.cut, 0)
  const ieTot = myIes.reduce((s, x) => s + x.fee, 0)

  const th = { padding: '7px 14px', textAlign: 'left', color: '#666', fontWeight: 500, background: '#f8f9fa', borderBottom: '1px solid #e0e0e0', whiteSpace: 'nowrap', fontSize: '12px' }
  const td = { padding: '8px 14px', borderBottom: '1px solid #f3f3f3', whiteSpace: 'nowrap', fontSize: '12px' }
  const secLabel = { padding: '8px 16px 4px', fontSize: '10px', fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: '#999' }
  const smallBtn = (color, border) => ({ fontSize: '11px', padding: '4px 10px', borderRadius: '6px', border: `1px solid ${border}`, background: 'white', color, cursor: 'pointer' })
  const chip = d => {
    if (d === null) return <span style={{ fontSize: '10px', color: '#999' }}>No deadline</span>
    const [bg, fg, text] = d < 0 ? ['#FCEBEB', '#791F1F', `Overdue ${-d} day${d === -1 ? '' : 's'}: forfeits if submitted now`]
      : d <= 30 ? ['#FAEEDA', '#633806', `${d} days left`] : ['#EAF3DE', '#27500A', `${d} days left`]
    return <span style={{ fontSize: '10px', padding: '2px 9px', borderRadius: '10px', fontWeight: 700, background: bg, color: fg }}>{text}</span>
  }

  return (
    <div style={{ border: '1px solid #EF9F27', borderRadius: '12px', background: 'white', marginBottom: '1.25rem', overflow: 'hidden' }}>
      <div onClick={toggle} style={{ padding: '12px 16px', background: '#FFF6E5', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', gap: '10px', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: '15px', fontWeight: 700, color: '#633806' }}>{open ? '▼' : '▶'} ⏳ Pending for {therapist}</div>
          <div style={{ fontSize: '12px', color: '#9a7b3d' }}>
            {!open ? 'Click to open. Loads only when opened.' : loading ? 'Loading…' : `${myHeld.length} held · ${myIes.length} IE report${myIes.length === 1 ? '' : 's'} not yet submitted`}
          </div>
        </div>
        {open && !loading && !err && <span style={{ fontSize: '13px', color: '#633806' }}>Floating: <b style={{ fontSize: '16px' }}>{peso(heldTot + ieTot)}</b></span>}
      </div>
      {open && (loading ? (
        <div style={{ padding: '22px', textAlign: 'center', color: '#999', fontSize: '13px' }}>Loading pending fees…</div>
      ) : err ? (
        <div style={{ padding: '22px', textAlign: 'center', color: '#791F1F', fontSize: '13px' }}>Couldn't load pending fees. Close and reopen to retry.</div>
      ) : myHeld.length === 0 && myIes.length === 0 ? (
        <div style={{ padding: '22px', textAlign: 'center', color: '#bbb', fontStyle: 'italic', fontSize: '13px' }}>Nothing pending 🎉</div>
      ) : (
        <div>
          {myHeld.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <div style={secLabel}>Held: not released · {peso(heldTot)}</div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={th}>Client</th><th style={th}>Type</th><th style={th}>Session date</th><th style={{ ...th, textAlign: 'right' }}>Amount</th><th style={{ ...th, textAlign: 'right' }}>Cut held</th><th style={th}></th></tr></thead>
                <tbody>
                  {myHeld.map(x => (
                    <tr key={x.id}>
                      <td style={td}>{x.client_name}</td>
                      <td style={td}>{x.session_type}</td>
                      <td style={td}>{x.date}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{peso(x.total)}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{peso(x.cut)}</td>
                      <td style={{ ...td, textAlign: 'right' }}>
                        {editId === x.id ? (
                          <span style={{ display: 'inline-flex', gap: '4px', alignItems: 'center' }}>
                            <input type="date" value={dateVal} onChange={e => setDateVal(e.target.value)} style={{ fontSize: '11px', padding: '3px 5px', borderRadius: '4px', border: '1px solid #ddd' }} />
                            <button disabled={busy} onClick={() => release(x)} style={{ ...smallBtn('white', '#0f4c81'), background: '#0f4c81' }}>Release</button>
                            <button onClick={() => { setEditId(null); setDateVal('') }} style={smallBtn('#666', '#ddd')}>Cancel</button>
                          </span>
                        ) : (
                          <span style={{ display: 'inline-flex', gap: '6px' }}>
                            <button onClick={() => { setEditId(x.id); setDateVal('') }} title="Put this fee back into a pay period" style={smallBtn('#0f4c81', '#0f4c81')}>Set date</button>
                            <button disabled={busy} onClick={() => drop(x)} title="Write this fee off" style={smallBtn('#791F1F', '#E24B4A')}>✕ Drop</button>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {myIes.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <div style={secLabel}>IE reports not yet submitted · waiting {peso(ieTot)}</div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={th}>Client</th><th style={th}>IE session</th><th style={th}>Report due</th><th style={th}>Status</th><th style={{ ...th, textAlign: 'right' }}>Fee waiting</th></tr></thead>
                <tbody>{myIes.map((x, k) => <tr key={k}><td style={td}>{x.client_name}</td><td style={td}>{fmt(x.ie_date)}</td><td style={td}>{fmt(x.deadline)}</td><td style={td}>{chip(x.days_left)}</td><td style={{ ...td, textAlign: 'right' }}>{peso(x.fee)}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          <div style={{ padding: '10px 16px', fontSize: '11px', color: '#999', lineHeight: 1.5 }}>
            IE reports: the fee is already set aside when the IE session is paid. It goes to the therapist when the report is submitted on or before the due date, or to FORFEITED FEES if it is submitted after.
          </div>
        </div>
      ))}
    </div>
  )
}