// Groups clients who share a parent/guardian, so siblings get ONE message.
//
// Two clients count as the same guardian when they share ANY of:
//   - Messenger ID (psid)
//   - phone number (last 10 digits)
//   - Facebook account name
// Links chain: if A and B share a phone, and B and C share a Messenger ID,
// all three are grouped together.
//
// Returns [{ client_name: 'Juan Dela Cruz & Maria Dela Cruz', names: [...], psid }]
// in the same order the clients first appear in `clientNames`.

const SEPARATOR = ' & '

const phoneKey = p => {
  const digits = String(p || '').replace(/\D/g, '')
  return digits.length >= 10 ? digits.slice(-10) : ''
}
const fbKey = f => {
  const v = String(f || '').trim().toLowerCase()
  return v.length > 2 && v !== 'n/a' && v !== 'none' ? v : ''
}

export function groupByGuardian(clientNames, clients) {
  const names = [...new Set(clientNames.filter(Boolean))]
  const byName = Object.fromEntries(clients.map(c => [c.name, c]))

  // Union-find over client names
  const parent = Object.fromEntries(names.map(n => [n, n]))
  const find = n => (parent[n] === n ? n : (parent[n] = find(parent[n])))
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra }

  const firstOwner = {} // 'psid:123' / 'phone:9171234567' / 'fb:jane doe' -> first client name with it
  names.forEach(name => {
    const c = byName[name] || {}
    const keys = [
      c.psid ? `psid:${String(c.psid).trim()}` : '',
      phoneKey(c.phone) ? `phone:${phoneKey(c.phone)}` : '',
      fbKey(c.fb_account) ? `fb:${fbKey(c.fb_account)}` : '',
    ].filter(Boolean)
    keys.forEach(k => {
      if (firstOwner[k]) union(firstOwner[k], name)
      else firstOwner[k] = name
    })
  })

  const groups = new Map()
  names.forEach(name => {
    const root = find(name)
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root).push(name)
  })

  return [...groups.values()].map(group => ({
    client_name: group.join(SEPARATOR),
    names: group,
    psid: group.map(n => byName[n]?.psid).find(Boolean) || '',
  }))
}

// First child's name from a (possibly grouped) draft name — for looking up phone etc.
export function firstClientName(draftName) {
  return String(draftName || '').split(SEPARATOR)[0]
}