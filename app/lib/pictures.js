// Browser-side helpers for announcement pictures.

const MAX_SIDE = 1600

// Shrinks a picture to at most 1600px on its longest side and saves it as a
// JPEG (white background behind any transparency). Typical result: 200–400 KB.
export async function shrinkPicture(file) {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const w = Math.round(bitmap.width * scale)
  const h = Math.round(bitmap.height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(bitmap, 0, 0, w, h)
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  return new File([blob], 'announcement.jpg', { type: 'image/jpeg' })
}

// Shrinks and uploads a picture; returns its public link. Throws with a
// readable message if anything fails.
export async function uploadPicture(file) {
  const small = await shrinkPicture(file)
  const form = new FormData()
  form.append('file', small)
  let json
  try {
    const res = await fetch('/api/pictures', { method: 'POST', body: form })
    json = await res.json()
  } catch {
    throw new Error('No response from the server')
  }
  if (!json.success) throw new Error(json.error || 'Upload failed')
  return json.url
}