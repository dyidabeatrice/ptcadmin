'use client'
import { useState, useEffect, useRef } from 'react'
import PaymentScreenshotReader from '@/components/PaymentScreenshotReader'
import { SESSION_TYPES_BY_SPECIALTY as SESSION_TYPES, SESSION_TYPE_RATES } from '../lib/sessionTypes'
import { fetchJSON, saveJSON } from '../lib/fetchJSON'
import { groupByGuardian } from '../lib/guardians'
import { uploadPicture } from '../lib/pictures'

const DAYS = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']

const MOP_OPTIONS = ['Cash', 'BDO', 'Union Bank']
const ROW_HEIGHT = 32

function parseTime(str) {
  if (!str) return 0
  const [time, period] = str.split(' ')
  let [h, m] = time.split(':').map(Number)
  if (period === 'PM' && h !== 12) h += 12
  if (period === 'AM' && h === 12) h = 0
  return h * 60 + m
}

function formatTime(mins) {
  const h = Math.floor(mins / 60)
  const m = mins % 60
  const period = h >= 12 ? 'PM' : 'AM'
  const dh = h > 12 ? h - 12 : h === 0 ? 12 : h
  return `${dh}:${m.toString().padStart(2, '0')} ${period}`
}

// Builds a map of { Monday: "Jun 1, 2026", Tuesday: "Jun 2, 2026", ... }
// for a given week_YYYY_MM_DD key.
function getWeekDatesMap(weekKey) {
  const parts = weekKey.replace('week_', '').split('_')
  const monday = new Date(`${parts[0]}-${parts[1]}-${parts[2]}`)
  const map = {}
  DAYS.forEach((day, i) => {
    const d = new Date(monday)
    d.setDate(d.getDate() + i)
    map[day] = d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' })
  })
  return map
}

function getTherapistKey(therapist, therapistData) {
  const t = therapistData.find(x => x.name === therapist)
  if (!t) return 'OT'
  if (t.is_intern) return `${t.specialty}_INTERN`
  return t.specialty
}

// Computes free (1+ hour) recurring slots in the Master Template for
// therapists matching the given specialty (or all, if 'ALL').
function computeFreeSlots(specialty, master, blockedSlots, therapistData) {
  const results = [] // { therapist, day, start, end, isOpen }

  const therapistNames = [...new Set(
    therapistData
      .filter(t => specialty === 'ALL' || t.specialty === specialty)
      .map(t => t.name)
  )]

  therapistNames.forEach(therapist => {
    DAYS.forEach(day => {
      const entry = therapistData.find(t => t.name === therapist && t.day === day)
      if (!entry) return // doesn't work this day

      const workStart = parseTime(entry.time_start)
      const workEnd = parseTime(entry.time_end)

      const bookedRanges = master
        .filter(s => s.therapist === therapist && s.day === day)
        .map(s => [parseTime(s.time_start), parseTime(s.time_end)])

      const blocked = blockedSlots.filter(b => b.therapist === therapist && b.day === day)
      const blockedRanges = blocked
        .filter(b => b.type === 'blocked' || b.type === 'admin')
        .map(b => [parseTime(b.time_start), parseTime(b.time_end)])
      const openRanges = blocked
        .filter(b => b.type === 'open')
        .map(b => [parseTime(b.time_start), parseTime(b.time_end)])

      const occupied = [...bookedRanges, ...blockedRanges].sort((a, b) => a[0] - b[0])

      let cursor = workStart
      occupied.forEach(([start, end]) => {
        if (start > cursor) {
          results.push(buildGapIfLongEnough(cursor, start, therapist, day, openRanges))
        }
        cursor = Math.max(cursor, end)
      })
      if (cursor < workEnd) {
        results.push(buildGapIfLongEnough(cursor, workEnd, therapist, day, openRanges))
      }
    })
  })

  return results.filter(Boolean)
}

function buildGapIfLongEnough(start, end, therapist, day, openRanges) {
  if (end - start < 60) return null
  const isOpen = openRanges.some(([os, oe]) => start >= os && end <= oe)
  return { therapist, day, start: formatTime(start), end: formatTime(end), isOpen }
}

function getSessionColor(session) {
  const paid = session.payment === 'Paid'
  const status = session.status
  if (status === 'Absent') return { bg: '#F4CCCC', border: '#E06666', color: '#7B0000' }
  if (status === 'Pencil') return { bg: '#FFFBE6', border: '#FFD666', color: '#7C5800' }
  if (status === 'Cancelled' && !paid) return { bg: '#FCE5CD', border: '#E69138', color: '#7F3F00' }
  if (status === 'Present' && !paid) return { bg: '#FCE5CD', border: '#E69138', color: '#7F3F00' }
  if ((status === 'Present' && paid) || (status === 'Cancelled' && paid)) return { bg: '#D9EAD3', border: '#6AA84F', color: '#274E13' }
  return { bg: '#E6F1FB', border: '#B5D4F4', color: '#0C447C' }
}

