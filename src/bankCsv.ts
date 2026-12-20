export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"'
        index += 1
      } else if (character === '"') quoted = false
      else field += character
    } else if (character === '"' && field.length === 0) quoted = true
    else if (character === ',') {
      row.push(field.trim())
      field = ''
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1
      row.push(field.trim())
      if (row.some((cell) => cell.length > 0)) rows.push(row)
      row = []
      field = ''
    } else field += character
  }
  if (quoted) throw new Error('The CSV contains an unclosed quoted field.')
  if (field.length || row.length) {
    row.push(field.trim())
    if (row.some((cell) => cell.length > 0)) rows.push(row)
  }
  if (rows.length < 2) throw new Error('The CSV must include a header row and at least one transaction.')
  const width = rows[0].length
  if (rows.some((entry) => entry.length !== width)) throw new Error('The CSV has rows with different numbers of columns.')
  return rows
}

export function parseBankDate(value: string) {
  const input = value.trim()
  const iso = input.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  const local = input.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  const parts = iso
    ? [Number(iso[1]), Number(iso[2]), Number(iso[3])]
    : local ? [Number(local[3]), Number(local[2]), Number(local[1])] : null
  if (!parts) return null
  const [year, month, day] = parts
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function parseBankAmount(value: string) {
  const normalized = value.trim().replace(/[₹$€£,\s]/g, '').replace(/^\((.+)\)$/, '-$1')
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(normalized)) return null
  const amount = Number(normalized)
  return Number.isFinite(amount) && amount !== 0 ? amount : null
}

export async function bankFingerprint(fields: { date: string; description: string; amount: number; reference: string }) {
  const normalized = [fields.date, fields.description.trim().toLocaleLowerCase().replace(/\s+/g, ' '), fields.amount.toFixed(2), fields.reference.trim().toLocaleLowerCase()].join('|')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
