'use client'
import { useState, useEffect } from 'react'
import { firstClientName } from '../lib/guardians'
import AnnouncementModal from './AnnouncementModal'

const MESSAGE_TYPES = {
  'ie_reminder': 'IE Appointment Reminder',
  'outstanding': 'Outstanding Balance',
  'makeup': 'Make-up Schedule',
  'document': 'Document Payment Reminder',
  'policies': 'Clinic Policies',
  'late_cancellation': 'No Show Message',
  'session_reminder': 'Session Reminder',
  'weather_suspension': 'Weather Suspension',
  'holiday_suspension': 'Holiday Suspension',
  'therapist_absent': 'Therapist Absence',
  'announcement': 'Announcement',
}

const MESSAGE_TEMPLATES = {
  'ie_reminder': `Good day po! Confirming your attendance lang po and sharing a few friendly reminders for your initial evaluation tomorrow:\n\n1. Only your child will be allowed inside the therapy area; only 1 parent may join if needed and requested by the therapist.\n2. Interview may be via Viber call as needed, coordinated with the Therapist.\n3. Bring ID — building enforces NO ID NO ENTRY.\n4. Only 1 parent/caregiver to bring/fetch child; other companions not allowed entry.\n5. Staying in the reception area is discouraged to prevent crowding. If there's a reason to stay, only 1 parent is allowed there, and please do not wait in the hallway.\n6. Please arrive 10 mins before session ends for feedback.\n7. Cashless payment encouraged; we kindly ask for exact amounts for cash payment if possible.\n8. Parking is NOT for everyone. Please plan ahead.\n9. Please be courteous to building security/staff. We reserve the right to refuse service for those who don't follow protocols.\n\nThank you!`,
  'outstanding': `Hello po! This is a gentle reminder to settle your outstanding balance for [DATE] session(s). Thank you!`,
  'makeup': `Hello po! Pwede po ba si [CLIENT NAME] for make up on [DATE & TIME] with T. [THERAPIST]. Please confirm as soon as possible.`,
  'document': `Hi! This is a gentle reminder to settle your balance for your [DOCUMENT TYPE] request for [CLIENT NAME] on or before [DEADLINE]. Thank you.`,
  'policies': `Thank you for enrolling your child with us. As we start your therapy sessions, please take note of the clinic policies and guidelines.\n\nWe would like to highlight the ff sections for your reference:\n- center protocols (Section II)\n- clinic operations (Section III)\n- attendance/ tardiness/ no shows (Section VI)\n- payment dues (Section VII)\n\nIf you have any questions, feel free to ask us. Thank you so much! 😊`,
  'late_cancellation': `Good day! We'd like to inform you that a no show fee (same as session rate) will be charged, as the cancellation was made on the same day and in accordance with our attendance policy.\n\nThis fee is to account for the time already allotted by your consultant/therapist for your child's session.\n\nPlease note that this may be waived should a *valid medical certificate or other accepted proof* (as indicated in our policy) be presented. 😁\n\nThank you for your understanding! 🙏`,
}