export default function SchedulePage() {
  const [weeks, setWeeks] = useState([])
  const [selectedWeek, setSelectedWeek] = useState(null)
  const [sessions, setSessions] = useState([])
  const [therapistData, setTherapistData] = useState([])
  const [clients, setClients] = useState([])
  const [loading, setLoading] = useState(true)
  const [expandedDays, setExpandedDays] = useState(() => {
    const day = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Manila', weekday: 'long' })
    return new Set(DAYS.includes(day) ? [day] : ['Monday'])
  })
  const [viewMode, setViewMode] = useState('week') // 'week' | 'master'
  const [notification, setNotification] = useState(null)
  const [absentTherapists, setAbsentTherapists] = useState({}) // { 'Monday': Set, 'Tuesday': Set }
  const [holidayDays, setHolidayDays] = useState(new Set())
  const [blockedSlots, setBlockedSlots] = useState([])
  const [freeSlotMode, setFreeSlotMode] = useState(false)
  const [reminderProgress, setReminderProgress] = useState({})
  const [editMessageModal, setEditMessageModal] = useState(null) // { title, message, onConfirm } // { [`${day}:${type}`]: { current, total } }
  const [search, setSearch] = useState('')
  const [payModal, setPayModal] = useState(null)
  const [payForm, setPayForm] = useState({ session_type: '', mop: 'Cash', amount: 0, use_credit: false, split: false, split_credit: 0, split_cash: 0, payment_timeliness: null, actual_payment_date: '' })
  const [clientCredit, setClientCredit] = useState(0)
  const [creditNotes, setCreditNotes] = useState({ mop: '', reference: '', comments: '', date: '' })
  const [remindModal, setRemindModal] = useState(null)
  const [remindSending, setRemindSending] = useState(false)
  const [addModal, setAddModal] = useState(false)
  const [addForm, setAddForm] = useState({ client_name: '', therapist: '', day: '', time_start: '', time_end: '' })
  const [saving, setSaving] = useState(false)
  const [absentConfirm, setAbsentConfirm] = useState(null)
  const [paymentDetailsModal, setPaymentDetailsModal] = useState(null) // session object
  const [paymentDetails, setPaymentDetails] = useState(null)
  const [paymentDetailsLoading, setPaymentDetailsLoading] = useState(false)
  const [dragSession, setDragSession] = useState(null)
  const [dragOver, setDragOver] = useState(null)
  const [contextMenu, setContextMenu] = useState(null)
  const [master, setMaster] = useState([])
  const [masterLoading, setMasterLoading] = useState(false)
  const [addMasterModal, setAddMasterModal] = useState(null)
  const [addMasterForm, setAddMasterForm] = useState({ client_name: '', is_new_client: false, session_type: '', time_end: '' })
  const [masterDragSession, setMasterDragSession] = useState(null)
  const [savingMaster, setSavingMaster] = useState(false)
  const [blockModal, setBlockModal] = useState(null)
  const [blockDuration, setBlockDuration] = useState(60)
  const [archiveModal, setArchiveModal] = useState(false)
  const [archiveWeeks, setArchiveWeeks] = useState([])
  const [archiveChecking, setArchiveChecking] = useState(false)
  const [archiveProgress, setArchiveProgress] = useState(null) // { current, total, currentWeek }
  const [archiveResults, setArchiveResults] = useState([]) // [{ week, success, error? }]
  const [clearingOutstanding, setClearingOutstanding] = useState(false)
  const [recalcModal, setRecalcModal] = useState(false)
  const [recalcPreview, setRecalcPreview] = useState(null)
  const [recalcLoading, setRecalcLoading] = useState(false)
  const [recalcApplying, setRecalcApplying] = useState(false)
  const [blockType, setBlockType] = useState('blocked')
  const [blockLabel, setBlockLabel] = useState('')
  const [savingBlock, setSavingBlock] = useState(false)
  const [specialtiesExpanded, setSpecialtiesExpanded] = useState(false)
  const [freeSlotsModal, setFreeSlotsModal] = useState(false)
  const [freeSlotsSpecialty, setFreeSlotsSpecialty] = useState('ALL')
  const [simpleExpandedId, setSimpleExpandedId] = useState(null)
  const selectedWeekRef = useRef(null)


  function toggleDay(day) {
    setExpandedDays(prev => {
      const next = new Set(prev)
      if (next.has(day)) next.delete(day)
      else next.add(day)
      return next
    })
  }

  function getTypesForTherapist(therapistName) {
    const t = therapistData.find(x => x.name === therapistName)
    const specialty = t?.specialty || 'OT'
    const isIntern = t?.is_intern
    if (isIntern) {
      const sessionType = specialty === 'ST' ? 'ST INTERN SESSION' : 'OT INTERN SESSION'
      const ieType = specialty === 'ST' ? 'ST INTERN IE' : 'OT INTERN IE'
      return [
        { value: sessionType, label: 'Intern Session (₱600)' },
        { value: ieType, label: 'Intern Evaluation (₱800)' },
        { value: 'Cancellation Fee', label: 'No Show' },
      ]
    }
    const maps = {
      OT: ['OT SESSION','OT-IE','OT-FE','SPECIALIZED OT TX','Cancellation Fee'],
      ST: ['ST SESSION','ST-IE','ST-FE','SPECIALIZED ST TX','Cancellation Fee','ST OL TX','ST OL IE'],
      PT: ['PT SESSION','PT-IE','PT FE','Cancellation Fee'],
      SPED: ['SPED SESSION','SPED IE','SPED FE','PLAYSCHOOL','Cancellation Fee'],
    }
    const LABEL_OVERRIDES = { 'Cancellation Fee': 'No Show' }
    return (maps[specialty] || maps.OT).map(v => ({
      value: v,
      label: `${LABEL_OVERRIDES[v] || v} ${SESSION_TYPE_RATES[v] !== undefined ? `(₱${SESSION_TYPE_RATES[v].toLocaleString()})` : ''}` }))
  }

  useEffect(() => {
    initializePage()

    // Background refresh, so changes made by other staff show up.
    // Every 3 minutes while the page is visible (was every 30 seconds — the
    // main source of /api/sessions calls), plus right away when someone comes
    // back to the page, at most once a minute. Your own edits still refresh
    // the list immediately, as before.
    let lastFetch = Date.now()
    const REFRESH_EVERY_MS = 3 * 60 * 1000
    const MIN_GAP_MS = 60 * 1000

    const refetch = () => {
      if (!selectedWeekRef.current) return
      const now = Date.now()
      if (now - lastFetch < MIN_GAP_MS) return
      lastFetch = now
      fetchSessions(selectedWeekRef.current.key)
    }
    const onVisible = () => { if (document.visibilityState === 'visible') refetch() }

    const interval = setInterval(onVisible, REFRESH_EVERY_MS)
    window.addEventListener('focus', refetch)
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', refetch)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  async function initializePage() {
    setLoading(true)
    const [tJson, cJson] = await Promise.all([fetchJSON('/api/therapists'), fetchJSON('/api/clients')])
    if (tJson.success) setTherapistData(tJson.data)
    if (cJson.success) setClients(cJson.data.filter(c => c.status !== 'inactive'))

    const genRes = await fetch('/api/weeks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'generate' }) })
    const genJson = await genRes.json()
    if (genJson.success && genJson.created?.length > 0) {
      setNotification(`Generated ${genJson.created.length} new week${genJson.created.length !== 1 ? 's' : ''}`)
      setTimeout(() => setNotification(null), 4000)
    }

    const bJson = await fetchJSON('/api/blocked')
    if (bJson.success) setBlockedSlots(bJson.data)

    const weeksJson = await fetchJSON('/api/weeks')
    if (weeksJson.success && weeksJson.data.length > 0) {
      setWeeks(weeksJson.data)
      const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }))
      const isSunday = today.getDay() === 0
      const targetDay = isSunday ? new Date(today.getTime() + 24 * 60 * 60 * 1000) : today
      const monday = getMondayOf(targetDay)
      const currentKey = getWeekKey(monday)
      const savedWeekKey = typeof window !== 'undefined' ? localStorage.getItem('selected_week') : null
      const current = (savedWeekKey && weeksJson.data.find(w => w.key === savedWeekKey)) || weeksJson.data.find(w => w.key === currentKey) || weeksJson.data[weeksJson.data.length - 1]
      setSelectedWeek(current)
      selectedWeekRef.current = current
      const absentByDay = {}
      DAYS.forEach(d => {
        absentByDay[d] = new Set(
          (bJson.data || [])
            .filter(b => b.type === 'absent' && b.day === d && b.label?.includes(current.key))
            .map(b => b.therapist)
        )
      })
      setAbsentTherapists(absentByDay)
      await fetchSessions(current.key)
      await fetchMaster(true)
    }
    setLoading(false)
  }

  function getFullDateCaps(day) {
    if (!selectedWeek) return ''
    const parts = selectedWeek.key.replace('week_', '').split('_')
    const monday = new Date(`${parts[0]}-${parts[1]}-${parts[2]}`)
    const dayIndex = DAYS.indexOf(day)
    const d = new Date(monday)
    d.setDate(monday.getDate() + dayIndex)
    const month = d.toLocaleDateString('en-US', { month: 'long' }).toUpperCase()
    const weekday = d.toLocaleDateString('en-US', { weekday: 'long' }).toUpperCase()
    return `${month} ${d.getDate()} (${weekday})`
  }

  function getMondayOf(date) {
    const d = new Date(date)
    const day = d.getDay()
    d.setDate(d.getDate() - (day === 0 ? 6 : day - 1))
    return d
  }

  function getWeekKey(monday) {
    const y = monday.getFullYear()
    const m = String(monday.getMonth() + 1).padStart(2, '0')
    const d = String(monday.getDate()).padStart(2, '0')
    return `week_${y}_${m}_${d}`
  }

  async function fetchSessions(weekKey) {
    const json = await fetchJSON(`/api/sessions?week=${weekKey}`)
    if (json.success) setSessions(json.data)
  }

  async function addBlock() {
    if (!blockModal) return
    if (blockType === 'admin' && !blockLabel.trim()) return alert('Please enter a label')
    setSavingBlock(true)
    const endMins = parseTime(blockModal.time_start) + blockDuration
    const time_end = formatTime(endMins)
    await fetch('/api/blocked', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        therapist: blockModal.therapist,
        day: blockModal.day,
        time_start: blockModal.time_start,
        time_end,
        type: blockType,
        label: blockLabel
      })
    })
    setBlockModal(null)
    setBlockDuration(60)
    setBlockType('blocked')
    setBlockLabel('')
    const bRes = await fetch('/api/blocked')
    const bJson = await bRes.json()
    if (bJson.success) setBlockedSlots(bJson.data)
    setSavingBlock(false)
  }

  async function fetchMaster(showLoading = false) {
    if (showLoading) setMasterLoading(true)
    const json = await fetchJSON('/api/master')
    if (json.success) setMaster(json.data)
    setMasterLoading(false)
  }

  async function switchWeek(week) {
    setSelectedWeek(week)
    selectedWeekRef.current = week
    localStorage.setItem('selected_week', week.key)
    const bJson = await fetchJSON('/api/blocked')
    if (bJson.success) {
      setBlockedSlots(bJson.data)
        const absentByDay = {}
        DAYS.forEach(d => {
          absentByDay[d] = new Set(
            (bJson.data || [])
              .filter(b => b.type === 'absent' && b.day === d && b.label?.includes(week.key))
              .map(b => b.therapist)
          )
        })
        setAbsentTherapists(absentByDay)
    } else {
      setAbsentTherapists(new Set())
    }
    setSearch('')
    setFreeSlotMode(false)
    setSessions([])
    await fetchSessions(week.key)
  }

  async function openArchiveModal() {
    setArchiveModal(true)
    setArchiveResults([])
    setArchiveChecking(true)
    const json = await fetchJSON('/api/archive')
    if (json.success) setArchiveWeeks(json.weeks)
    else { alert('Could not check for archivable weeks: ' + json.error); setArchiveWeeks([]) }
    setArchiveChecking(false)
  }

  async function runArchive() {
    if (archiveWeeks.length === 0) return
    if (!confirm(`Archive ${archiveWeeks.length} week(s)? Each will be copied to the Archive spreadsheet, then removed from here. This cannot be undone from within the app.`)) return

    const results = []
    for (let i = 0; i < archiveWeeks.length; i++) {
      const weekKey = archiveWeeks[i]
      setArchiveProgress({ current: i + 1, total: archiveWeeks.length, currentWeek: weekKey })
      try {
        const res = await fetch('/api/archive', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ week_key: weekKey })
        })
        const json = await res.json()
        results.push({ week: weekKey, success: json.success, error: json.error })
      } catch (err) {
        results.push({ week: weekKey, success: false, error: err.message })
      }
      setArchiveResults([...results])
    }
    setArchiveProgress(null)
    setArchiveWeeks(prev => prev.filter(w => !results.find(r => r.week === w && r.success)))
  }

  async function clearOldOutstanding() {
    if (!confirm('Clear all outstanding balances from sessions dated before June 1, 2026?\n\nThis removes them from By Client/By Day and reduces each client\'s outstanding balance — it does NOT mark the sessions as paid. This cannot be undone from within the app.')) return
    setClearingOutstanding(true)
    try {
      const res = await fetch('/api/clear-old-outstanding', { method: 'POST' })
      const json = await res.json()
      if (json.success) {
        alert(`Cleared ${json.cleared} session(s) across ${json.clients} client(s).`)
      } else {
        alert('Failed: ' + json.error)
      }
    } catch (err) {
      alert('Failed: ' + err.message)
    }
    setClearingOutstanding(false)
  }

  async function openRecalcPreview() {
    setRecalcModal(true)
    setRecalcLoading(true)
    setRecalcPreview(null)
    const res = await fetch('/api/recalculate-outstanding')
    const json = await res.json()
    setRecalcLoading(false)
    if (json.success) setRecalcPreview(json.preview)
    else alert('Failed to load preview: ' + json.error)
  }

  async function applyRecalc() {
    if (!confirm(`Apply these ${recalcPreview.length} change(s) to outstanding balances? This cannot be undone.`)) return
    setRecalcApplying(true)
    const res = await fetch('/api/recalculate-outstanding', { method: 'POST' })
    const json = await res.json()
    setRecalcApplying(false)
    if (json.success) {
      alert(`Updated ${json.updated} client balance(s).`)
      setRecalcModal(false)
    } else {
      alert('Failed: ' + json.error)
    }
  }

  async function updateStatus(session, status) {
    if (status === 'Absent' && session.payment === 'Paid') { setAbsentConfirm(session); return }
    await saveJSON('/api/sessions', 'PATCH', { action: 'status', week_key: selectedWeek.key, rowIndex: session.index, status, session_id: session.id }, 'Status change')

    // Marking a session Cancelled (No Show) should also flip its session
    // type to No Show, with the amount matching that therapist's specialty rate.
    if (status === 'Cancelled' && session.session_type !== 'Cancellation Fee') {
      const therapist = therapistData.find(x => x.name === session.therapist)
      const isIntern = therapist?.is_intern
      const specialty = therapist?.specialty || 'OT'
      const REGULAR_TYPE_BY_SPECIALTY = { OT: 'OT SESSION', ST: 'ST SESSION', PT: 'PT SESSION', SPED: 'SPED SESSION' }
      const noShowAmount = isIntern ? 600 : (SESSION_TYPE_RATES[REGULAR_TYPE_BY_SPECIALTY[specialty]] ?? SESSION_TYPE_RATES['Cancellation Fee'] ?? 0)
      await saveJSON('/api/sessions', 'PATCH', { action: 'update_type', week_key: selectedWeek.key, rowIndex: session.index, session_type: 'Cancellation Fee', amount: noShowAmount }, 'No Show fee update')
    }

    fetchSessions(selectedWeek.key)
    const cRes = await fetch('/api/clients')
    const cJson = await cRes.json()
    if (cJson.success) setClients(cJson.data.filter(c => c.status !== 'inactive'))
  }

  async function confirmAbsent() {
    await saveJSON('/api/sessions', 'PATCH',
      { action: 'absent_paid', week_key: selectedWeek.key, rowIndex: absentConfirm.index, client_name: absentConfirm.client_name, amount: absentConfirm.amount, session_id: absentConfirm.id },
      'Marking absent')
    setAbsentConfirm(null)
    fetchSessions(selectedWeek.key)
  }

  async function openPayModal(session) {
    const therapistInfo = therapistData.find(x => x.name === session.therapist)
    const isIntern = therapistInfo?.is_intern
    let defaultType, amount
    if (isIntern) {
      const internSpecialty = therapistInfo?.specialty || 'OT'
      const internTypes = [
        { value: internSpecialty === 'ST' ? 'ST INTERN SESSION' : 'OT INTERN SESSION', amount: 600 },
        { value: internSpecialty === 'ST' ? 'ST INTERN IE' : 'OT INTERN IE', amount: 800 },
        { value: 'Cancellation Fee', amount: 600 },
      ]
      const matched = internTypes.find(t => t.value === session.session_type)
      defaultType = matched ? session.session_type : internTypes[0].value
      amount = matched ? matched.amount : internTypes[0].amount
    } else {
      const key = getTherapistKey(session.therapist, therapistData)
      const types = SESSION_TYPES[key] || SESSION_TYPES.OT
      const matchedType = types.find(t => t.value === session.session_type)
      defaultType = matchedType ? session.session_type : types[0].value
      amount = matchedType ? matchedType.amount : types[0].amount
    }
    setPayForm({ session_type: defaultType, mop: 'Cash', amount, use_credit: false, split: false, split_credit: 0, split_cash: amount, payment_timeliness: null, actual_payment_date: '' })
    setPayModal(session)
    const res = await fetch(`/api/credits?client=${encodeURIComponent(session.client_name)}`)
    const json = await res.json()
    if (json.success) setClientCredit(Number(json.credit_balance) || 0)
    // Fetch latest advance payment details for credit verification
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

  async function confirmPayment() {
    setSaving(true)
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
    await saveJSON('/api/sessions', 'PATCH', { action: 'pay', week_key: selectedWeek.key, rowIndex: payModal.index, session_id: payModal.id, client_name: payModal.client_name, therapist: payModal.therapist, date: payModal.date, session_type: payForm.session_type, mop: payForm.use_credit ? creditMop : payForm.split ? 'Split' : payForm.mop, amount: payForm.amount, use_credit: payForm.use_credit, split: payForm.split, split_credit: payForm.split_credit, split_cash: payForm.split_cash, credit_balance: clientCredit, reference: payForm.reference || creditRef, custom_notes: payForm.custom_notes || '', payment_timeliness: payForm.payment_timeliness, actual_payment_date: payForm.actual_payment_date }, 'Payment')
    setPayModal(null)
    fetchSessions(selectedWeek.key)
    const cRes = await fetch('/api/clients')
    const cJson = await cRes.json()
    if (cJson.success) setClients(cJson.data.filter(c => c.status !== 'inactive'))
    setSaving(false)
  }

  async function openPaymentDetails(session) {
    setPaymentDetailsModal(session)
    setPaymentDetailsLoading(true)
    const json = await fetchJSON(`/api/payments?session_id=${encodeURIComponent(session.id)}`)
    if (json.success && json.data.length > 0) setPaymentDetails(json.data[json.data.length - 1])
    else setPaymentDetails(null)
    setPaymentDetailsLoading(false)
  }

  async function reversePayment(session) {
    if (!confirm(`Reverse payment for ${session.client_name}?`)) return
    await saveJSON('/api/sessions', 'PATCH', { action: 'unpay', week_key: selectedWeek.key, rowIndex: session.index, session_id: session.id, client_name: session.client_name, amount: session.amount }, 'Payment reversal')
    setPaymentDetailsModal(null)
    fetchSessions(selectedWeek.key)
    const cRes = await fetch('/api/clients')
    const cJson = await cRes.json()
    if (cJson.success) setClients(cJson.data.filter(c => c.status !== 'inactive'))
  }

  async function deleteSession(session) {
    if (session.payment === 'Paid') {
      if (!confirm(`This session for ${session.client_name} has already been paid. Reverse the payment and then delete?`)) return
      await fetch('/api/sessions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'unpay', week_key: selectedWeek.key, rowIndex: session.index, session_id: session.id, client_name: session.client_name, amount: session.amount }) })
    } else {
      if (!confirm(`Delete session for ${session.client_name}?`)) return
      await fetch('/api/payments', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: session.id }) })
    }
    await fetch('/api/sessions', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rowIndex: session.index, week_key: selectedWeek.key }) })
    fetchSessions(selectedWeek.key)
  }

  async function addOneOff() {
    if (!addForm.client_name || !addForm.therapist || !addForm.day || !addForm.time_start || !addForm.time_end) return alert('Please fill in all fields')
    setSaving(true)
    const weekDates = getWeekDatesMap(selectedWeek.key)
    await fetch('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add', week_key: selectedWeek.key, ...addForm, date: weekDates[addForm.day] || '' }) })
    setAddModal(false)
    setAddForm({ client_name: '', therapist: '', day: '', time_start: '', time_end: '' })
    fetchSessions(selectedWeek.key)
    setSaving(false)
  }

  // Creates one draft per GUARDIAN (siblings share one draft), all in one write.
  async function createDraftsForGroups(progressKey, type, groups, message, label, imageUrl = '') {
    if (reminderProgress[progressKey]) return // already in progress — ignore extra clicks
    setReminderProgress(prev => ({ ...prev, [progressKey]: { current: 0, total: groups.length } }))
    const json = await saveJSON('/api/messages', 'POST', {
      action: 'create_drafts_bulk',
      image_url: imageUrl,
      drafts: groups.map(g => ({ client_name: g.client_name, psid: g.psid, type, message }))
    }, `Creating ${label} drafts`)
    setReminderProgress(prev => { const next = { ...prev }; delete next[progressKey]; return next })
    if (json.success) alert(`${json.count} ${label} draft(s) created! Go to Messages page to review and send.`)
  }

  // "3 parents (4 clients)" — or just "3 clients" when nobody was grouped
  function recipientsLabel(groups) {
    const clientCount = groups.reduce((n, g) => n + g.names.length, 0)
    return clientCount === groups.length
      ? `${clientCount} client${clientCount !== 1 ? 's' : ''}`
      : `${groups.length} parent${groups.length !== 1 ? 's' : ''} (${clientCount} clients — siblings grouped)`
  }

  async function sendBulkDrafts(day, key, type, filterFn, message, label) {
    const progressKey = `${day}:${key}`
    if (reminderProgress[progressKey]) return
    const daySessions = sessions.filter(s => s.day === day && filterFn(s))
    const groups = groupByGuardian(daySessions.map(s => s.client_name), clients)
    if (groups.length === 0) return alert(`No matching sessions for ${day}.`)
    if (!confirm(`Send ${label} draft to ${recipientsLabel(groups)} on ${day}?`)) return
    await createDraftsForGroups(progressKey, type, groups, message, label)
  }

  function sendDayReminders(day) {
    const message = `Good day!\n\n*This is a friendly reminder that you have a scheduled session tomorrow.* 😊 Kindly react to this message to *confirm* your attendance.\n\nFor _cancellations/rescheduling, please inform us before 5PM today_ so we can properly coordinate with your therapist and avoid a late cancellation/no-show fee.\n\nPlease don't forget — carer(s) accompanying a child _must sign the attendance sheet at the reception desk_ upon arrival.\n\nWe look forward to see you! 💙`
    const dayAbsences = absentTherapists[day] || new Set()
    sendBulkDrafts(day, 'session', 'session_reminder', s => s.status === 'Pencil' && !dayAbsences.has(s.therapist), message, 'session reminder')
  }

  function sendWeatherSuspension(day) {
    const dateStr = getFullDateCaps(day)
    const message = `*ADVISORY: SUSPENSION OF THERAPY SESSIONS*\n\nPlease be advised that all therapy sessions are suspended today, *${dateStr}*, due to the weather conditions. 🌧️\n\nNo worries—sessions will be rescheduled accordingly.\n\nThank you for your understanding, and stay safe! 💛`
    const dayAbsences = absentTherapists[day] || new Set()
    sendBulkDrafts(day, 'weather', 'weather_suspension', s => (s.status === 'Pencil' || s.status === 'Scheduled') && !dayAbsences.has(s.therapist), message, 'weather suspension')
  }

  function sendHolidaySuspension(day) {
    const progressKey = `${day}:holiday`
    if (reminderProgress[progressKey]) return
    const daySessions = sessions.filter(s => s.day === day && (s.status === 'Pencil' || s.status === 'Scheduled'))
    const groups = groupByGuardian(daySessions.map(s => s.client_name), clients)
    if (groups.length === 0) return alert(`No matching sessions for ${day}.`)

    const defaultMessage = `*HOLIDAY ADVISORY*\nPlease be advised of our holiday schedule for *[INSERT HOLIDAY]*:\n\n* [DATE] (CLOSED)\n* [DATE] (CLOSED)\n* [DATE] (CLOSED)\n* [DATE] (CLOSED)\n* [DATE] (OPEN)\n\nThe clinic will be taking its break for all clients, therapists and staff to celebrate the holidays with their loved ones. With this, kindly coordinate with us regarding schedules or document requests ahead of the break.\n\nThank you! 💙💛`

    setEditMessageModal({
      title: `Holiday suspension message for ${recipientsLabel(groups)} on ${day}`,
      message: defaultMessage,
      allowPicture: true,
      onConfirm: (finalMessage, imageUrl) => createDraftsForGroups(progressKey, 'holiday_suspension', groups, finalMessage, 'holiday suspension', imageUrl)
    })
  }

  async function toggleTherapistAbsent(therapist, day) {
    const daySet = absentTherapists[day] || new Set()
    const isAbsent = daySet.has(therapist)
    if (isAbsent) {
      setAbsentTherapists(prev => {
        const n = new Set(prev[day] || new Set())
        n.delete(therapist)
        return { ...prev, [day]: n }
      })
      await fetch('/api/sessions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'therapist_undo_absent', week_key: selectedWeek.key, therapist, day }) })
    } else {
      if (!confirm(`Mark ${therapist} as absent for ${day}?`)) return
      setAbsentTherapists(prev => {
        const n = new Set(prev[day] || new Set())
        n.add(therapist)
        return { ...prev, [day]: n }
      })
      await fetch('/api/sessions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'therapist_absent', week_key: selectedWeek.key, therapist, day }) })
      const affectedSessions = sessions.filter(s => s.therapist === therapist && s.day === day && s.status !== 'Cancelled')
      const groups = groupByGuardian(affectedSessions.map(s => s.client_name), clients)
      if (groups.length > 0) {
        const defaultMessage = `Hello po! We would like to inform you that T. ${therapist} will be unavailable on ${day}, [DATE]. We apologize for the inconvenience and will reach out to reschedule your session. Thank you for your understanding! 😊`
        setEditMessageModal({
          title: `Absence message for ${recipientsLabel(groups)} of ${therapist}`,
          message: defaultMessage,
          onConfirm: (finalMessage) => createDraftsForGroups(`${day}:absent:${therapist}`, 'therapist_absent', groups, finalMessage, 'absence message')
        })
      }
    }
  }

  const therapistKey = payModal ? getTherapistKey(payModal.therapist, therapistData) : 'OT'
  const sessionTypes = SESSION_TYPES[therapistKey] || SESSION_TYPES.OT
  const isCustomAmount = ['SPECIALIZED OT TX', 'SPECIALIZED ST TX', 'Custom Amount', 'IE REPORT'].includes(payForm.session_type)
  const todayName = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Manila', weekday: 'long' })
  const searchedSessions = search ? sessions.filter(s => s.client_name?.toLowerCase().includes(search.toLowerCase())) : null

  // Grid rendering function — reused per day
  function renderDayGrid(day) {
    const daySessions = sessions.filter(s => s.day === day)

    const therapistsByStartTime = ['8:00 AM', '8:15 AM', '8:30 AM', '8:45 AM'].flatMap(startTime =>
      [...new Set(therapistData.filter(t => t.day === day && t.time_start === startTime).map(t => t.name))].sort()
    )
    const oneOffTherapists = [...new Set(daySessions.map(s => s.therapist))].filter(t => !therapistsByStartTime.includes(t)).sort()
    const therapists = therapistsByStartTime.length > 0
      ? [...therapistsByStartTime, ...oneOffTherapists]
      : [...new Set(therapistData.filter(t => t.day === day).map(t => t.name))].sort()

    const gridStartMins = 8 * 60
    const gridEndMins = therapists.reduce((max, t) => {
      const entry = therapistData.find(x => x.name === t && x.day === day)
      if (!entry) return max
      return Math.max(max, parseTime(entry.time_end))
    }, 18 * 60 + 45)

    const totalMins = gridEndMins - gridStartMins
    const totalRows = Math.ceil(totalMins / 15)
    const timeSlots = []
    for (let i = 0; i <= totalRows; i++) timeSlots.push(formatTime(gridStartMins + i * 15))

    function getSessionsForTherapist(therapist) {
      return daySessions.filter(s => s.therapist === therapist)
    }

    function isSlotFree(therapist, timeMins) {
      return !daySessions.some(s => {
        const start = parseTime(s.time_start)
        const end = parseTime(s.time_end)
        return s.therapist === therapist && timeMins >= start && timeMins < end
      })
    }

    if (therapists.length === 0) {
      return (
        <div style={{ padding: '2rem', textAlign: 'center', color: '#999', fontSize: '13px' }}>
          No therapists scheduled for {day}
        </div>
      )
    }

    return (
      <div style={{ position: 'relative' }}>
        <div style={{ display: 'flex', minWidth: 'fit-content' }}>
          {/* Time column */}
          <div style={{ flexShrink: 0, width: '70px', position: 'sticky', left: 0, zIndex: 10, background: 'white' }}>
            <div style={{ height: '60px', background: '#0f4c81', borderBottom: '2px solid #fcc200', position: 'sticky', top: 0, zIndex: 11 }} />
            {timeSlots.map((slot, i) => (
              <div key={slot} style={{
                height: `${ROW_HEIGHT}px`, display: 'flex', alignItems: 'center', paddingLeft: '8px',
                fontSize: i % 4 === 0 ? '10px' : '9px', color: i % 4 === 0 ? '#999' : '#bbb',
                fontWeight: i % 4 === 0 ? '500' : '400',
                borderBottom: `1px solid ${i % 4 === 0 ? '#e0e0e0' : '#f5f5f5'}`,
                background: i % 4 === 0 ? '#fafafa' : 'white', whiteSpace: 'nowrap', boxSizing: 'border-box'
              }}>{slot}</div>
            ))}
          </div>

          {/* Therapist columns */}
          {therapists.map((therapist, therapistIndex) => {
            const isAbsent = (absentTherapists[day] || new Set()).has(therapist)
            const therapistEntry = therapistData.find(t => t.name === therapist && t.day === day)
            const specialty = therapistEntry?.specialty || therapistData.find(t => t.name === therapist)?.specialty || 'OT'
            const therapistSessions = getSessionsForTherapist(therapist)
            const prevTherapist = therapists[therapistIndex - 1]
            const prevEntry = prevTherapist ? therapistData.find(t => t.name === prevTherapist && t.day === day) : null
            const isNewGroup = therapistIndex > 0 && therapistEntry?.time_start !== prevEntry?.time_start

            return (
              <div key={therapist} style={{ flexShrink: 0, width: '155px', borderLeft: isNewGroup ? '3px solid #0f4c81' : '1px solid #e0e0e0' }}>
                {/* Header */}
                <div style={{
                  height: '60px', background: isAbsent ? '#777' : '#0f4c81', color: 'white',
                  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                  borderBottom: '2px solid #fcc200', padding: '4px', gap: '3px',
                  position: 'sticky', top: 0, zIndex: 5
                }}>
                  <div style={{ fontSize: '11px', fontWeight: '500', textAlign: 'center' }}>{therapist}</div>
                  <div style={{ fontSize: '10px', opacity: 0.7 }}>{specialty}{therapistEntry?.is_intern ? ' · Intern' : ''}</div>
                  <button onClick={() => toggleTherapistAbsent(therapist, day)} style={{
                    fontSize: '9px', padding: '1px 8px', borderRadius: '10px', border: 'none',
                    cursor: 'pointer', fontWeight: '500',
                    background: isAbsent ? '#c00' : 'rgba(255,255,255,0.2)', color: 'white'
                  }}>{isAbsent ? 'ABSENT' : 'Mark absent'}</button>
                </div>

                {/* Grid body */}
                <div style={{ position: 'relative', height: `${totalRows * ROW_HEIGHT}px` }}>
                  {timeSlots.map((slot, i) => {
                    const slotMins = gridStartMins + i * 15
                    const free = isSlotFree(therapist, slotMins)
                    return (
                      <div key={slot} style={{
                        position: 'absolute', top: `${i * ROW_HEIGHT}px`,
                        width: '100%', height: `${ROW_HEIGHT}px`,
                        borderBottom: `${i % 4 === 3 ? '2px solid #ccc' : `1px solid ${i % 4 === 0 ? '#e8e8e8' : '#f5f5f5'}`}`,
                        background: dragOver?.therapist === therapist && dragOver?.slotMins === slotMins ? 'rgba(66,165,245,0.3)' : isAbsent ? '#f5f5f5' : freeSlotMode && free ? 'rgba(225, 244, 245, 0.6)' : freeSlotMode && !free ? '#f8f8f8' : i % 4 === 0 ? '#fafafa' : 'white',
                        boxSizing: 'border-box'
                      }}
                        onClick={() => {
                          if (dragSession) return
                          if (isAbsent) return
                          setAddForm({ client_name: '', therapist, day, time_start: formatTime(slotMins), time_end: formatTime(slotMins + 60) })
                          setAddModal(true)
                        }}
                        onDragOver={e => { e.preventDefault(); setDragOver({ therapist, slotMins }) }}
                        onMouseEnter={e => { if (!isAbsent) e.currentTarget.style.background = 'rgba(66,165,245,0.15)' }}
                        onMouseLeave={e => { e.currentTarget.style.background = dragOver?.therapist === therapist && dragOver?.slotMins === slotMins ? 'rgba(66,165,245,0.3)' : isAbsent ? '#f5f5f5' : freeSlotMode && free ? 'rgba(225,245,238,0.6)' : freeSlotMode && !free ? '#f8f8f8' : i % 4 === 0 ? '#fafafa' : 'white' }}
                        onDrop={async e => {
                          e.preventDefault()
                          if (!dragSession) return
                          const newTimeStart = formatTime(slotMins)
                          const duration = parseTime(dragSession.time_end) - parseTime(dragSession.time_start)
                          const newTimeEnd = formatTime(slotMins + duration)
                          if (newTimeStart === dragSession.time_start && therapist === dragSession.therapist && day === dragSession.day) return
                          const weekDates = getWeekDatesMap(selectedWeek.key)
                          await fetch('/api/sessions', {
                            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ action: 'reschedule', week_key: selectedWeek.key, rowIndex: dragSession.index, therapist, date: weekDates[day] || '', day, time_start: newTimeStart, time_end: newTimeEnd })
                          })
                          setDragSession(null)
                          setDragOver(null)
                          fetchSessions(selectedWeek.key)
                        }}
                      />
                    )
                  })}

                  {/* Blocked slots */}
                  {blockedSlots.filter(b => b.therapist === therapist && b.day === day && b.type !== 'absent').map((b, bi) => {
                    const bStartMins = parseTime(b.time_start)
                    const bEndMins = parseTime(b.time_end)
                    const topOffset = ((bStartMins - gridStartMins) / 15) * ROW_HEIGHT
                    const height = ((bEndMins - bStartMins) / 15) * ROW_HEIGHT - 2
                    const isAdmin = b.type === 'admin'
                    return (
                      <div key={bi} style={{
                        position: 'absolute', top: `${topOffset + 1}px`, left: '2%', width: '96%',
                        height: `${height}px`, background: isAdmin ? '#d0d0d0' : '#555',
                        borderRadius: '4px', boxSizing: 'border-box', zIndex: 1,
                        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', overflow: 'hidden'
                      }}>
                        {isAdmin && b.label && <div style={{ fontSize: '9px', color: '#444', fontWeight: '500', textAlign: 'center', padding: '0 4px' }}>{b.label}</div>}
                      </div>
                    )
                  })}

                  {/* Session blocks */}
                  {therapistSessions.map((s, si) => {
                    const startMins = parseTime(s.time_start)
                    const endMins = parseTime(s.time_end)
                    const topOffset = ((startMins - gridStartMins) / 15) * ROW_HEIGHT
                    const height = Math.max(((endMins - startMins) / 15) * ROW_HEIGHT - 2, ROW_HEIGHT - 2)
                    const sc = getSessionColor(s)
                    const clientInfo = clients.find(c => c.name === s.client_name)
                    const hasOutstanding = clientInfo?.outstanding_balance > 0
                    const needsWarning = hasOutstanding || (s.payment === 'Unpaid' && (s.status === 'Present' || s.status === 'Cancelled'))
                    const sameStart = therapistSessions.filter(x => x.time_start === s.time_start)
                    const stackIndex = sameStart.indexOf(s)
                    const stackCount = sameStart.length
                    const stackedTop = topOffset + 1 + (stackIndex * (height / stackCount))
                    const stackedHeight = Math.max((height / stackCount) - 2, 14)

                    return (
                      <div key={si}
                        draggable
                        onDragStart={() => setDragSession(s)}
                        onDragEnd={() => { setDragSession(null); setDragOver(null) }}
                        onDragOver={e => { e.preventDefault(); setDragOver({ therapist, slotMins: parseTime(s.time_start) }) }}
                        onDrop={async e => {
                          e.preventDefault()
                          if (!dragSession || dragSession.index === s.index) return
                          const newTimeStart = s.time_start
                          const duration = parseTime(dragSession.time_end) - parseTime(dragSession.time_start)
                          const newTimeEnd = formatTime(parseTime(newTimeStart) + duration)
                          const weekDates = getWeekDatesMap(selectedWeek.key)
                          await fetch('/api/sessions', {
                            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ action: 'reschedule', week_key: selectedWeek.key, rowIndex: dragSession.index, therapist, date: weekDates[day] || '', day, time_start: newTimeStart, time_end: newTimeEnd })
                          })
                          setDragSession(null)
                          setDragOver(null)
                          fetchSessions(selectedWeek.key)
                        }}
                        onContextMenu={e => { e.preventDefault(); setContextMenu({ session: s, x: e.clientX, y: e.clientY }) }}
                        style={{
                          position: 'absolute',
                          top: `${stackCount > 1 ? stackedTop : topOffset + 1}px`,
                          left: '8%', width: '85%',
                          height: `${stackCount > 1 ? stackedHeight : height}px`,
                          background: sc.bg, border: `1px solid ${sc.border}`,
                          borderRadius: '4px', padding: '0px 5px 3px',
                          overflow: 'auto', boxSizing: 'border-box', zIndex: 1, cursor: 'grab'
                        }}>
                        <div style={{ 
                          position: 'absolute', top: 0, left: 0, right: 0,
                          background: (() => {
                            const t = (s.session_type || '').toUpperCase()
                            if (t === 'ST OL TX') return '#F06292'
                            if (t.includes('IE') || t.includes('EVALUATION')) return '#2196F3'
                            if (t.includes('-FE') || t === 'FE') return '#64B5F6'
                            if (t.includes('SPECIALIZED')) return '#9C27B0'
                            if (t.includes('PLAYSCHOOL')) return '#CE93D8'
                            return sc.color
                          })(), 
                          color: 'white', 
                          fontSize: '9px', fontWeight: '500', 
                          padding: '2px 6px', 
                          borderRadius: '4px 4px 0 0',
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                        }}>
                          <span>{String(s.time_start || '').replace(/\s?[AP]M/gi, '')}–{String(s.time_end || '').replace(/\s?[AP]M/gi, '')}</span>
                          {(() => {
                            const t = (s.session_type || '').toUpperCase()
                            if (t === 'ST OL TX') return <span style={{ fontSize: '8px', opacity: 0.9 }}>OL TX</span>
                            if (t === 'ST OL IE') return <span style={{ fontSize: '8px', opacity: 0.9 }}>OL IE</span>
                            if (t.includes('IE') || t.includes('EVALUATION')) return <span style={{ fontSize: '8px', opacity: 0.9 }}>IE</span>
                            if (t.includes('CANCELLATION')) return <span style={{ fontSize: '8px', opacity: 0.9 }}>NO SHOW</span>
                            if (t.includes('FE')) return <span style={{ fontSize: '8px', opacity: 0.9 }}>FE</span>
                            if (t.includes('SPECIALIZED')) return <span style={{ fontSize: '8px', opacity: 0.9 }}>SPEC</span>
                            if (t.includes('PLAYSCHOOL')) return <span style={{ fontSize: '8px', opacity: 0.9 }}>PLAY</span>
                            if ((s.notes || '').includes('makeup')) return <span style={{ fontSize: '8px', background: '#c9b8c4', color: '#4a2d42', padding: '0px 4px', borderRadius: '3px', fontWeight: '700' }}>MU</span>
                            return null
                          })()}
                        </div>
                        <div style={{ marginTop: '14px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                          <div style={{ fontSize: '10px', fontWeight: '600', color: sc.color, lineHeight: '1.3' }}>{s.client_name}</div>
                          {needsWarning && <span style={{ fontSize: '15px' }}>⚠️</span>}
                        </div>
                        <div style={{ display: 'flex', gap: '2px', flexWrap: 'wrap', marginTop: '2px' }}>
                          <select value={s.status} onChange={e => updateStatus(s, e.target.value)}
                            style={{ fontSize: '8px', padding: '1px 2px', borderRadius: '3px', border: '1px solid #ddd', cursor: 'pointer', background: 'white', color: '#444', maxWidth: '72px' }}>
                            {[
                              { value: 'Pencil', label: 'Pencil' },
                              { value: 'Scheduled', label: 'Confirmed' },
                              { value: 'Present', label: 'Present' },
                              { value: 'Absent', label: 'Absent' },
                              { value: 'Cancelled', label: 'No Show' },
                            ].map(st => <option key={st.value} value={st.value}>{st.label}</option>)}
                          </select>
                          {s.payment === 'Unpaid' ? (
                            <button onClick={() => openPayModal(s)} style={{ fontSize: '8px', padding: '1px 4px', borderRadius: '3px', border: 'none', background: '#FCEBEB', color: '#791F1F', cursor: 'pointer', fontWeight: '500' }}>Unpaid</button>
                          ) : (
                            <button onClick={() => s.status === 'Absent' ? null : openPaymentDetails(s)} disabled={s.status === 'Absent'} title={s.status === 'Absent' ? 'Payment moved to credit — cannot reverse' : 'View payment details'}
                              style={{ fontSize: '8px', padding: '1px 4px', borderRadius: '3px', border: 'none', background: '#EAF3DE', color: s.status === 'Absent' ? '#aaa' : '#27500A', cursor: s.status === 'Absent' ? 'not-allowed' : 'pointer' }}>Paid ✓</button>
                          )}
                          <button onClick={async () => {
                            const isMakeup = (s.notes || '').includes('makeup')
                            await fetch('/api/sessions', {
                              method: 'PATCH',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                action: 'update_notes',
                                week_key: selectedWeek.key,
                                rowIndex: s.index,
                                notes: isMakeup ? '' : 'makeup'
                              })
                            })
                            fetchSessions(selectedWeek.key)
                          }} style={{ 
                            fontSize: '8px', padding: '1px 4px', borderRadius: '3px', 
                            border: (s.notes || '').includes('makeup') ? '1px solid #C9B8C4' : '1px solid #ddd', 
                            background: (s.notes || '').includes('makeup') ? '#C9B8C4' : 'white', 
                            color: (s.notes || '').includes('makeup') ? '#4a2d42' : '#999', 
                            cursor: 'pointer', fontWeight: '600'
                          }}>MU</button>
                          <button onClick={() => setRemindModal(s)}
                            style={{ fontSize: '8px', padding: '1px 4px', borderRadius: '3px', border: '1px solid #B5D4F4', background: '#E6F1FB', color: '#0C447C', cursor: 'pointer' }}>💬</button>
                          <button onClick={() => deleteSession(s)} disabled={s.payment === 'Paid'}
                            style={{ fontSize: '8px', padding: '1px 3px', borderRadius: '3px', border: '1px solid #fcc', background: s.payment === 'Paid' ? '#f5f5f5' : '#fff5f5', color: s.payment === 'Paid' ? '#ccc' : '#c00', cursor: s.payment === 'Paid' ? 'not-allowed' : 'pointer' }}>✕</button>
                        </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  function renderMasterGrid(day) {
    const dayMaster = master.filter(s => s.day === day)

    const therapistsByStartTime = ['8:00 AM', '8:15 AM', '8:30 AM', '8:45 AM'].flatMap(startTime =>
      [...new Set(therapistData.filter(t => t.day === day && t.time_start === startTime).map(t => t.name))].sort()
    )
    const oneOffTherapists = [...new Set(dayMaster.map(s => s.therapist))].filter(t => !therapistsByStartTime.includes(t)).sort()
    const therapists = therapistsByStartTime.length > 0
      ? [...therapistsByStartTime, ...oneOffTherapists]
      : [...new Set(therapistData.filter(t => t.day === day).map(t => t.name))].sort()

    const gridStartMins = 8 * 60
    const gridEndMins = therapists.reduce((max, t) => {
      const entry = therapistData.find(x => x.name === t && x.day === day)
      if (!entry) return max
      return Math.max(max, parseTime(entry.time_end))
    }, 18 * 60 + 45)

    const totalMins = gridEndMins - gridStartMins
    const totalRows = Math.ceil(totalMins / 15)
    const timeSlots = []
    for (let i = 0; i <= totalRows; i++) timeSlots.push(formatTime(gridStartMins + i * 15))

    const SPECIALTY_COLORS = {
      OT:   { bg: '#E6F1FB', border: '#B5D4F4', color: '#0C447C' },
      ST:   { bg: '#EAF3DE', border: '#C0DD97', color: '#27500A' },
      PT:   { bg: '#FAEEDA', border: '#FAC775', color: '#633806' },
      SPED: { bg: '#EEEDFE', border: '#CECBF6', color: '#3C3489' },
    }

    if (therapists.length === 0) {
      return <div style={{ padding: '2rem', textAlign: 'center', color: '#999', fontSize: '13px' }}>No therapists scheduled for {day}</div>
    }

    return (
      <div style={{ position: 'relative' }}>
        <div style={{ display: 'flex', minWidth: 'fit-content' }}>
          <div style={{ flexShrink: 0, width: '70px', position: 'sticky', left: 0, zIndex: 10, background: 'white' }}>
            <div style={{ height: '60px', background: '#1D9E75', borderBottom: '2px solid #fcc200', position: 'sticky', top: 0, zIndex: 11 }} />
            {timeSlots.map((slot, i) => (
              <div key={slot} style={{
                height: `${ROW_HEIGHT}px`, display: 'flex', alignItems: 'center', paddingLeft: '8px',
                fontSize: i % 4 === 0 ? '10px' : '9px', color: i % 4 === 0 ? '#999' : '#bbb',
                fontWeight: i % 4 === 0 ? '500' : '400',
                borderBottom: `1px solid ${i % 4 === 0 ? '#e0e0e0' : '#f5f5f5'}`,
                background: i % 4 === 0 ? '#fafafa' : 'white', whiteSpace: 'nowrap', boxSizing: 'border-box'
              }}>{slot}</div>
            ))}
          </div>

          {therapists.map((therapist, therapistIndex) => {
            const therapistEntry = therapistData.find(t => t.name === therapist && t.day === day)
            const specialty = therapistEntry?.specialty || therapistData.find(t => t.name === therapist)?.specialty || 'OT'
            const therapistSessions = dayMaster.filter(s => s.therapist === therapist)
            const prevTherapist = therapists[therapistIndex - 1]
            const prevEntry = prevTherapist ? therapistData.find(t => t.name === prevTherapist && t.day === day) : null
            const isNewGroup = therapistIndex > 0 && therapistEntry?.time_start !== prevEntry?.time_start
            const sc = SPECIALTY_COLORS[specialty] || SPECIALTY_COLORS.OT

            return (
              <div key={therapist} style={{ flexShrink: 0, width: '155px', borderLeft: isNewGroup ? '3px solid #1D9E75' : '1px solid #e0e0e0' }}>
                <div style={{
                  height: '60px', background: '#1D9E75', color: 'white',
                  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                  borderBottom: '2px solid #fcc200', padding: '4px', gap: '3px',
                  position: 'sticky', top: 0, zIndex: 5
                }}>
                  <div style={{ fontSize: '11px', fontWeight: '500', textAlign: 'center' }}>{therapist}</div>
                  <div style={{ fontSize: '10px', opacity: 0.7 }}>{specialty}{therapistEntry?.is_intern ? ' · Intern' : ''}</div>
                </div>

                <div style={{ position: 'relative', height: `${totalRows * ROW_HEIGHT}px` }}>
                  {timeSlots.map((slot, i) => {
                    const slotMins = gridStartMins + i * 15
                    return (
                      <div key={slot} style={{
                        position: 'absolute', top: `${i * ROW_HEIGHT}px`,
                        width: '100%', height: `${ROW_HEIGHT}px`,
                        borderBottom: `${i % 4 === 3 ? '2px solid #ccc' : `1px solid ${i % 4 === 0 ? '#e8e8e8' : '#f5f5f5'}`}`,
                        background: i % 4 === 0 ? '#fafafa' : 'white',
                        boxSizing: 'border-box', cursor: 'pointer'
                      }}
                        onClick={() => {
                          if (masterDragSession) return
                          setAddMasterModal({ therapist, day, time_start: formatTime(slotMins) })
                          setAddMasterForm({ client_name: '', is_new_client: false, session_type: '', time_end: formatTime(slotMins + 60) })
                        }}
                        onContextMenu={e => {
                          e.preventDefault()
                          setBlockModal({ therapist, day, time_start: formatTime(slotMins) })
                          setBlockDuration(60)
                          setBlockType('blocked')
                          setBlockLabel('')
                        }}
                        onDragOver={e => e.preventDefault()}
                        onMouseEnter={e => { e.currentTarget.style.background = 'rgba(29,158,117,0.1)' }}
                        onMouseLeave={e => { e.currentTarget.style.background = i % 4 === 0 ? '#fafafa' : 'white' }}
                        onDrop={async e => {
                          e.preventDefault()
                          if (!masterDragSession) return
                          const newTimeStart = formatTime(slotMins)
                          const duration = parseTime(masterDragSession.time_end) - parseTime(masterDragSession.time_start)
                          const newTimeEnd = formatTime(slotMins + duration)
                          if (newTimeStart === masterDragSession.time_start && therapist === masterDragSession.therapist) return
                          setSavingMaster(true)
                          await fetch('/api/master', {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              index: masterDragSession.index,
                              client_name: masterDragSession.client_name,
                              therapist,
                              day,
                              time_start: newTimeStart,
                              time_end: newTimeEnd,
                              old_client_name: masterDragSession.client_name
                            })
                          })
                          setMasterDragSession(null)
                          fetchMaster()
                          setSavingMaster(false)
                        }}
                      />
                    )
                  })}

                  {blockedSlots.filter(b => b.therapist === therapist && b.day === day && b.type !== 'absent').map((b, bi) => {
                    const bStartMins = parseTime(b.time_start)
                    const bEndMins = parseTime(b.time_end)
                    const topOffset = ((bStartMins - gridStartMins) / 15) * ROW_HEIGHT
                    const height = ((bEndMins - bStartMins) / 15) * ROW_HEIGHT - 2
                    const isAdmin = b.type === 'admin'
                    return (
                      <div key={bi}
                        onClick={() => { if (confirm('Remove this blocked slot?')) {
                          fetch('/api/blocked', {
                            method: 'DELETE',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ rowIndex: b.index })
                          }).then(() => fetch('/api/blocked').then(r => r.json()).then(j => {
                            if (j.success) setBlockedSlots(j.data)
                          }))
                        }}}
                        style={{
                          position: 'absolute', top: `${topOffset + 1}px`, left: '2%', width: '96%',
                          height: `${height}px`, background: isAdmin ? '#d0d0d0' : '#555',
                          borderRadius: '4px', boxSizing: 'border-box', zIndex: 1,
                          display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
                          cursor: 'pointer'
                        }}>
                        {isAdmin && b.label && <div style={{ fontSize: '9px', color: '#444', fontWeight: '500', textAlign: 'center', padding: '0 4px' }}>{b.label}</div>}
                      </div>
                    )
                  })}

                  {therapistSessions.map((s, si) => {
                    const startMins = parseTime(s.time_start)
                    const endMins = parseTime(s.time_end)
                    const topOffset = ((startMins - gridStartMins) / 15) * ROW_HEIGHT
                    const height = Math.max(((endMins - startMins) / 15) * ROW_HEIGHT - 2, ROW_HEIGHT - 2)
                    const sameStart = therapistSessions.filter(x => x.time_start === s.time_start)
                    const stackIndex = sameStart.indexOf(s)
                    const stackCount = sameStart.length
                    const stackedTop = topOffset + 1 + (stackIndex * (height / stackCount))
                    const stackedHeight = Math.max((height / stackCount) - 2, 14)

                    return (
                      <div key={si}
                        draggable
                        onDragStart={() => setMasterDragSession(s)}
                        onDragEnd={() => setMasterDragSession(null)}
                        style={{
                          position: 'absolute',
                          top: `${stackCount > 1 ? stackedTop : topOffset + 1}px`,
                          left: '8%', width: '85%',
                          height: `${stackCount > 1 ? stackedHeight : height}px`,
                          background: sc.bg, border: `1px solid ${sc.border}`,
                          borderRadius: '4px', padding: '3px 5px',
                          overflow: 'hidden', boxSizing: 'border-box', zIndex: 2, cursor: 'grab'
                        }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                          <div style={{ fontSize: '10px', fontWeight: '600', color: sc.color, lineHeight: '1.3', flex: 1 }}>{s.client_name}{s.session_type ? <span style={{ fontSize: '8px', fontWeight: '700', marginLeft: '4px', opacity: 0.75 }}>· {s.session_type}</span> : null}</div>
                          <button onClick={async e => {
                            e.stopPropagation()
                            if (!confirm(`Remove ${s.client_name} from master schedule?`)) return
                            await fetch('/api/master', {
                              method: 'DELETE',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ index: s.index })
                            })
                            fetchMaster()
                          }} style={{
                            fontSize: '8px', padding: '0 2px', borderRadius: '2px',
                            border: 'none', background: 'rgba(0,0,0,0.1)',
                            color: sc.color, cursor: 'pointer', flexShrink: 0, lineHeight: 1
                          }}>✕</button>
                        </div>
                        {height > 30 && (
                          <div style={{ fontSize: '9px', color: sc.color, opacity: 0.7, marginTop: '1px' }}>
                            {String(s.time_start || '').replace(/\s?[AP]M/gi, '')}–{String(s.time_end || '').replace(/\s?[AP]M/gi, '')}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }  

  function renderSimpleDay(day) {
    const daySessions = sessions.filter(s => s.day === day)
    if (daySessions.length === 0) {
      return (
        <div style={{ padding: '1.5rem', textAlign: 'center', color: '#999', fontSize: '13px' }}>
          No sessions for {day}
        </div>
      )
    }

    const therapistsByStartTime = ['8:00 AM', '8:15 AM', '8:30 AM', '8:45 AM'].flatMap(startTime =>
      [...new Set(therapistData.filter(t => t.day === day && t.time_start === startTime).map(t => t.name))].sort()
    )
    const oneOffTherapists = [...new Set(daySessions.map(s => s.therapist))].filter(t => !therapistsByStartTime.includes(t)).sort()
    const therapists = therapistsByStartTime.length > 0
      ? [...therapistsByStartTime, ...oneOffTherapists]
      : [...new Set(daySessions.map(s => s.therapist))].sort()

    return (
      <div style={{ display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '4px' }}>
        {therapists.map(therapist => {
          const therapistEntry = therapistData.find(t => t.name === therapist && t.day === day)
            || therapistData.find(t => t.name === therapist)
          const specialty = therapistEntry?.specialty || ''
          const therapistSessions = daySessions.filter(s => s.therapist === therapist)

          // Group sessions by exact time_start (group sessions share a slot)
          const byTime = {}
          therapistSessions.forEach(s => {
            if (!byTime[s.time_start]) byTime[s.time_start] = []
            byTime[s.time_start].push(s)
          })
          const sortedTimes = Object.keys(byTime).sort((a, b) => parseTime(a) - parseTime(b))

          const isAbsent = (absentTherapists[day] || new Set()).has(therapist)
          return (
            <div key={therapist} style={{ flexShrink: 0, width: '200px' }}>
              <div style={{
                padding: '6px 8px', borderRadius: '8px 8px 0 0',
                background: isAbsent ? '#777' : '#0f4c81', color: 'white',
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px'
              }}>
                <div style={{ fontSize: '12px', fontWeight: '600' }}>
                  {therapist} ({specialty}{therapistEntry?.is_intern ? ' · Intern' : ''})
                </div>
                <button onClick={() => toggleTherapistAbsent(therapist, day)} style={{
                  fontSize: '9px', padding: '1px 8px', borderRadius: '10px', border: 'none',
                  cursor: 'pointer', fontWeight: '500',
                  background: isAbsent ? '#c00' : 'rgba(255,255,255,0.2)', color: 'white'
                }}>{isAbsent ? 'ABSENT' : 'Mark absent'}</button>
              </div>
              <div style={{ border: '1px solid #e0e0e0', borderTop: 'none', borderRadius: '0 0 8px 8px', overflow: 'hidden' }}>
                {sortedTimes.map((time, ti) => {
                  const group = byTime[time]
                  return (
                    <div key={time} style={{ padding: '7px 8px', borderBottom: ti < sortedTimes.length - 1 ? '1px solid #e0e0e0' : 'none' }}>
                      <div style={{ fontSize: '11px', color: '#5d5d5d', marginBottom: '3px' }}>
                        {time}{group.length > 1 ? ` · group (${group.length})` : ''}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                        {group.map(s => {
                          const sc = getSessionColor(s)
                          const isExpanded = simpleExpandedId === s.index
                          return (
                            <div key={s.index}>
                              <div onClick={() => setSimpleExpandedId(isExpanded ? null : s.index)} style={{
                                display: 'flex', alignItems: 'center', gap: '6px',
                                padding: '3px 6px', borderRadius: '4px',
                                background: sc.bg, cursor: 'pointer'
                              }}>
                                <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: sc.border, flexShrink: 0 }} />
                                <span style={{ fontSize: '12px', fontWeight: '500', color: sc.color, flex: 1 }}>{s.client_name}</span>
                                <i style={{ fontSize: '10px', color: sc.color, opacity: 0.6 }}>{isExpanded ? '▾' : '▸'}</i>
                              </div>
                              {isExpanded && (
                                <div style={{ padding: '8px', marginTop: '3px', background: '#f8f9fa', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                  <select value={s.status} onChange={e => updateStatus(s, e.target.value)}
                                    style={{ fontSize: '11px', padding: '5px', borderRadius: '5px', border: '1px solid #ddd' }}>
                                    {[
                                      { value: 'Pencil', label: 'Pencil' },
                                      { value: 'Scheduled', label: 'Confirmed' },
                                      { value: 'Present', label: 'Present' },
                                      { value: 'Absent', label: 'Absent' },
                                      { value: 'Cancelled', label: 'No Show' },
                                    ].map(st => <option key={st.value} value={st.value}>{st.label}</option>)}
                                  </select>
                                  <select value={s.session_type || ''} onChange={async e => {
                                    const t = getTypesForTherapist(s.therapist).find(x => x.value === e.target.value)
                                    const isIntern = therapistData.find(x => x.name === s.therapist)?.is_intern
                                    const amount = isIntern ? (e.target.value === 'OT-IE' ? 800 : 600) : (SESSION_TYPE_RATES[e.target.value] ?? 0)
                                    await fetch('/api/sessions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'update_type', week_key: selectedWeek.key, rowIndex: s.index, session_type: e.target.value, amount }) })
                                    fetchSessions(selectedWeek.key)
                                  }} style={{ fontSize: '11px', padding: '5px', borderRadius: '5px', border: '1px solid #ddd' }}>
                                    {getTypesForTherapist(s.therapist).map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                                  </select>
                                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                    {s.payment === 'Unpaid' ? (
                                      <button onClick={() => openPayModal(s)} style={{ fontSize: '11px', padding: '5px 10px', borderRadius: '5px', border: 'none', background: '#FCEBEB', color: '#791F1F', cursor: 'pointer' }}>Unpaid</button>
                                    ) : (
                                      <button onClick={() => s.status === 'Absent' ? null : openPaymentDetails(s)} disabled={s.status === 'Absent'} title={s.status === 'Absent' ? 'Payment moved to credit — cannot reverse' : 'View payment details'}
                                        style={{ fontSize: '11px', padding: '5px 10px', borderRadius: '5px', border: 'none', background: '#EAF3DE', color: s.status === 'Absent' ? '#aaa' : '#27500A', cursor: s.status === 'Absent' ? 'not-allowed' : 'pointer' }}>Paid ✓</button>
                                    )}
                                    <button onClick={() => setRemindModal(s)} style={{ fontSize: '11px', padding: '5px 10px', borderRadius: '5px', border: '1px solid #B5D4F4', background: '#E6F1FB', color: '#0C447C', cursor: 'pointer' }}>💬</button>
                                    <button onClick={() => deleteSession(s)} disabled={s.payment === 'Paid'}
                                      style={{ fontSize: '11px', padding: '5px 10px', borderRadius: '5px', border: '1px solid #fcc', background: s.payment === 'Paid' ? '#f5f5f5' : '#fff5f5', color: s.payment === 'Paid' ? '#ccc' : '#c00', cursor: s.payment === 'Paid' ? 'not-allowed' : 'pointer' }}>✕</button>
                                  </div>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  // Week dates map
  const weekDatesMap = {}
  if (selectedWeek) {
    const parts = selectedWeek.key.replace('week_', '').split('_')
    const monday = new Date(`${parts[0]}-${parts[1]}-${parts[2]}`)
    DAYS.forEach((day, i) => {
      const d = new Date(monday)
      d.setDate(d.getDate() + i)
      weekDatesMap[day] = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    })
  }

  return (
    <div style={{ padding: '2rem', fontFamily: 'sans-serif' }}>

      {notification && (
        <div style={{ position: 'fixed', top: '1rem', right: '1rem', background: '#0f4c81', color: 'white', padding: '12px 20px', borderRadius: '10px', fontSize: '13px', fontWeight: '500', zIndex: 200 }}>
          ✓ {notification}
        </div>
      )}

      {contextMenu && (
        <div onClick={() => setContextMenu(null)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 200 }}>
          <div onClick={e => e.stopPropagation()} style={{ position: 'fixed', top: contextMenu.y, left: contextMenu.x, background: 'white', borderRadius: '8px', border: '1px solid #e0e0e0', boxShadow: '0 4px 16px rgba(0,0,0,0.12)', zIndex: 201, minWidth: '200px', padding: '6px 0' }}>
            <div style={{ fontSize: '11px', color: '#999', padding: '4px 12px 6px', borderBottom: '1px solid #f0f0f0', marginBottom: '4px' }}>
              {contextMenu.session.client_name} — change type
            </div>
            {getTypesForTherapist(contextMenu.session.therapist).map(t => (
              <button key={t.value} onClick={async () => {
                const isIntern = therapistData.find(x => x.name === contextMenu.session.therapist)?.is_intern
                const specialty = therapistData.find(x => x.name === contextMenu.session.therapist)?.specialty || 'OT'
                const REGULAR_TYPE_BY_SPECIALTY = { OT: 'OT SESSION', ST: 'ST SESSION', PT: 'PT SESSION', SPED: 'SPED SESSION' }
                const amount = isIntern
                  ? (SESSION_TYPE_RATES[t.value] ?? (t.value.includes('IE') ? 800 : 600))
                  : (t.value === 'Cancellation Fee'
                      ? (SESSION_TYPE_RATES[REGULAR_TYPE_BY_SPECIALTY[specialty]] ?? SESSION_TYPE_RATES[t.value] ?? 0)
                      : (SESSION_TYPE_RATES[t.value] ?? 0))
                await fetch('/api/sessions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'update_type', week_key: selectedWeek.key, rowIndex: contextMenu.session.index, session_type: t.value, amount }) })
                setContextMenu(null)
                fetchSessions(selectedWeek.key)
              }} style={{
                display: 'block', width: '100%', textAlign: 'left', padding: '6px 12px', border: 'none',
                fontSize: '12px', color: '#333', cursor: 'pointer',
                fontWeight: contextMenu.session.session_type === t.value ? '600' : '400',
                background: contextMenu.session.session_type === t.value ? '#f0f0f0' : 'none'
              }}>{t.label}</button>
            ))}
          </div>
        </div>
      )}

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ color: '#0f4c81', margin: '0 0 4px' }}>Schedule</h1>
          {selectedWeek && <p style={{ margin: 0, fontSize: '13px', color: '#999' }}>{selectedWeek.label}</p>}
          <span style={{ fontSize: '11px', color: '#999' }}>Right-click any session to change its type</span>
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <input placeholder="Search client..." value={search} onChange={e => setSearch(e.target.value)}
            style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #ddd', fontSize: '13px', width: '180px' }} />
          <select value={selectedWeek?.key || ''} onChange={e => { const w = weeks.find(x => x.key === e.target.value); if (w) switchWeek(w) }}
            style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid #ddd', fontSize: '13px', cursor: 'pointer' }}>
            {weeks.map(w => <option key={w.key} value={w.key}>{w.label}</option>)}
          </select>
          <button onClick={() => setAddModal(true)} style={{ padding: '7px 14px', borderRadius: '6px', border: 'none', background: '#1D9E75', color: 'white', cursor: 'pointer', fontWeight: '500', fontSize: '12px', display: 'inline-flex', alignItems: 'center', lineHeight: '1' }}>+ Add one-off session</button>
          <button onClick={async () => {
            const res = await fetch('/api/weeks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'generate_next' }) })
            const json = await res.json()
            if (json.success && json.created?.length > 0) {
              setNotification(`Generated ${json.created.length} new week${json.created.length !== 1 ? 's' : ''}`)
              setTimeout(() => setNotification(null), 4000)
              const weeksRes = await fetch('/api/weeks')
              const weeksJson = await weeksRes.json()
              if (weeksJson.success) setWeeks(weeksJson.data)
            }
          }} style={{ padding: '7px 14px', borderRadius: '6px', border: '1px solid #0f4c81', background: '#E6F1FB', color: '#0f4c81', cursor: 'pointer', fontWeight: '500', fontSize: '12px', display: 'inline-flex', alignItems: 'center', lineHeight: '1' }}>
            + Generate next week
          </button>
            <button onClick={openArchiveModal} style={{ padding: '7px 14px', borderRadius: '6px', border: '1px solid #999', background: 'white', color: '#666', cursor: 'pointer', fontWeight: '500', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '6px', lineHeight: '1' }}>
            <span style={{ fontSize: '13px' }}>📦</span> Archive old weeks
          </button>
          <button onClick={openRecalcPreview} style={{ padding: '7px 14px', borderRadius: '6px', border: '1px solid #999', background: 'white', color: '#666', cursor: 'pointer', fontWeight: '500', fontSize: '12px' }}>
            Recalculate outstanding
          </button>
        </div>
      </div>

      {/* View toggle */}
      <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: '4px', padding: '4px', background: '#f0f0f0', borderRadius: '10px', width: 'fit-content' }}>
            {[{ key: 'master', label: 'Master Template' }, { key: 'week', label: 'This Week' }, { key: 'simple', label: 'Simple View' }].map(v => (
              <button key={v.key} onClick={() => { setViewMode(v.key); if (v.key === 'master') fetchMaster() }} style={{
              padding: '8px 20px', borderRadius: '8px', border: 'none', cursor: 'pointer',
              fontSize: '13px', fontWeight: '500',
              background: viewMode === v.key ? 'white' : 'transparent',
              color: viewMode === v.key ? '#0f4c81' : '#666',
              boxShadow: viewMode === v.key ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
            }}>{v.label}</button>
          ))}
        </div>
        {viewMode === 'master' && (
          <button onClick={() => setFreeSlotsModal(true)} style={{
            padding: '9px 18px', borderRadius: '8px', border: '1px solid #1D9E75',
            background: '#EAF3DE', color: '#1D9E75', cursor: 'pointer', fontSize: '13px', fontWeight: '500'
          }}>🔍 Available slots</button>
        )}
      </div>

      {freeSlotsModal && (() => {
        const freeSlots = computeFreeSlots(freeSlotsSpecialty, master, blockedSlots, therapistData)
        const byTherapist = {}
        freeSlots.forEach(s => {
          if (!byTherapist[s.therapist]) byTherapist[s.therapist] = []
          byTherapist[s.therapist].push(s)
        })
        const therapistNames = Object.keys(byTherapist).sort()

        return (
          <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '480px', maxWidth: '90vw', maxHeight: '85vh', overflowY: 'auto' }}>
              <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>🔍 Available slots</h3>
              <p style={{ margin: '0 0 1rem', fontSize: '12px', color: '#999' }}>Recurring open slots in the Master Template (1+ hour gaps)</p>

              <div style={{ marginBottom: '1.25rem' }}>
                <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '6px' }}>Specialty</label>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {['ALL', 'OT', 'ST', 'PT', 'SPED'].map(s => (
                    <button key={s} onClick={() => setFreeSlotsSpecialty(s)} style={{
                      padding: '7px 16px', borderRadius: '20px', cursor: 'pointer', fontSize: '13px',
                      border: freeSlotsSpecialty === s ? '2px solid #1D9E75' : '1px solid #ddd',
                      background: freeSlotsSpecialty === s ? '#EAF3DE' : 'white',
                      color: freeSlotsSpecialty === s ? '#1D9E75' : '#666',
                      fontWeight: freeSlotsSpecialty === s ? '500' : '400'
                    }}>{s === 'ALL' ? 'All' : s}</button>
                  ))}
                </div>
              </div>

              {therapistNames.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '2rem', color: '#999', fontSize: '13px' }}>
                  No open 1+ hour slots found for this specialty.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {therapistNames.map(therapist => (
                    <div key={therapist} style={{ background: '#f8f9fa', borderRadius: '8px', padding: '10px 14px', border: '1px solid #e0e0e0' }}>
                      <div style={{ fontSize: '13px', fontWeight: '600', color: '#0f4c81', marginBottom: '6px' }}>{therapist}</div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {byTherapist[therapist].map((s, i) => (
                          <div key={i} style={{ fontSize: '12px', color: '#444', display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span style={{ minWidth: '70px', fontWeight: '500' }}>{s.day}</span>
                            <span>{s.start} – {s.end}</span>
                            {s.isOpen && (
                              <span style={{ fontSize: '10px', padding: '1px 7px', borderRadius: '8px', background: '#085041', color: 'white' }}>OPEN FOR DECKING</span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1.5rem' }}>
                <button onClick={() => setFreeSlotsModal(false)} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Close</button>
              </div>
            </div>
          </div>
        )
      })()}

      {editMessageModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '1.5rem', width: '480px', maxWidth: '100%' }}>
            <h3 style={{ margin: '0 0 0.25rem', color: '#0f4c81', fontSize: '15px' }}>{editMessageModal.title}</h3>
            <p style={{ margin: '0 0 12px', fontSize: '12px', color: '#999' }}>Edit the message below before creating the drafts.</p>
            <textarea
              value={editMessageModal.message}
              onChange={e => setEditMessageModal(prev => ({ ...prev, message: e.target.value }))}
              rows={6}
              autoFocus
              style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box', resize: 'vertical', lineHeight: '1.6', marginBottom: '1rem' }}
            />
            {editMessageModal.allowPicture && (
              <div style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                {editMessageModal.pictureFile ? (
                  <>
                    <img src={editMessageModal.picturePreview} alt="Picture to attach" style={{ width: '64px', height: '64px', objectFit: 'cover', borderRadius: '6px', border: '1px solid #e0e0e0' }} />
                    <span style={{ fontSize: '12px', color: '#555', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{editMessageModal.pictureFile.name}</span>
                    <button onClick={() => setEditMessageModal(prev => ({ ...prev, pictureFile: null, picturePreview: null }))} style={{ padding: '4px 10px', borderRadius: '6px', border: '1px solid #ddd', background: 'white', cursor: 'pointer', fontSize: '12px' }}>Remove</button>
                  </>
                ) : (
                  <label style={{ padding: '6px 12px', borderRadius: '6px', border: '1px dashed #0f4c81', color: '#0f4c81', cursor: 'pointer', fontSize: '12px', fontWeight: '500' }}>
                    📎 Attach picture (optional)
                    <input type="file" accept="image/jpeg,image/png,image/webp" style={{ display: 'none' }}
                      onChange={e => {
                        const file = e.target.files?.[0]
                        if (file) setEditMessageModal(prev => ({ ...prev, pictureFile: file, picturePreview: URL.createObjectURL(file) }))
                      }} />
                  </label>
                )}
              </div>
            )}
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => setEditMessageModal(null)} disabled={editMessageModal.uploading} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button disabled={editMessageModal.uploading} onClick={async () => {
                const { message, onConfirm, pictureFile } = editMessageModal
                let imageUrl = ''
                if (pictureFile) {
                  setEditMessageModal(prev => ({ ...prev, uploading: true }))
                  try {
                    imageUrl = await uploadPicture(pictureFile)
                  } catch (err) {
                    setEditMessageModal(prev => ({ ...prev, uploading: false }))
                    return alert(`Couldn't upload the picture: ${err.message}\n\nNo drafts were created. Try again, or remove the picture.`)
                  }
                }
                setEditMessageModal(null)
                await onConfirm(message, imageUrl)
              }} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer', fontWeight: '500', opacity: editMessageModal.uploading ? 0.6 : 1 }}>{editMessageModal.uploading ? 'Uploading picture…' : 'Send drafts'}</button>
            </div>
          </div>
        </div>
      )}

      {blockModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '380px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>Mark slot</h3>
            <p style={{ margin: '0 0 1.25rem', fontSize: '13px', color: '#999' }}>{blockModal.therapist} · {blockModal.day} · {blockModal.time_start}</p>
            <div style={{ marginBottom: '1rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '8px' }}>Type</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {[
                  { value: 'blocked', label: 'Blocked', sub: 'Therapist not taking a client', color: '#444' },
                  { value: 'admin', label: 'Admin / Other', sub: 'Meeting, duties, etc — add a label', color: '#666' },
                  { value: 'open', label: 'Open for decking', sub: 'Available for new client', color: '#085041' },
                ].map(opt => (
                  <button key={opt.value} onClick={() => { setBlockType(opt.value); setBlockLabel('') }} style={{
                    padding: '10px 14px', borderRadius: '8px', cursor: 'pointer', textAlign: 'left',
                    border: blockType === opt.value ? `2px solid ${opt.color}` : '1px solid #ddd',
                    background: blockType === opt.value ? (opt.value === 'open' ? '#E1F5EE' : opt.value === 'admin' ? '#f5f5f5' : '#eee') : 'white',
                  }}>
                    <div style={{ fontSize: '13px', fontWeight: '500', color: opt.color }}>{opt.label}</div>
                    <div style={{ fontSize: '11px', color: '#aaa', marginTop: '2px' }}>{opt.sub}</div>
                  </button>
                ))}
              </div>
            </div>
            {blockType === 'admin' && (
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Label</label>
                <input value={blockLabel} onChange={e => setBlockLabel(e.target.value)}
                  placeholder="e.g. Admin Duties, Team Meeting..."
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
              </div>
            )}
            {blockType === 'open' && (
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Note <span style={{ color: '#aaa', fontWeight: '400' }}>(optional)</span></label>
                <input value={blockLabel} onChange={e => setBlockLabel(e.target.value)}
                  placeholder="e.g. CBT only, Morning slot..."
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
              </div>
            )}
            <div style={{ marginBottom: '1rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '8px' }}>Duration</label>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {[30, 60, 90, 120, 150, 180, 210, 240].map(mins => (
                  <button key={mins} onClick={() => setBlockDuration(mins)} style={{
                    padding: '6px 12px', borderRadius: '20px', cursor: 'pointer', fontSize: '12px',
                    border: blockDuration === mins ? '2px solid #0f4c81' : '1px solid #ddd',
                    background: blockDuration === mins ? '#E6F1FB' : 'white',
                    color: blockDuration === mins ? '#0f4c81' : '#666',
                    fontWeight: blockDuration === mins ? '500' : '400'
                  }}>{mins === 30 ? '30 min' : mins === 60 ? '1 hr' : mins === 90 ? '1.5 hr' : `${mins/60} hr`}</button>
                ))}
              </div>
            </div>
            <div style={{ background: '#f8f9fa', borderRadius: '8px', padding: '10px 12px', marginBottom: '1.25rem', fontSize: '13px', color: '#666' }}>
              {blockModal.time_start} – {formatTime(parseTime(blockModal.time_start) + blockDuration)}
            </div>
            <div style={{ display: 'flex', gap: '10px' }}>
              <button onClick={() => { setBlockModal(null); setBlockType('blocked'); setBlockLabel('') }}
                style={{ flex: 1, padding: '8px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={addBlock} disabled={savingBlock} style={{ flex: 2, padding: '8px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer', fontWeight: '500' }}>
                {savingBlock ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {archiveModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '480px', maxWidth: '100%', maxHeight: '85vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>Archive old weeks</h3>
            <p style={{ margin: '0 0 1.25rem', fontSize: '13px', color: '#999' }}>
              Weeks older than 18 months, copied to a separate Archive spreadsheet and removed from here to keep this file fast.
            </p>

            {archiveChecking ? (
              <div style={{ textAlign: 'center', padding: '2rem', color: '#999' }}>Checking...</div>
            ) : archiveWeeks.length === 0 && archiveResults.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '2rem', color: '#1D9E75', background: '#EAF3DE', borderRadius: '10px' }}>
                Nothing to archive right now — no weeks older than 18 months.
              </div>
            ) : (
              <>
                {archiveWeeks.length > 0 && (
                  <div style={{ marginBottom: '1rem', fontSize: '13px', color: '#666' }}>
                    <strong>{archiveWeeks.length}</strong> week{archiveWeeks.length !== 1 ? 's' : ''} ready to archive.
                  </div>
                )}

                {archiveProgress && (
                  <div style={{ marginBottom: '1rem', padding: '10px 12px', background: '#E6F1FB', borderRadius: '8px', fontSize: '13px', color: '#0C447C' }}>
                    Archiving {archiveProgress.current} of {archiveProgress.total} — {archiveProgress.currentWeek}...
                  </div>
                )}

                {archiveResults.length > 0 && (
                  <div style={{ marginBottom: '1rem', display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '200px', overflowY: 'auto' }}>
                    {archiveResults.map((r, i) => (
                      <div key={i} style={{ fontSize: '12px', padding: '5px 10px', borderRadius: '6px', background: r.success ? '#EAF3DE' : '#FCEBEB', color: r.success ? '#27500A' : '#791F1F' }}>
                        {r.success ? '✓' : '✕'} {r.week}{r.error ? ` — ${r.error}` : ''}
                      </div>
                    ))}
                  </div>
                )}

                {archiveWeeks.length > 0 && (
                  <button onClick={runArchive} disabled={!!archiveProgress} style={{
                    width: '100%', padding: '10px', borderRadius: '8px', border: 'none',
                    background: '#0f4c81', color: 'white', cursor: archiveProgress ? 'not-allowed' : 'pointer',
                    fontWeight: '500', opacity: archiveProgress ? 0.6 : 1, marginBottom: '10px'
                  }}>
                    {archiveProgress ? 'Archiving...' : `Archive ${archiveWeeks.length} week${archiveWeeks.length !== 1 ? 's' : ''}`}
                  </button>
                )}
              </>
            )}

            <button onClick={() => setArchiveModal(false)} disabled={!!archiveProgress} style={{
              width: '100%', padding: '9px', borderRadius: '8px', border: '1px solid #ddd', background: 'white',
              color: '#666', cursor: archiveProgress ? 'not-allowed' : 'pointer'
            }}>Close</button>
          </div>
        </div>
      )}

      {viewMode === 'master' && (
        <div style={{ marginBottom: '1rem', padding: '10px 16px', background: '#FAEEDA', border: '1px solid #EF9F27', borderRadius: '8px', fontSize: '13px', color: '#633806' }}>
          ⚠️ You are viewing the Master Template. Changes here only affect future generated weeks — not the current week.
        </div>
      )}

      {/* Modals */}
      {paymentDetailsModal && (
        <div onClick={() => setPaymentDetailsModal(null)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '380px', maxWidth: '100%' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>Payment details</h3>
            <p style={{ margin: '0 0 1.25rem', fontSize: '13px', color: '#999' }}>{paymentDetailsModal.client_name}</p>

            {paymentDetailsLoading ? (
              <div style={{ textAlign: 'center', padding: '1.5rem', color: '#999' }}>Loading...</div>
            ) : !paymentDetails ? (
              <div style={{ textAlign: 'center', padding: '1.5rem', color: '#999', fontSize: '13px' }}>No payment record found.</div>
            ) : (
              <div style={{ background: '#f8f9fa', borderRadius: '8px', padding: '12px 14px', marginBottom: '1.25rem', display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                <div><span style={{ color: '#999' }}>Date paid:</span> <strong>{paymentDetails.date || '—'}</strong></div>
                <div><span style={{ color: '#999' }}>MOP:</span> <strong>{paymentDetails.mop || '—'}</strong></div>
                {paymentDetails.reference && <div><span style={{ color: '#999' }}>Reference:</span> <strong>{paymentDetails.reference}</strong></div>}
                <div>
                  <span style={{ color: '#999' }}>Paid when:</span>{' '}
                  <strong style={{ color: paymentDetails.payment_timeliness === 'late' ? '#E69138' : '#27500A' }}>
                    {paymentDetails.payment_timeliness === 'late' ? `Late${paymentDetails.actual_payment_date ? ` (${paymentDetails.actual_payment_date})` : ''}` : 'On time'}
                  </strong>
                </div>
                {paymentDetails.comments && <div><span style={{ color: '#999' }}>Notes:</span> <strong>{paymentDetails.comments}</strong></div>}
              </div>
            )}

            <div style={{ marginBottom: '1.25rem', padding: '10px 12px', background: '#FAEEDA', border: '1px solid #EF9F27', borderRadius: '8px', fontSize: '12px', color: '#633806' }}>
              ⚠️ Reversing this payment will mark the session Unpaid again and remove this payment record. This cannot be undone.
            </div>

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => setPaymentDetailsModal(null)} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Close</button>
              <button onClick={() => reversePayment(paymentDetailsModal)} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#E24B4A', color: 'white', cursor: 'pointer', fontWeight: '500' }}>Reverse payment</button>
            </div>
          </div>
        </div>
      )}

      {absentConfirm && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '400px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>Session already paid</h3>
            <p style={{ margin: '0 0 0.5rem', fontSize: '14px' }}>This session for <strong>{absentConfirm.client_name}</strong> was already paid (₱{Number(absentConfirm.amount || 0).toLocaleString()}).</p>
            <p style={{ margin: '0 0 1.5rem', fontSize: '13px', color: '#666' }}>Payment will be moved to their credit balance automatically.</p>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => setAbsentConfirm(null)} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={confirmAbsent} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#E24B4A', color: 'white', cursor: 'pointer', fontWeight: '500' }}>Mark absent + credit payment</button>
            </div>
          </div>
        </div>
      )}

      {payModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '420px', maxWidth: '90vw', maxHeight: '90vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 1rem', color: '#0f4c81' }}>Record payment</h3>
            <div style={{ background: '#f8f9fa', borderRadius: '8px', padding: '10px 12px', marginBottom: '1rem' }}>
              <div style={{ fontWeight: '500', color: '#0f4c81' }}>{payModal.client_name}</div>
              <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>{payModal.therapist} · {payModal.day} {payModal.time_start}–{payModal.time_end}</div>
              {clientCredit > 0 && <div style={{ marginTop: '6px', fontSize: '12px', color: '#27500A', background: '#EAF3DE', padding: '4px 8px', borderRadius: '6px', display: 'inline-block' }}>💳 Credit: ₱{clientCredit.toLocaleString()}</div>}
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Session type</label>
              <select value={payForm.session_type} onChange={e => { const t = sessionTypes.find(x => x.value === e.target.value); setPayForm({ ...payForm, session_type: e.target.value, amount: t?.amount || 0, split_cash: t?.amount || 0, use_credit: false, split: false }) }}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px' }}>
                {sessionTypes.map(t => <option key={t.value} value={t.value}>{t.label}{t.amount > 0 ? ` — ₱${t.amount.toLocaleString()}` : ' — custom amount'}</option>)}
              </select>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Amount (₱) {isCustomAmount && <span style={{ color: '#E24B4A', fontWeight: '500' }}>— enter manually</span>}</label>
              <input type="number" value={payForm.amount} onChange={e => setPayForm({ ...payForm, amount: Number(e.target.value), split_cash: Number(e.target.value) })} readOnly={!isCustomAmount}
                style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: isCustomAmount ? '2px solid #fcc200' : '1px solid #ddd', fontSize: '16px', fontWeight: '500', boxSizing: 'border-box', background: isCustomAmount ? 'white' : '#f8f9fa' }} />
            </div>
            {payForm.session_type === 'Custom Amount' && (
              <div style={{ marginBottom: '12px' }}>
                <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Notes <span style={{ color: '#E24B4A' }}>*</span></label>
                <input value={payForm.custom_notes || ''} onChange={e => setPayForm({ ...payForm, custom_notes: e.target.value })} placeholder="Specify session type or reason..."
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: !payForm.custom_notes ? '2px solid #EF9F27' : '1px solid #97C459', fontSize: '14px', boxSizing: 'border-box' }} />
              </div>
            )}
            {clientCredit > 0 && (
              <div style={{ marginBottom: '12px', padding: '10px 12px', background: '#EAF3DE', borderRadius: '8px', border: '1px solid #97C459' }}>
                <div style={{ fontSize: '12px', fontWeight: '500', color: '#27500A', marginBottom: '4px' }}>Client has ₱{clientCredit.toLocaleString()} credit</div>
                {(creditNotes.date || creditNotes.mop || creditNotes.reference || creditNotes.comments) && (
                  <div style={{ fontSize: '11px', color: '#27500A', marginBottom: '8px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    {creditNotes.date && <span>📅 {creditNotes.date}</span>}
                    {creditNotes.mop && <span>💳 {creditNotes.mop}{creditNotes.reference ? ` · ${creditNotes.reference}` : ''}</span>}
                    {creditNotes.comments && <span>📝 {creditNotes.comments}</span>}
                  </div>
                )}
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {[
                    ...(clientCredit >= payForm.amount ? [{ key: 'full', label: 'Use full credit', active: payForm.use_credit && !payForm.split }] : []),
                    { key: 'split', label: 'Split payment', active: payForm.split },
                    { key: 'normal', label: 'Pay normally', active: !payForm.use_credit && !payForm.split },
                  ].map(opt => (
                    <button key={opt.key} onClick={() => {
                      if (opt.key === 'full') setPayForm({ ...payForm, use_credit: true, split: false, mop: 'Credit' })
                      else if (opt.key === 'split') setPayForm({ ...payForm, split: true, use_credit: false, split_credit: Math.min(clientCredit, payForm.amount), split_cash: Math.max(0, payForm.amount - clientCredit) })
                      else setPayForm({ ...payForm, use_credit: false, split: false })
                    }} style={{ padding: '6px 12px', borderRadius: '20px', cursor: 'pointer', fontSize: '12px', border: 'none', background: opt.active ? '#27500A' : 'white', color: opt.active ? 'white' : '#27500A', fontWeight: '500' }}>{opt.label}</button>
                  ))}
                </div>
                {payForm.split && (
                  <div style={{ marginTop: '10px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                    <div>
                      <label style={{ fontSize: '11px', color: '#666', display: 'block', marginBottom: '3px' }}>Credit amount</label>
                      <input type="number" value={payForm.split_credit} onChange={e => setPayForm({ ...payForm, split_credit: Number(e.target.value), split_cash: Math.max(0, payForm.amount - Number(e.target.value)) })} style={{ width: '100%', padding: '6px', borderRadius: '6px', border: '1px solid #97C459', fontSize: '13px', boxSizing: 'border-box' }} />
                    </div>
                    <div>
                      <label style={{ fontSize: '11px', color: '#666', display: 'block', marginBottom: '3px' }}>Cash amount</label>
                      <input type="number" value={payForm.split_cash} onChange={e => setPayForm({ ...payForm, split_cash: Number(e.target.value), split_credit: Math.max(0, payForm.amount - Number(e.target.value)) })} style={{ width: '100%', padding: '6px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '13px', boxSizing: 'border-box' }} />
                    </div>
                  </div>
                )}
              </div>
            )}
            {!payForm.use_credit && (
              <div style={{ marginBottom: '1.25rem' }}>
                <PaymentScreenshotReader onExtract={({ amount, reference, mop }) => {
                  const newMop = ['BDO', 'Union Bank', 'Cash'].includes(mop) ? mop : payForm.mop
                  setPayForm(prev => ({ ...prev, amount: amount || prev.amount, reference: reference || prev.reference, mop: newMop, split_cash: amount || prev.split_cash }))
                }} />
                <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '6px' }}>Mode of payment</label>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {MOP_OPTIONS.map(mop => (
                    <button key={mop} onClick={() => setPayForm({ ...payForm, mop, reference: '' })} style={{ padding: '7px 16px', borderRadius: '20px', cursor: 'pointer', fontSize: '13px', border: payForm.mop === mop ? '2px solid #0f4c81' : '1px solid #ddd', background: payForm.mop === mop ? '#E6F1FB' : 'white', color: payForm.mop === mop ? '#0f4c81' : '#666', fontWeight: payForm.mop === mop ? '500' : '400' }}>{mop}</button>
                  ))}
                </div>
                {(payForm.mop === 'BDO' || payForm.mop === 'Union Bank') && !payForm.use_credit && (
                  <div style={{ marginTop: '8px' }}>
                    <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Reference number <span style={{ color: '#E24B4A' }}>*</span></label>
                    <input value={payForm.reference || ''} onChange={e => setPayForm({ ...payForm, reference: e.target.value })} placeholder="Enter reference number..."
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: !payForm.reference ? '2px solid #EF9F27' : '1px solid #97C459', fontSize: '14px', boxSizing: 'border-box' }} />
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
              <span style={{ color: '#27500A', fontWeight: '500' }}>Total</span>
              <span style={{ color: '#27500A', fontWeight: '700', fontSize: '18px' }}>₱{Number(payForm.amount || 0).toLocaleString()}</span>
            </div>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => setPayModal(null)} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={confirmPayment} disabled={saving || !payForm.amount || ((payForm.mop === 'BDO' || payForm.mop === 'Union Bank') && !payForm.use_credit && !payForm.reference) || (payForm.session_type === 'Custom Amount' && !payForm.custom_notes) || payForm.payment_timeliness === null || (payForm.payment_timeliness === 'late' && !payForm.actual_payment_date)}
                style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#1D9E75', color: 'white', cursor: 'pointer', fontWeight: '500', opacity: (saving || !payForm.amount || ((payForm.mop === 'BDO' || payForm.mop === 'Union Bank') && !payForm.use_credit && !payForm.reference) || (payForm.session_type === 'Custom Amount' && !payForm.custom_notes) || payForm.payment_timeliness === null || (payForm.payment_timeliness === 'late' && !payForm.actual_payment_date)) ? 0.5 : 1 }}>
                {saving ? 'Saving...' : `Confirm ₱${Number(payForm.amount || 0).toLocaleString()}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {remindModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '400px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>Send reminder</h3>
            <div style={{ fontSize: '13px', color: '#666', marginBottom: '1.5rem' }}>{remindModal.client_name} · {remindModal.date} · {remindModal.time_start}</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '1.5rem' }}>
              {[
                { type: 'session_reminder', label: '📌 Session Reminder (Tomorrow)' },
                { type: 'ie_reminder', label: '📅 IE Appointment Reminder' },
                { type: 'outstanding', label: '💳 Outstanding Balance Reminder' },
                { type: 'makeup', label: '🔄 Re-Schedule / Make-Up Request' },
                { type: 'late_cancellation', label: '🚫 No Show Message' },
              ].map(opt => (
                <button key={opt.type} onClick={async () => {
                  setRemindSending(true)
                  const client = clients.find(c => c.name === remindModal.client_name)
                  const psid = client?.psid || ''
                  const outstanding = Number(client?.outstanding_balance || 0)
                  let message = ''
                  if (opt.type === 'session_reminder') {
                    if (['Absent', 'Cancelled'].includes(remindModal.status) && !confirm(`${remindModal.client_name} is already marked ${remindModal.status} for this session. Create a session reminder anyway?`)) {
                      setRemindSending(false)
                      return
                    }
                    message = `Good day!\n\n*This is a friendly reminder that you have a scheduled session tomorrow.* 😊 Kindly react to this message to *confirm* your attendance.\n\nFor _cancellations/rescheduling, please inform us before 5PM today_ so we can properly coordinate with your therapist and avoid a late cancellation/no-show fee.\n\nPlease don't forget — carer(s) accompanying a child _must sign the attendance sheet at the reception desk_ upon arrival.\n\nWe look forward to see you! 💙`
                  } else if (opt.type === 'ie_reminder') {
                    message = `Good day po! Confirming your attendance lang po and sharing a few friendly reminders for your initial evaluation on ${remindModal.date} at ${remindModal.time_start}:\n\n1. Only your child will be allowed inside the therapy area; only 1 parent may join if needed and requested by the therapist.\n2. Interview may be via Viber call as needed, coordinated with the Therapist.\n3. Bring ID — building enforces NO ID NO ENTRY.\n4. Only 1 parent/caregiver to bring/fetch child; other companions not allowed entry.\n5. Staying in the reception area is discouraged to prevent crowding. If there's a reason to stay, only 1 parent is allowed there, and please do not wait in the hallway.\n6. Please arrive 10 mins before session ends for feedback.\n7. Cashless payment encouraged; we kindly ask for exact amounts for cash payment if possible.\n8. Parking is NOT for everyone. Please plan ahead.\n9. Please be courteous to building security/staff. We reserve the right to refuse service for those who don't follow protocols.\n\nThank you!`
                  } else if (opt.type === 'outstanding') message = `Hello po! This is a gentle reminder to settle your outstanding balance for ${remindModal.date} session(s). Thank you!`
                  else if (opt.type === 'makeup') message = `Hello po! Pwede po ba si ${remindModal.client_name} for make up on **DATE & TIME** with T. **THERAPIST**. Please confirm as soon as possible.`
                  else if (opt.type === 'late_cancellation') message = `Good day! We'd like to inform you that a no show fee (same as session rate) will be charged, as the cancellation was made on the same day and in accordance with our attendance policy.\n\nThis fee is to account for the time already allotted by your consultant/therapist for your child's session.\n\nPlease note that this may be waived should a *valid medical certificate or other accepted proof* (as indicated in our policy) be presented. 😁\n\nThank you for your understanding! 🙏`
                  await fetch('/api/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'create_draft', client_name: remindModal.client_name, psid, type: opt.type, message }) })
                  setRemindModal(null)
                  setRemindSending(false)
                  alert(`Draft created! Go to Messages page to review and send.`)
                }} disabled={remindSending} style={{ padding: '12px 16px', borderRadius: '8px', border: '1px solid #e0e0e0', background: '#f8f9fa', color: '#333', cursor: 'pointer', fontSize: '13px', textAlign: 'left', fontWeight: '500' }}>{opt.label}</button>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button onClick={() => setRemindModal(null)} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {addModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '400px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 1rem', color: '#0f4c81' }}>Add one-off session</h3>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Client name</label>
              <input value={addForm.client_name} onChange={e => setAddForm({ ...addForm, client_name: e.target.value })} list="client-list" placeholder="Type name or select existing..."
                style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
              <datalist id="client-list">{clients.map(c => <option key={c.id} value={c.name} />)}</datalist>
              <div style={{ fontSize: '11px', color: '#aaa', marginTop: '4px' }}>Can type a new name for walk-in / IE clients</div>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Day</label>
              <select value={addForm.day} onChange={e => setAddForm({ ...addForm, day: e.target.value, therapist: '' })}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px' }}>
                <option value="">Select day...</option>
                {DAYS.map(d => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Therapist</label>
              <select value={addForm.therapist} onChange={e => setAddForm({ ...addForm, therapist: e.target.value })} disabled={!addForm.day}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', opacity: !addForm.day ? 0.5 : 1 }}>
                <option value="">Select therapist...</option>
                {[...new Set(therapistData.map(t => t.name))].sort().map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '1.5rem' }}>
              {['time_start', 'time_end'].map(key => {
                const allSlots = []
                for (let i = 0; i <= (18 * 60 + 45 - 8 * 60) / 15; i++) allSlots.push(formatTime(8 * 60 + i * 15))
                return (
                  <div key={key}>
                    <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>{key === 'time_start' ? 'Start' : 'End'}</label>
                    <select value={addForm[key]} onChange={e => setAddForm({ ...addForm, [key]: e.target.value })}
                      style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '13px' }}>
                      <option value="">Select...</option>
                      {allSlots.map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                )
              })}
            </div>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setAddModal(false); setAddForm({ client_name: '', therapist: '', day: '', time_start: '', time_end: '' }) }}
                style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={addOneOff} disabled={saving} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer', fontWeight: '500' }}>
                {saving ? 'Adding...' : 'Add session'}
              </button>
            </div>
          </div>
        </div>
      )}

      {recalcModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '560px', maxWidth: '100%', maxHeight: '85vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81' }}>Recalculate outstanding balances</h3>
            <p style={{ margin: '0 0 1.25rem', fontSize: '13px', color: '#999' }}>
              Recomputes each client's outstanding balance from actual unpaid sessions and document fees, excluding written-off sessions. Only clients whose number would change are shown below.
            </p>

            {recalcLoading ? (
              <div style={{ textAlign: 'center', padding: '2rem', color: '#999' }}>Checking...</div>
            ) : !recalcPreview || recalcPreview.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '2rem', color: '#1D9E75', background: '#EAF3DE', borderRadius: '10px' }}>
                Everything already matches — nothing to update.
              </div>
            ) : (
              <>
                <div style={{ maxHeight: '340px', overflowY: 'auto', marginBottom: '1rem', border: '1px solid #eee', borderRadius: '8px' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                    <thead>
                      <tr style={{ background: '#f8f9fa', position: 'sticky', top: 0 }}>
                        <th style={{ padding: '8px 10px', textAlign: 'left' }}>Client</th>
                        <th style={{ padding: '8px 10px', textAlign: 'right' }}>Current</th>
                        <th style={{ padding: '8px 10px', textAlign: 'right' }}>Correct</th>
                        <th style={{ padding: '8px 10px', textAlign: 'right' }}>Change</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recalcPreview.map((p, i) => (
                        <tr key={i} style={{ borderTop: '1px solid #f0f0f0' }}>
                          <td style={{ padding: '6px 10px' }}>{p.name}</td>
                          <td style={{ padding: '6px 10px', textAlign: 'right' }}>₱{p.current.toLocaleString()}</td>
                          <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: '600', color: '#0f4c81' }}>₱{p.correct.toLocaleString()}</td>
                          <td style={{ padding: '6px 10px', textAlign: 'right', color: p.diff < 0 ? '#27500A' : '#791F1F' }}>{p.diff > 0 ? '+' : ''}₱{p.diff.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                  <button onClick={() => setRecalcModal(false)} disabled={recalcApplying} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', background: 'white', cursor: 'pointer' }}>Cancel</button>
                  <button onClick={applyRecalc} disabled={recalcApplying} style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer', fontWeight: '500', opacity: recalcApplying ? 0.6 : 1 }}>
                    {recalcApplying ? 'Applying...' : `Apply ${recalcPreview.length} change(s)`}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Search results */}
      {search && searchedSessions ? (
        <div>
          <p style={{ fontSize: '13px', color: '#999', marginBottom: '12px' }}>{searchedSessions.length} result{searchedSessions.length !== 1 ? 's' : ''} for "{search}"</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {searchedSessions.map((s, i) => {
              const sc = getSessionColor(s)
              return (
                <div key={i} style={{ background: sc.bg, border: `1px solid ${sc.border}`, borderRadius: '8px', padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontWeight: '500', color: sc.color }}>
                      {s.client_name}
                      {(() => { const ci = clients.find(c => c.name === s.client_name); return (ci?.outstanding_balance > 0 || (s.payment === 'Unpaid' && (s.status === 'Present' || s.status === 'Cancelled'))) ? <span style={{ marginLeft: '4px', fontSize: '15px' }}>⚠️</span> : null })()}
                    </div>
                    <div style={{ fontSize: '12px', color: sc.color, opacity: 0.8 }}>{s.therapist} · {s.day} {s.time_start}–{s.time_end}</div>
                  </div>
                  <button onClick={() => deleteSession(s)} disabled={s.payment === 'Paid'}
                    style={{ fontSize: '8px', padding: '1px 3px', borderRadius: '3px', border: '1px solid #fcc', background: s.payment === 'Paid' ? '#f5f5f5' : '#fff5f5', color: s.payment === 'Paid' ? '#ccc' : '#c00', cursor: s.payment === 'Paid' ? 'not-allowed' : 'pointer' }}>✕</button>
                </div>
              )
            })}
          </div>
        </div>

      ) : loading ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#999' }}>Loading...</div>

      ) : viewMode === 'simple' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {DAYS.map(day => (
            <div key={day} style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', padding: '1rem' }}>
              <div style={{ fontSize: '14px', fontWeight: '600', color: '#0f4c81', marginBottom: '10px' }}>
                {day}
                {selectedWeek && (() => {
                  const weekDates = getWeekDatesMap(selectedWeek.key)
                  return weekDates[day] ? <span style={{ fontWeight: '400', color: '#5d5d5d', marginLeft: '6px' }}>· {weekDates[day]}</span> : null
                })()}
              </div>
              {renderSimpleDay(day)}
            </div>
          ))}
        </div>
      ) : viewMode === 'master' ? (
        masterLoading ? (
          <div style={{ textAlign: 'center', padding: '3rem', color: '#999' }}>Loading master template...</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {addMasterModal && (
              <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '400px', maxWidth: '90vw' }}>
                  <h3 style={{ margin: '0 0 0.5rem', color: '#1D9E75' }}>Add to master template</h3>
                  <p style={{ margin: '0 0 1.25rem', fontSize: '13px', color: '#999' }}>{addMasterModal.therapist} · {addMasterModal.day} · {addMasterModal.time_start}</p>
                  <div style={{ marginBottom: '12px' }}>
                    <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Client</label>
                    <input value={addMasterForm.client_name} onChange={e => setAddMasterForm({ ...addMasterForm, client_name: e.target.value })}
                      list="master-client-list" placeholder="Type name or select existing..."
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box' }} />
                    <datalist id="master-client-list">{clients.sort((a, b) => a.name.localeCompare(b.name)).map(c => <option key={c.id} value={c.name} />)}</datalist>
                    <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <input type="checkbox" id="is-new-client" checked={addMasterForm.is_new_client}
                        onChange={e => setAddMasterForm({ ...addMasterForm, is_new_client: e.target.checked })} />
                      <label htmlFor="is-new-client" style={{ fontSize: '12px', color: '#666' }}>New client — create record automatically</label>
                    </div>
                  </div>
                  <div style={{ marginBottom: '1.5rem' }}>
                    <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Session type <span style={{ color: '#aaa' }}>(optional)</span></label>
                    <select value={addMasterForm.session_type || ''} onChange={e => setAddMasterForm({ ...addMasterForm, session_type: e.target.value })}
                      style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px', marginBottom: '12px' }}>
                      <option value="">Normal session (default for this therapist)</option>
                      {getTypesForTherapist(addMasterModal.therapist).filter(t => t.value !== 'Cancellation Fee').map(t => (
                        <option key={t.value} value={t.value}>{t.label}</option>
                      ))}
                    </select>
                    <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>End time</label>
                    <select value={addMasterForm.time_end} onChange={e => setAddMasterForm({ ...addMasterForm, time_end: e.target.value })}
                      style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px' }}>
                      {[60, 90, 120].map(mins => {
                        const endMins = parseTime(addMasterModal.time_start) + mins
                        const endTime = formatTime(endMins)
                        return <option key={mins} value={endTime}>{mins === 60 ? '1 hr' : mins === 90 ? '1.5 hrs' : '2 hrs'} ({endTime})</option>
                      })}
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                    <button onClick={() => setAddMasterModal(null)} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
                    <button onClick={async () => {
                      if (!addMasterForm.client_name) return alert('Please enter a client name')
                      setSavingMaster(true)
                      await fetch('/api/master', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          client_name: addMasterForm.client_name,
                          therapist: addMasterModal.therapist,
                          day: addMasterModal.day,
                          time_start: addMasterModal.time_start,
                          time_end: addMasterForm.time_end,
                          is_new_client: addMasterForm.is_new_client,
                          session_type: addMasterForm.session_type || ''
                        })
                      })
                      setAddMasterModal(null)
                      fetchMaster()
                      if (addMasterForm.is_new_client) {
                        const cRes = await fetch('/api/clients')
                        const cJson = await cRes.json()
                        if (cJson.success) setClients(cJson.data.filter(c => c.status !== 'inactive'))
                      }
                      setSavingMaster(false)
                    }} disabled={savingMaster} style={{
                      padding: '8px 20px', borderRadius: '6px', border: 'none',
                      background: '#1D9E75', color: 'white', cursor: 'pointer', fontWeight: '500',
                      opacity: savingMaster ? 0.6 : 1
                    }}>{savingMaster ? 'Saving...' : 'Add to master'}</button>
                  </div>
                </div>
              </div>
            )}

            {DAYS.map(day => {
              const dayMasterSessions = master.filter(s => s.day === day)
              const isExpanded = expandedDays.has(day)
              const therapistCount = [...new Set(therapistData.filter(t => t.day === day).map(t => t.name))].length
              return (
                <div key={day} style={{ background: 'white', borderRadius: '12px', border: '1px solid #97C459', overflow: 'hidden' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px', cursor: 'pointer', background: '#EAF3DE', borderBottom: isExpanded ? '1px solid #97C459' : 'none' }}
                    onClick={() => toggleDay(day)}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <span style={{ fontWeight: '600', color: '#27500A', fontSize: '14px' }}>{day}</span>
                      <span style={{ fontSize: '12px', color: '#27500A', opacity: 0.7 }}>{therapistCount} therapists · {dayMasterSessions.length} slots</span>
                    </div>
                    <span style={{ color: '#27500A', fontSize: '12px' }}>{isExpanded ? '▼' : '▶'}</span>
                  </div>
                  {isExpanded && (
                    <div style={{ maxHeight: 'calc(100vh - 200px)', overflowY: 'auto', overflowX: 'auto' }}>
                      {renderMasterGrid(day)}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )

      ) : sessions.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#999', background: '#f8f9fa', borderRadius: '12px' }}>
          No sessions yet — finish migration then sessions will auto-generate!
        </div>

      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {DAYS.map(day => {
            const daySessions = sessions.filter(s => s.day === day)
            const isExpanded = expandedDays.has(day)
            const isToday = day === todayName && (() => {
              if (!selectedWeek) return false
              const parts = selectedWeek.key.replace('week_', '').split('_')
              const monday = new Date(`${parts[0]}-${parts[1]}-${parts[2]}`)
              const dayIndex = DAYS.indexOf(day)
              const dayDate = new Date(monday)
              dayDate.setDate(monday.getDate() + dayIndex)
              const nowPH = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }))
              return dayDate.getFullYear() === nowPH.getFullYear() &&
                dayDate.getMonth() === nowPH.getMonth() &&
                dayDate.getDate() === nowPH.getDate()
            })()
            const isHoliday = holidayDays.has(day)
            const presentCount = daySessions.filter(s => s.status === 'Present').length
            const unpaidCount = daySessions.filter(s => s.payment === 'Unpaid' && (s.status === 'Present' || s.status === 'Cancelled')).length

            return (
              <div key={day} style={{ background: 'white', borderRadius: '12px', border: `1px solid ${isToday ? '#fcc200' : '#e0e0e0'}`, overflow: 'hidden' }}>
                {/* Day header */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px', cursor: 'pointer', background: isToday ? '#FFFBE6' : '#f8f9fa', borderBottom: isExpanded ? '1px solid #e0e0e0' : 'none' }}
                  onClick={() => toggleDay(day)}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <span style={{ fontWeight: '600', color: isToday ? '#7C5800' : '#0f4c81', fontSize: '14px' }}>
                      {day}
                      {isToday && <span style={{ marginLeft: '6px', fontSize: '11px', padding: '1px 7px', borderRadius: '8px', background: '#fcc200', color: '#7C5800' }}>Today</span>}
                    </span>
                    {weekDatesMap[day] && <span style={{ fontSize: '12px', color: '#999' }}>{weekDatesMap[day]}</span>}
                    <span style={{ fontSize: '12px', color: '#999' }}>{daySessions.length} sessions</span>
                    {presentCount > 0 && <span style={{ fontSize: '11px', padding: '1px 7px', borderRadius: '8px', background: '#EAF3DE', color: '#27500A' }}>{presentCount} present</span>}
                    {unpaidCount > 0 && <span style={{ fontSize: '11px', padding: '1px 7px', borderRadius: '8px', background: '#FCE5CD', color: '#7F3F00' }}>{unpaidCount} unpaid</span>}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <button onClick={e => { e.stopPropagation(); sendDayReminders(day) }} disabled={!!reminderProgress[`${day}:session`]} style={{
                      padding: '4px 10px', borderRadius: '10px', border: 'none',
                      cursor: reminderProgress[`${day}:session`] ? 'not-allowed' : 'pointer', fontSize: '11px',
                      background: reminderProgress[`${day}:session`] ? '#ddd' : '#f0f0f0', color: '#666'
                    }}>{reminderProgress[`${day}:session`] ? `Drafting ${reminderProgress[`${day}:session`].current} of ${reminderProgress[`${day}:session`].total}...` : '📌 Send session reminder'}</button>
                    <button onClick={e => { e.stopPropagation(); sendWeatherSuspension(day) }} disabled={!!reminderProgress[`${day}:weather`]} style={{
                      padding: '4px 10px', borderRadius: '10px', border: 'none',
                      cursor: reminderProgress[`${day}:weather`] ? 'not-allowed' : 'pointer', fontSize: '11px',
                      background: reminderProgress[`${day}:weather`] ? '#ddd' : '#f0f0f0', color: '#666'
                    }}>{reminderProgress[`${day}:weather`] ? `Drafting ${reminderProgress[`${day}:weather`].current} of ${reminderProgress[`${day}:weather`].total}...` : '🌧️ Weather suspension'}</button>
                    <button onClick={e => { e.stopPropagation(); sendHolidaySuspension(day) }} disabled={!!reminderProgress[`${day}:holiday`]} style={{
                      padding: '4px 10px', borderRadius: '10px', border: 'none',
                      cursor: reminderProgress[`${day}:holiday`] ? 'not-allowed' : 'pointer', fontSize: '11px',
                      background: reminderProgress[`${day}:holiday`] ? '#ddd' : '#f0f0f0', color: '#666'
                    }}>{reminderProgress[`${day}:holiday`] ? `Drafting ${reminderProgress[`${day}:holiday`].current} of ${reminderProgress[`${day}:holiday`].total}...` : '🏖️ Holiday suspension'}</button>
                    <span style={{ color: '#999', fontSize: '12px' }}>{isExpanded ? '▼' : '▶'}</span>
                  </div>
                </div>

                {/* Day grid */}
                {isExpanded && (
                  <div style={{ maxHeight: 'calc(100vh - 200px)', overflowY: 'auto', overflowX: 'auto' }}>
                    {renderDayGrid(day)}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Legend */}
      <div style={{ marginTop: '1rem', display: 'flex', gap: '12px', fontSize: '11px', color: '#999', flexWrap: 'wrap', alignItems: 'center' }}>
        {[
          { bg: '#FFFBE6', border: '#FFD666', label: 'Pencil' },
          { bg: '#E6F1FB', border: '#B5D4F4', label: 'Confirmed/Unpaid or Paid' },
          { bg: '#D9EAD3', border: '#6AA84F', label: 'Present/No Show + Paid' },
          { bg: '#F4CCCC', border: '#E06666', label: 'Absent' },
          { bg: '#FCE5CD', border: '#E69138', label: 'Present/No Show + Unpaid' },
        ].map(item => (
          <span key={item.label} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '10px', height: '10px', background: item.bg, border: `1px solid ${item.border}`, borderRadius: '2px', display: 'inline-block' }}></span>
            {item.label}
          </span>
        ))}
        <span>⚠️ Outstanding balance</span>
      </div>

      {/* Specialized Therapies Reference */}
      {(() => {
        const specialtyMap = {}
        const seen = new Set()
        therapistData.forEach(t => {
          if (seen.has(t.name)) return
          seen.add(t.name)
          if (!t.specialized_therapies) return
          t.specialized_therapies.split(',').map(s => s.trim()).filter(Boolean).forEach(sp => {
            if (!specialtyMap[sp]) specialtyMap[sp] = []
            specialtyMap[sp].push(t.name)
          })
        })
        const specialties = Object.keys(specialtyMap).sort()
        if (specialties.length === 0) return null
        return (
          <div style={{ marginTop: '1rem' }}>
            <div onClick={() => setSpecialtiesExpanded(e => !e)} style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', userSelect: 'none', fontSize: '12px', fontWeight: '600', color: '#0f4c81' }}>
              <span>{specialtiesExpanded ? '▼' : '▶'}</span>
              <span>Specialized Therapies Reference</span>
            </div>
            {specialtiesExpanded && (
              <div style={{ marginTop: '10px', overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', fontSize: '12px', minWidth: '100%' }}>
                  <thead>
                    <tr>
                      {specialties.map(sp => (
                        <th key={sp} style={{ padding: '6px 12px', background: '#EEEDFE', color: '#3C3489', border: '1px solid #CECBF6', fontWeight: '600', textAlign: 'left', whiteSpace: 'nowrap' }}>{sp}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: Math.max(...specialties.map(sp => specialtyMap[sp].length)) }).map((_, ri) => (
                      <tr key={ri}>
                        {specialties.map(sp => (
                          <td key={sp} style={{ padding: '5px 12px', border: '1px solid #e0e0e0', color: '#333', verticalAlign: 'top' }}>
                            {specialtyMap[sp][ri] || ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )
      })()}
    </div>
  )
}