import { getSheetsData, listSheetTitles } from '../../lib/sheets'
import { parsePHDate } from '../../lib/dates'

// Make-up tracker.
//
// A session counts as MISSED when the client is marked Absent, or the
// therapist was marked absent that day (and the session wasn't marked Present).
// It's CLEARED once the client attends (Present) an EXTRA session: one that
// isn't in their regular master-schedule slot, or that's tagged MU. Any
// therapist counts. Each extra session clears one missed session (the oldest
// one dated on or before it).
//
// Everything is worked out from existing sheets; nothing new is stored.
// Sheets reads per call: 2 (tab list + one batch read of everything else).

const DEFAULT_WEEKS = 4
const MAX_WEEKS = 12

// Today's date in the Philippines, as a UTC-midnight Date
function phToday() {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000)
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

function weekKeyFor(monday) {
  const y = monday.getUTCFullYear()
  const m = String(monday.getUTCMonth() + 1).padStart(2, '0')
  const d = String(monday.getUTCDate()).padStart(2, '0')
  return `week_${y}_${m}_${d}`
}

// Week tab keys for this week and the (weeks - 1) before it, newest first
function recentWeekKeys(weeks) {
  const today = phToday()
  const monday = new Date(today)
  monday.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7))
  const keys = []
  for (let i = 0; i < weeks; i++) {
    const d = new Date(monday)
    d.setUTCDate(monday.getUTCDate() - 7 * i)
    keys.push(weekKeyFor(d))
  }
  return keys
}

const norm = v => String(v || '').trim().toUpperCase()
const regularKey = (client, therapist, day, timeStart) =>
  [norm(client), norm(therapist), norm(day), norm(timeStart).replace(/\s+/g, ' ')].join('|')

// "3:00 PM" -> minutes, for ordering sessions on the same day
function toMin(t) {
  if (!t) return 0
  const [time, period] = String(t).trim().split(' ')
  let [h, m] = time.split(':').map(Number)
  if (period === 'PM' && h !== 12) h += 12
  if (period === 'AM' && h === 12) h = 0
  return h * 60 + (m || 0)
}

const sortTime = s => (parsePHDate(s.date)?.getTime() || 0) + toMin(s.time_start) * 60000

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url)
    const requested = parseInt(searchParams.get('weeks') || DEFAULT_WEEKS, 10)
    const weeks = Math.min(MAX_WEEKS, Math.max(1, Number.isFinite(requested) ? requested : DEFAULT_WEEKS))

    // Only ask for week tabs that exist (a missing tab would fail the whole batch read)
    const titles = new Set(await listSheetTitles())
    const weekKeys = recentWeekKeys(weeks).filter(k => titles.has(k))

    const [masterData, blockedData, ...weekData] = await getSheetsData(['masterschedule', 'blocked', ...weekKeys])

    // Regular slots from the master schedule
    const [, ...masterRows] = masterData
    const regular = new Set(
      masterRows.filter(r => r && r[0]).map(r => regularKey(r[1], r[2], r[3], r[4]))
    )

    // Therapist absences: blocked rows of type 'absent', labelled "Absent week_YYYY_MM_DD"
    const [, ...blockedRows] = blockedData
    const therapistAbsent = new Set(
      blockedRows
        .filter(r => r && r[0] && r[5] === 'absent')
        .map(r => `${norm(r[1])}|${norm(r[2])}|${String(r[6] || '').replace('Absent ', '').trim()}`)
    )

    const missed = []   // sessions needing a make-up
    const extras = []   // attended extra sessions
    weekKeys.forEach((weekKey, w) => {
      const [, ...rows] = weekData[w] || []
      rows.forEach(r => {
        if (!r || !r[0]) return
        const s = {
          id: r[0], client_name: r[1], therapist: r[2], date: r[3], day: r[4],
          time_start: r[5] || '', time_end: r[6] || '', session_type: r[7] || '',
          status: r[8] || '', week_key: weekKey
        }
        const isMU = String(r[12] || '').includes('makeup')
        const isRegular = regular.has(regularKey(s.client_name, s.therapist, s.day, s.time_start))

        if (s.status === 'Present') {
          if (isMU || !isRegular) extras.push({ ...s, how: isMU ? 'MU' : 'extra' })
          return
        }
        if (therapistAbsent.has(`${norm(s.therapist)}|${norm(s.day)}|${weekKey}`)) {
          missed.push({ ...s, reason: 'therapist' })
        } else if (s.status === 'Absent') {
          missed.push({ ...s, reason: 'client' })
        }
      })
    })

    // Match extras to missed sessions, per client, oldest first
    missed.sort((a, b) => sortTime(a) - sortTime(b))
    extras.sort((a, b) => sortTime(a) - sortTime(b))
    const madeUp = []
    extras.forEach(extra => {
      const extraDay = parsePHDate(extra.date)?.getTime() || 0
      const match = missed.find(m =>
        !m.made_up_by &&
        norm(m.client_name) === norm(extra.client_name) &&
        (parsePHDate(m.date)?.getTime() || 0) <= extraDay &&
        m.id !== extra.id
      )
      if (match) {
        match.made_up_by = {
          date: extra.date, time_start: extra.time_start, time_end: extra.time_end,
          session_type: extra.session_type, therapist: extra.therapist, how: extra.how
        }
        madeUp.push(match)
      }
    })

    const strip = ({ status, ...rest }) => rest
    return Response.json({
      success: true,
      data: {
        weeks,
        week_keys: recentWeekKeys(weeks),
        pending: missed.filter(m => !m.made_up_by).map(strip),
        made_up: madeUp.map(strip),
      }
    })
  } catch (error) {
    return Response.json({ success: false, error: error.message })
  }
}