export default function MessagesPage() {
  const [drafts, setDrafts] = useState([])
  const [archive, setArchive] = useState([])
  const [tab, setTab] = useState('drafts')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(null)
  const [editingId, setEditingId] = useState(null)
  const [editText, setEditText] = useState('')
  const [composeModal, setComposeModal] = useState(false)
  const [composeForm, setComposeForm] = useState({ client_name: '', type: '', message: '' })
  const [clients, setClients] = useState([])
  const [composeSaving, setComposeSaving] = useState(false)
  const [clearModal, setClearModal] = useState(false)
  const [clearTypes, setClearTypes] = useState([])
  const [clearStartDate, setClearStartDate] = useState('')
  const [clearEndDate, setClearEndDate] = useState('')
  const [clearing, setClearing] = useState(false)
  const [responseTypeFilter, setResponseTypeFilter] = useState('all')
  const [zoomedImage, setZoomedImage] = useState(null)
  const [allClients, setAllClients] = useState([]) // incl. inactive, for announcement contact details
  const [announceModal, setAnnounceModal] = useState(false)
  const [brokenImages, setBrokenImages] = useState(new Set()) // pictures deleted by the 90-day clean-up

  useEffect(() => { 
  fetchMessages()
  fetchClients()
}, [tab])

async function fetchClients() {
  const res = await fetch('/api/clients')
  const json = await res.json()
  if (json.success) {
    setAllClients(json.data)
    setClients(json.data.filter(c => c.status !== 'inactive'))
  }
}

  async function composeSend() {
  if (!composeForm.client_name || !composeForm.message) return alert('Please fill in client and message')
  setComposeSaving(true)
  const client = clients.find(c => c.name === composeForm.client_name)
  await fetch('/api/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'create_draft',
      client_name: composeForm.client_name,
      psid: client?.psid || '',
      type: composeForm.type || 'custom',
      message: composeForm.message
    })
  })
  setComposeModal(false)
  setComposeForm({ client_name: '', type: '', message: '' })
  fetchMessages()
  setComposeSaving(false)
}

  async function fetchMessages() {
    setLoading(true)
    const backendTab = tab === 'responses' ? 'archive' : tab
    const res = await fetch(`/api/messages?tab=${backendTab}`)
    const json = await res.json()
    if (json.success) {
      if (backendTab === 'drafts') setDrafts(json.data)
      else setArchive(json.data)
    }
    setLoading(false)
  }

  async function sendMessage(msg) {
    setSending(msg.id)
    const messageToSend = editingId === msg.id ? editText : msg.message
    const res = await fetch('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'send', id: msg.id, message: messageToSend })
    })
    const json = await res.json()
    if (!json.success) alert(`Failed to send: ${json.error}`)
    else if (json.warning) alert(json.warning)
    setEditingId(null)
    setSending(null)
    fetchMessages()
  }

  async function markViberSent(msg) {
    const messageToSend = editingId === msg.id ? editText : msg.message
    await fetch('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'send', id: msg.id, message: messageToSend, skip_messenger: true })
    })
    setEditingId(null)
    fetchMessages()
  }

  async function saveEdit(msg) {
    await fetch('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update_draft', id: msg.id, message: editText })
    })
    setEditingId(null)
    fetchMessages()
  }

  async function deleteMessage(msg) {
    if (!confirm(`Delete this draft for ${msg.client_name}?`)) return
    await fetch('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete', id: msg.id })
    })
    fetchMessages()
  }

  async function clearOld() {
    if (!confirm(`Delete sent messages matching your selection? This cannot be undone.`)) return
    setClearing(true)
    const res = await fetch('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'clear_old',
        types: clearTypes,
        start_date: clearStartDate || null,
        end_date: clearEndDate || null
      })
    })
    const json = await res.json()
    setClearing(false)
    setClearModal(false)
    if (json.success) alert(`Deleted ${json.deleted} sent message${json.deleted !== 1 ? 's' : ''}.`)
    fetchMessages()
  }

  function toggleClearType(type) {
    setClearTypes(prev => prev.includes(type) ? prev.filter(t => t !== type) : [...prev, type])
  }

  function shortDateTime(str) {
    if (!str) return ''
    const parts = str.split(',').map(s => s.trim()) // ["Sep 20", "2026", "01:38 PM"]
    if (parts.length < 3) return str
    const [monthDay, , time] = parts
    const trimmedTime = time.replace(/^0/, '') // strip leading zero from hour
    return `${monthDay}, ${trimmedTime}`
  }

  function getTypeColor(type) {
    if (type === 'ie_reminder') return { bg: '#E6F1FB', color: '#0C447C', border: '#B5D4F4' }
    if (type === 'outstanding') return { bg: '#FAEEDA', color: '#633806', border: '#EF9F27' }
    if (type === 'makeup') return { bg: '#EAF3DE', color: '#27500A', border: '#97C459' }
    if (type === 'document') return { bg: '#F3E6FB', color: '#4C0C7C', border: '#C4B5F4' }
    if (type === 'policies') return { bg: '#FFF5E6', color: '#7C4C0C', border: '#F4C4B5' }
    if (type === 'session_reminder') return { bg: '#E0F5F0', color: '#0B5E4A', border: '#7ACDB8' }
    if (type === 'therapist_absent') return { bg: '#FCEBEB', color: '#791F1F', border: '#F09595' }
    if (type === 'weather_suspension') return { bg: '#E8EEF4', color: '#3A4F66', border: '#A9BCCF' }
    if (type === 'holiday_suspension') return { bg: '#FFF8E1', color: '#7A5C00', border: '#F0D78C' }
    if (type === 'announcement') return { bg: '#EEEDFE', color: '#3C3489', border: '#AFA9EC' }
    if (type === 'late_cancellation') return { bg: '#FFE4DC', color: '#8A2B14', border: '#F2A594' }
    return { bg: '#f8f9fa', color: '#666', border: '#e0e0e0' }
  }

  const messages = tab === 'drafts' ? drafts : archive

  return (
    <div style={{ padding: '2rem', fontFamily: 'sans-serif', maxWidth: '900px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ color: '#0f4c81', margin: '0 0 4px' }}>Messages</h1>
          <p style={{ margin: 0, fontSize: '13px', color: '#999' }}>Review and send messages to clients via Messenger</p>
        </div>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
          <button onClick={() => setAnnounceModal(true)} style={{
            background: 'white', color: '#0f4c81', border: '1px solid #0f4c81',
            padding: '9px 18px', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '500'
          }}>📣 Announcement</button>
          <button onClick={() => setComposeModal(true)} style={{
            background: '#0f4c81', color: 'white', border: 'none',
            padding: '9px 18px', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '500'
          }}>+ Compose</button>
          {tab === 'archive' && (
            <button onClick={() => { setClearModal(true); setClearTypes([]); setClearStartDate(''); setClearEndDate('') }} style={{
              background: 'white', border: '1px solid #ddd', color: '#999',
              padding: '8px 14px', borderRadius: '8px', cursor: 'pointer', fontSize: '12px'
            }}>Delete messages...</button>
          )}
        </div>
      </div>

      {clearModal && (
        <div onClick={() => !clearing && setClearModal(false)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'white', borderRadius: '12px', padding: '1.75rem', width: '400px', maxWidth: '100%', maxHeight: '85vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 0.5rem', color: '#0f4c81', fontSize: '15px' }}>Delete sent messages</h3>
            <p style={{ margin: '0 0 1rem', fontSize: '12px', color: '#999' }}>Choose which types and/or date range to delete. Leave a filter blank to not restrict by it.</p>

            <div style={{ marginBottom: '14px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '6px' }}>Message type(s) <span style={{ color: '#999', fontWeight: '400' }}>(leave unchecked = all types)</span></label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '160px', overflowY: 'auto', border: '1px solid #eee', borderRadius: '8px', padding: '8px' }}>
                {Object.entries(MESSAGE_TYPES).map(([value, label]) => (
                  <label key={value} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={clearTypes.includes(value)} onChange={() => toggleClearType(value)} />
                    {label}
                  </label>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', gap: '10px', marginBottom: '1.25rem' }}>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>From</label>
                <input type="date" value={clearStartDate} onChange={e => setClearStartDate(e.target.value)}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '13px', boxSizing: 'border-box' }} />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>To</label>
                <input type="date" value={clearEndDate} onChange={e => setClearEndDate(e.target.value)}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '13px', boxSizing: 'border-box' }} />
              </div>
            </div>

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => setClearModal(false)} disabled={clearing} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={clearOld} disabled={clearing} style={{
                padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#E24B4A', color: 'white',
                cursor: 'pointer', fontWeight: '500', opacity: clearing ? 0.6 : 1
              }}>{clearing ? 'Deleting...' : 'Delete'}</button>
            </div>
          </div>
        </div>
      )}

      {announceModal && (
        <AnnouncementModal
          clients={allClients}
          onClose={() => setAnnounceModal(false)}
          onCreated={count => {
            setAnnounceModal(false)
            alert(`${count} announcement draft(s) created! Review and send them below.`)
            if (tab === 'drafts') fetchMessages()
            else setTab('drafts') // switching tabs reloads the drafts
          }}
        />
      )}

      {zoomedImage && (
        <div onClick={() => setZoomedImage(null)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}>
          <img src={zoomedImage} alt="Attached picture" style={{ maxWidth: '90vw', maxHeight: '90vh', objectFit: 'contain', borderRadius: '8px' }} />
        </div>
      )}

      {composeModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'white', borderRadius: '12px', padding: '2rem', width: '480px', maxWidth: '90vw' }}>
            <h3 style={{ margin: '0 0 1.25rem', color: '#0f4c81' }}>Compose message</h3>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Client</label>
              <select value={composeForm.client_name} onChange={e => setComposeForm({ ...composeForm, client_name: e.target.value })}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px' }}>
                <option value="">Select client...</option>
                {clients.sort((a, b) => a.name.localeCompare(b.name)).map(c => (
                  <option key={c.id} value={c.name}>{c.name}</option>
                ))}
              </select>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Type</label>
              <select value={composeForm.type} onChange={e => {
                const type = e.target.value
                const template = MESSAGE_TEMPLATES[type] || ''
                setComposeForm({ ...composeForm, type, message: template || composeForm.message })
              }}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '14px' }}>
                <option value="">Select type...</option>
                {Object.entries(MESSAGE_TYPES).map(([key, label]) => (
                  <option key={key} value={key}>{label}</option>
                ))}
                <option value="custom">Custom message</option>
              </select>
            </div>
            <div style={{ marginBottom: '1.5rem' }}>
              <label style={{ fontSize: '12px', color: '#666', display: 'block', marginBottom: '4px' }}>Message</label>
              <textarea value={composeForm.message} onChange={e => setComposeForm({ ...composeForm, message: e.target.value })}
                rows={6} placeholder="Type your message..."
                style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '13px', lineHeight: '1.6', boxSizing: 'border-box', resize: 'vertical', fontFamily: 'sans-serif' }} />
            </div>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setComposeModal(false); setComposeForm({ client_name: '', type: '', message: '' }) }}
                style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
              <button onClick={composeSend} disabled={composeSaving || !composeForm.client_name || !composeForm.message}
                style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer', fontWeight: '500',
                opacity: composeSaving || !composeForm.client_name || !composeForm.message ? 0.5 : 1 }}>
                {composeSaving ? 'Saving...' : 'Save as draft'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: '8px', marginBottom: '1.5rem' }}>
        {['drafts', 'archive', 'responses'].map(t => (
          <button key={t} onClick={() => setTab(t)} style={{
            padding: '8px 20px', borderRadius: '20px', border: 'none', cursor: 'pointer',
            fontSize: '13px', fontWeight: '500',
            background: tab === t ? '#0f4c81' : '#f0f0f0',
            color: tab === t ? 'white' : '#666'
          }}>{t === 'drafts' ? `Drafts ${drafts.length > 0 ? `(${drafts.length})` : ''}` : t === 'archive' ? 'Archive' : `Responses ${archive.filter(m => m.reaction).length > 0 ? `(${archive.filter(m => m.reaction).length})` : ''}`}</button>
        ))}
      </div>

      {tab === 'responses' && (() => {
        const allReacted = archive.filter(m => m.reaction)
        if (allReacted.length === 0) return null
        const typeCounts = {}
        allReacted.forEach(m => { typeCounts[m.type] = (typeCounts[m.type] || 0) + 1 })
        const chips = [{ key: 'all', label: `All (${allReacted.length})` }, ...Object.entries(typeCounts).map(([type, count]) => ({
          key: type, label: `${MESSAGE_TYPES[type] || type} (${count})`
        }))]
        return (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '1rem' }}>
            {chips.map(c => (
              <button key={c.key} onClick={() => setResponseTypeFilter(c.key)} style={{
                padding: '6px 14px', borderRadius: '20px', border: 'none', cursor: 'pointer', fontSize: '12px', fontWeight: '500',
                background: responseTypeFilter === c.key ? '#0f4c81' : '#f0f0f0',
                color: responseTypeFilter === c.key ? 'white' : '#666'
              }}>{c.label}</button>
            ))}
          </div>
        )
      })()}

      {tab === 'responses' ? (
        (() => {
          const allReacted = archive.filter(m => m.reaction)
          const reacted = responseTypeFilter === 'all' ? allReacted : allReacted.filter(m => m.type === responseTypeFilter)
          return loading ? (
            <div style={{ textAlign: 'center', padding: '3rem', color: '#999' }}>Loading...</div>
          ) : reacted.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '3rem', color: '#999', background: '#f8f9fa', borderRadius: '12px' }}>
              No reactions yet.
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f8f9fa' }}>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: '#666', fontWeight: '500', borderBottom: '1px solid #e0e0e0' }}>Client</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: '#666', fontWeight: '500', borderBottom: '1px solid #e0e0e0' }}>Guardian</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: '#666', fontWeight: '500', borderBottom: '1px solid #e0e0e0' }}>Type</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: '#666', fontWeight: '500', borderBottom: '1px solid #e0e0e0' }}>Sent</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: '#666', fontWeight: '500', borderBottom: '1px solid #e0e0e0' }}>Reacted</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: '#666', fontWeight: '500', borderBottom: '1px solid #e0e0e0' }}>Reaction</th>
                  </tr>
                </thead>
                <tbody>
                  {reacted
                    .sort((a, b) => new Date(b.reaction_at || b.sent_at) - new Date(a.reaction_at || a.sent_at))
                    .map(msg => {
                      const client = clients.find(c => c.name === firstClientName(msg.client_name))
                      const tc = getTypeColor(msg.type)
                      return (
                        <tr key={msg.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
                          <td style={{ padding: '8px 10px', color: '#0f4c81', fontWeight: '500' }}>{msg.client_name}</td>
                          <td style={{ padding: '8px 10px', color: '#666' }}>{client?.fb_account || '—'}</td>
                          <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                            <span style={{ fontSize: '11px', padding: '2px 8px', borderRadius: '10px', background: tc.bg, color: tc.color, border: `1px solid ${tc.border}`, whiteSpace: 'nowrap' }}>
                              {MESSAGE_TYPES[msg.type] || msg.type}
                            </span>
                          </td>
                          <td style={{ padding: '8px 10px', color: '#999', fontSize: '12px', whiteSpace: 'nowrap' }}>{shortDateTime(msg.sent_at)}</td>
                          <td style={{ padding: '8px 10px', color: '#999', fontSize: '12px', whiteSpace: 'nowrap' }}>{msg.reaction_at ? shortDateTime(msg.reaction_at) : '—'}</td>
                          <td style={{ padding: '8px 10px', fontSize: '15px' }}>{msg.reaction}</td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
            </div>
          )
        })()
      ) : loading ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#999' }}>Loading...</div>
      ) : messages.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#999', background: '#f8f9fa', borderRadius: '12px' }}>
          {tab === 'drafts' ? 'No pending messages — use the Remind button on the Schedule or Documents page to generate messages.' : 'No archived messages.'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {messages.map(msg => {
            const tc = getTypeColor(msg.type)
            const isEditing = editingId === msg.id
            const isSending = sending === msg.id
            return (
              <div key={msg.id} style={{ background: 'white', borderRadius: '12px', border: '1px solid #e0e0e0', overflow: 'hidden' }}>
                <div style={{ padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #f0f0f0' }}>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <div>
                      <span style={{ fontWeight: '600', color: '#0f4c81', fontSize: '14px' }}>{msg.client_name}</span>
                      {(() => {
                        const client = clients.find(c => c.name === firstClientName(msg.client_name))
                        return client?.fb_account ? <div style={{ fontSize: '11px', color: '#999', marginTop: '1px' }}>FB: {client.fb_account}</div> : null
                      })()}
                    </div>
                    <span style={{ fontSize: '11px', padding: '2px 8px', borderRadius: '10px', background: tc.bg, color: tc.color, border: `1px solid ${tc.border}` }}>
                      {MESSAGE_TYPES[msg.type] || msg.type}
                    </span>
                  </div>
                  <span style={{ fontSize: '11px', color: '#999', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {tab === 'drafts' ? msg.created_at : `Sent: ${msg.sent_at}`}
                    {msg.reaction && (
                      <span style={{ fontSize: '11px', padding: '2px 8px', borderRadius: '10px', background: '#FCEBEB', color: '#7B0000', border: '1px solid #F09595', fontWeight: '500', whiteSpace: 'nowrap' }}>
                        {msg.reaction} Reacted
                      </span>
                    )}
                  </span>
                </div>
                <div style={{ padding: '12px 16px' }}>
                  {isEditing ? (
                    <textarea value={editText} onChange={e => setEditText(e.target.value)}
                      rows={6}
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid #0f4c81', fontSize: '13px', lineHeight: '1.6', boxSizing: 'border-box', resize: 'vertical', fontFamily: 'sans-serif' }} />
                  ) : (
                    <div style={{ fontSize: '13px', color: '#333', lineHeight: '1.6', whiteSpace: 'pre-wrap' }}>{msg.message}</div>
                  )}
                  {msg.image_url && (
                    brokenImages.has(msg.id) ? (
                      <div style={{ marginTop: '8px', fontSize: '12px', color: '#999' }}>📎 Picture removed (older than 90 days)</div>
                    ) : (
                      <button onClick={() => setZoomedImage(msg.image_url)} title="Click to preview the picture" style={{ marginTop: '10px', padding: 0, border: 'none', background: 'none', cursor: 'zoom-in', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <img src={msg.image_url} alt="Attached picture" loading="lazy"
                          onError={() => setBrokenImages(prev => new Set(prev).add(msg.id))}
                          style={{ width: '72px', height: '72px', objectFit: 'cover', borderRadius: '6px', border: '1px solid #e0e0e0' }} />
                        <span style={{ fontSize: '12px', color: '#0f4c81' }}>📎 Picture attached · click to preview</span>
                      </button>
                    )
                  )}
                </div>
                {tab === 'drafts' && (
                  <div style={{ padding: '10px 16px', borderTop: '1px solid #f0f0f0', display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                    {isEditing ? (
                      <>
                        <button onClick={() => setEditingId(null)} style={{ padding: '6px 14px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white', fontSize: '12px' }}>Cancel</button>
                        <button onClick={() => saveEdit(msg)} style={{ padding: '6px 14px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white', cursor: 'pointer', fontSize: '12px', fontWeight: '500' }}>Save</button>
                      </>
                    ) : (
                      <>
                        <button onClick={() => deleteMessage(msg)} style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid #fcc', background: '#fff5f5', color: '#c00', cursor: 'pointer', fontSize: '12px' }}>Delete</button>
                        <button onClick={() => { setEditingId(msg.id); setEditText(msg.message) }} style={{ padding: '6px 14px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white', fontSize: '12px' }}>Edit</button>
{msg.psid ? (
                          <button onClick={() => sendMessage(msg)} disabled={isSending} style={{
                            padding: '6px 16px', borderRadius: '6px', border: 'none',
                            background: '#1D9E75', color: 'white',
                            cursor: 'pointer', fontSize: '12px', fontWeight: '500',
                            opacity: isSending ? 0.7 : 1
                          }}>{isSending ? 'Sending...' : 'Send via Messenger'}</button>
                        ) : msg.phone ? (
                          <a href={`viber://chat?number=+${msg.phone.replace(/\s+/g, '').replace(/^\+/, '')}`}
                            onClick={() => {
                              setTimeout(() => {
                                if (confirm(`Did you send this message to ${msg.client_name} in Viber?`)) {
                                  markViberSent(msg)
                                }
                              }, 800)
                            }}
                            style={{
                              padding: '6px 16px', borderRadius: '6px', border: 'none',
                              background: '#7360F2', color: 'white',
                              cursor: 'pointer', fontSize: '12px', fontWeight: '500',
                              textDecoration: 'none', display: 'inline-block'
                            }}>Open in Viber</a>
                        ) : (
                          <button disabled style={{
                            padding: '6px 16px', borderRadius: '6px', border: 'none',
                            background: '#ddd', color: 'white',
                            cursor: 'not-allowed', fontSize: '12px'
                          }}>No contact linked</button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}