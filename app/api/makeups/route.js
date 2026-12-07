import { getSheetsData, findRowIndexById, updateRanges } from '../../lib/sheets'
import { parsePHDate, formatPHDate } from '../../lib/dates'

// Make-ups: missed sessions for ONE week, loaded only when that week is opened.
//
// A session is listed when the client is marked Absent, or the therapist was
// marked absent that day (and the session wasn't marked Present).
// Staff tick a row once the make-up is done. The tick is saved on the
// session's own row in its week tab, column N (the date it was ticked);
// no extra spreadsheet tab is needed.
//
// Sheets requests: GET = 1 read (week tab + blocked in one batch).
// PATCH = 1 read + 1 write.

const WEEK_KEY = /^week_\d{4}_\d{2}_\d{2}$/
const MADE_UP_COL = 'N'

const norm = v => String(v || '').trim().toUpperCase()

// "3:00 PM" -> minutes, for ordering sessions within a day
function toMin(t) {
  if (!t) return 0
  const [time, period] = String(t).trim().split(' ')
  let [h, m] = time.split(':').map(Number)
  if (period === 'PM' && h !== 12) h += 12
  if (period === 'AM' && h === 12) h = 0
  return h * 60 + (m || 0)
}

export async function GET(request) {
  try {
    const weekKey = new URL(request.url).searchParams.get('week') || ''
    if (!WEEK_KEY.test(weekKey)) return Response.json({ success: false, error: 'Invalid week' })

    let weekData, blockedData
    try {
      ;[weekData, blockedData] = await getSheetsData([weekKey, 'blocked'])
    } catch (error) {
      // The week tab doesn't exist (not generated yet, or archived)
      if (/Unable to parse range/i.test(error.message)) {
        return Response.json({ success: true, data: { exists: false, rows: [] } })
      }
      throw error
    }

    // Therapists marked absent this week: blocked rows "absent", labelled "Absent week_YYYY_MM_DD"
    const [, ...blockedRows] = blockedData
    const therapistAbsent = new Set(
      blockedRows
        .filter(r => r && r[0] && r[5] === 'absent' && String(r[6] || '').replace('Absent ', '').trim() === weekKey)
        .map(r => `${norm(r[1])}|${norm(r[2])}`)
    )

    const [, ...rows] = weekData
    const missed = []
    rows.forEach(r => {
      if (!r || !r[0] || r[8] === 'Present') return
      const absence = therapistAbsent.has(`${norm(r[2])}|${norm(r[4])}`) ? 'therapist'
        : r[8] === 'Absent' ? 'client'
        : null
      if (!absence) return
      missed.push({
        id: r[0], client_name: r[1], therapist: r[2], date: r[3], day: r[4],
        time_start: r[5] || '', time_end: r[6] || '', session_type: r[7] || '',
        absence,
        made_up: r[13] || ''   // column N: date it was ticked, blank = not yet
      })
    })

    missed.sort((a, b) =>
      ((parsePHDate(a.date)?.getTime() || 0) - (parsePHDate(b.date)?.getTime() || 0)) ||
      (toMin(a.time_start) - toMin(b.time_start)) ||
      String(a.client_name).localeCompare(String(b.client_name)))

    return Response.json({ success: true, data: { exists: true, rows: missed } })
  } catch (error) {
    return Response.json({ success: false, error: error.message })
  }
}

// Tick / untick a row: { week_key, session_id, done }
export async function PATCH(request) {
  try {
    const { week_key, session_id, done } = await request.json()
    if (!WEEK_KEY.test(week_key || '')) return Response.json({ success: false, error: 'Invalid week' })
    if (!session_id) return Response.json({ success: false, error: 'session_id is required' })

    const index = await findRowIndexById(week_key, session_id)
    if (index === -1) return Response.json({ success: false, error: 'Session not found (it may have been deleted)' })

    const value = done ? formatPHDate() : ''
    const sheetRow = index + 2
    await updateRanges([{ range: `${week_key}!${MADE_UP_COL}${sheetRow}`, values: [[value]] }])
    return Response.json({ success: true, data: { made_up: value } })
  } catch (error) {
    return Response.json({ success: false, error: error.message })
  }
}