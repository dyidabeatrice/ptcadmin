import { put, list, del } from '@vercel/blob'

// Announcement / holiday pictures, stored in Vercel Blob (public links so
// Messenger can fetch them). Only for advisories and special announcements.
//
// Every upload also deletes announcement pictures older than KEEP_DAYS, so the
// store never fills up. Old messages in the Archive then show "picture removed".

const FOLDER = 'announcements/'
const KEEP_DAYS = 90
const MAX_BYTES = 4 * 1024 * 1024
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp']

async function deleteOldPictures() {
  const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000
  let cursor
  const old = []
  do {
    const page = await list({ prefix: FOLDER, cursor, limit: 1000 })
    page.blobs.forEach(b => { if (new Date(b.uploadedAt).getTime() < cutoff) old.push(b.url) })
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  if (old.length) await del(old)
  return old.length
}

export async function POST(request) {
  try {
    const form = await request.formData()
    const file = form.get('file')
    if (!file || typeof file === 'string') return Response.json({ success: false, error: 'No picture received' })
    if (!ALLOWED.includes(file.type)) return Response.json({ success: false, error: 'Please use a JPG, PNG or WebP picture' })
    if (file.size > MAX_BYTES) return Response.json({ success: false, error: 'Picture is too large (max 4 MB)' })

    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
    const blob = await put(`${FOLDER}${Date.now()}.${ext}`, file, {
      access: 'public',
      contentType: file.type,
      addRandomSuffix: true,
    })

    // Clean-up never blocks the upload
    let removed = 0
    try { removed = await deleteOldPictures() } catch (e) { console.error('Picture clean-up failed:', e.message) }

    return Response.json({ success: true, url: blob.url, removed_old: removed })
  } catch (error) {
    return Response.json({ success: false, error: error.message })
  }
}