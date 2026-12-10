'use client'
import { useState, useEffect } from 'react'
import { fetchJSON, saveJSON } from '../lib/fetchJSON'
import { groupByGuardian } from '../lib/guardians'
import { uploadPicture } from '../lib/pictures'

// 📣 Announcement: one draft per parent, for every client with at least one
// slot in the master schedule (clients marked active but with no fixed
// schedule are skipped). Siblings are grouped. Optional picture.
// For advisories and special announcements only — never promotional.

const DEFAULT_MESSAGE = `*ANNOUNCEMENT*\n\n[Write the announcement here]\n\nThank you! 💙💛`

export default function AnnouncementModal({ clients, onClose, onCreated }) {
  const [groups, setGroups] = useState(null)       // null = loading
  const [loadError, setLoadError] = useState(false)
  const [excluded, setExcluded] = useState(new Set()) // client_name of unticked groups
  const [message, setMessage] = useState(DEFAULT_MESSAGE)
  const [pictureFile, setPictureFile] = useState(null)
  const [picturePreview, setPicturePreview] = useState(null)
  const [saving, setSaving] = useState('')         // '' | 'Uploading picture…' | 'Creating drafts…'
  const [search, setSearch] = useState('')

  async function loadRecipients() {
    setLoadError(false)
    setGroups(null)
    const json = await fetchJSON('/api/master')
    if (!json.success) { setLoadError(true); return }
    const scheduled = [...new Set(json.data.map(m => m.client_name).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b))
    setGroups(groupByGuardian(scheduled, clients))
  }

  useEffect(() => { loadRecipients() }, [])

  const chosen = (groups || []).filter(g => !excluded.has(g.client_name))
  const clientCount = chosen.reduce((n, g) => n + g.names.length, 0)
  const visible = (groups || []).filter(g => !search || g.client_name.toLowerCase().includes(search.toLowerCase()))

  function toggle(name) {
    setExcluded(prev => {
      const next = new Set(prev)
      next.has(name) ? next.delete(name) : next.add(name)
      return next
    })
  }

  async function create() {
    if (chosen.length === 0) return alert('Tick at least one recipient.')
    if (!message.trim() || message.includes('[Write the announcement here]')) return alert('Please write the announcement first.')
    if (!confirm(`Create announcement drafts for ${chosen.length} parent${chosen.length !== 1 ? 's' : ''} (${clientCount} client${clientCount !== 1 ? 's' : ''})?`)) return

    let imageUrl = ''
    if (pictureFile) {
      setSaving('Uploading picture…')
      try {
        imageUrl = await uploadPicture(pictureFile)
      } catch (err) {
        setSaving('')
        return alert(`Couldn't upload the picture: ${err.message}\n\nNo drafts were created. Try again, or remove the picture.`)
      }
    }

    setSaving('Creating drafts…')
    const json = await saveJSON('/api/messages', 'POST', {
      action: 'create_drafts_bulk',
      image_url: imageUrl,
      drafts: chosen.map(g => ({ client_name: g.client_name, psid: g.psid, type: 'announcement', message }))
    }, 'Creating announcement drafts')
    setSaving('')
    if (json.success) onCreated(json.count)
  }

  const box = { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }

  return (
    <div style={box}>
      <div style={{ background: 'white', borderRadius: '12px', padding: '1.5rem', width: '560px', maxWidth: '100%', maxHeight: '92vh', overflowY: 'auto', boxSizing: 'border-box' }}>
        <h3 style={{ margin: '0 0 0.25rem', color: '#0f4c81', fontSize: '16px' }}>📣 Announcement</h3>
        <p style={{ margin: '0 0 12px', fontSize: '12px', color: '#888' }}>
          For clients with a fixed schedule. Siblings get one message. For advisories and special announcements only.
        </p>

        <textarea value={message} onChange={e => setMessage(e.target.value)} rows={7}
          style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid #ddd', fontSize: '14px', boxSizing: 'border-box', resize: 'vertical', lineHeight: '1.6', marginBottom: '10px', fontFamily: 'inherit' }} />

        <div style={{ marginBottom: '14px', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          {pictureFile ? (
            <>
              <img src={picturePreview} alt="Picture to attach" style={{ width: '64px', height: '64px', objectFit: 'cover', borderRadius: '6px', border: '1px solid #e0e0e0' }} />
              <span style={{ fontSize: '12px', color: '#555', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pictureFile.name}</span>
              <button onClick={() => { setPictureFile(null); setPicturePreview(null) }} style={{ padding: '4px 10px', borderRadius: '6px', border: '1px solid #ddd', background: 'white', cursor: 'pointer', fontSize: '12px' }}>Remove</button>
            </>
          ) : (
            <label style={{ padding: '6px 12px', borderRadius: '6px', border: '1px dashed #0f4c81', color: '#0f4c81', cursor: 'pointer', fontSize: '12px', fontWeight: '500' }}>
              📎 Attach picture (optional)
              <input type="file" accept="image/jpeg,image/png,image/webp" style={{ display: 'none' }}
                onChange={e => {
                  const file = e.target.files?.[0]
                  if (file) { setPictureFile(file); setPicturePreview(URL.createObjectURL(file)) }
                }} />
            </label>
          )}
        </div>

        <div style={{ border: '1px solid #e0e0e0', borderRadius: '8px', marginBottom: '14px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', borderBottom: '1px solid #f0f0f0', background: '#f8f9fa', borderRadius: '8px 8px 0 0' }}>
            <strong style={{ fontSize: '12px', color: '#333' }}>
              {groups ? `${chosen.length} parent${chosen.length !== 1 ? 's' : ''} · ${clientCount} client${clientCount !== 1 ? 's' : ''}` : 'Recipients'}
            </strong>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search…" aria-label="Search recipients"
                style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #ddd', fontSize: '12px', width: '120px' }} />
              <button onClick={() => setExcluded(new Set())} style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #ddd', background: 'white', cursor: 'pointer', fontSize: '11px' }}>All</button>
              <button onClick={() => setExcluded(new Set((groups || []).map(g => g.client_name)))} style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #ddd', background: 'white', cursor: 'pointer', fontSize: '11px' }}>None</button>
            </div>
          </div>
          <div style={{ maxHeight: '220px', overflowY: 'auto', padding: '4px 10px' }}>
            {loadError ? (
              <div style={{ padding: '1rem', textAlign: 'center', fontSize: '13px', color: '#791F1F' }}>
                Couldn't load the schedule. <button onClick={loadRecipients} style={{ background: 'none', border: 'none', color: '#0f4c81', textDecoration: 'underline', cursor: 'pointer', fontSize: 'inherit' }}>Tap to retry</button>
              </div>
            ) : !groups ? (
              <div style={{ padding: '1rem', textAlign: 'center', fontSize: '13px', color: '#999' }}>Loading recipients…</div>
            ) : visible.map(g => (
              <label key={g.client_name} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 0', fontSize: '13px', cursor: 'pointer', borderBottom: '1px solid #f6f6f6' }}>
                <input type="checkbox" checked={!excluded.has(g.client_name)} onChange={() => toggle(g.client_name)} style={{ width: '16px', height: '16px' }} />
                <span style={{ flex: 1 }}>{g.client_name}</span>
                {g.names.length > 1 && <span style={{ fontSize: '10px', fontWeight: '700', background: '#E6F1FB', color: '#0f4c81', borderRadius: '4px', padding: '1px 5px' }}>{g.names.length} siblings</span>}
                {!g.psid && <span style={{ fontSize: '10px', color: '#999' }}>no Messenger</span>}
              </label>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
          <button onClick={onClose} disabled={!!saving} style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #ddd', cursor: 'pointer', background: 'white' }}>Cancel</button>
          <button onClick={create} disabled={!!saving || !groups} style={{
            padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#0f4c81', color: 'white',
            cursor: 'pointer', fontWeight: '500', opacity: saving || !groups ? 0.6 : 1
          }}>{saving || `Create ${chosen.length} draft${chosen.length !== 1 ? 's' : ''}`}</button>
        </div>
      </div>
    </div>
  )
}