/**
 * Bytes from the serial "send raw bytes" input (electerm common/serial-input.js).
 * hex: `1B 41 0d`, `0x1b,0x41`, `1B410D` / dec: `27 65 13` / bin: `00011011`
 * ascii: text with \r \n \t \\ \xHH escapes. Throws on invalid input.
 */
const bases = { hex: 16, dec: 10, bin: 2 }
const digits = { hex: /^[0-9a-f]+$/i, dec: /^[0-9]+$/, bin: /^[01]+$/ }

export function parseSerialInput (text: string, format: 'hex' | 'dec' | 'bin' | 'ascii'): number[] {
  if (format === 'ascii') {
    const map: Record<string, string> = { r: '\r', n: '\n', t: '\t', '\\': '\\' }
    const s = text.replace(/\\(x[0-9a-fA-F]{2}|[rnt\\])/g, (_, c: string) => map[c] ?? String.fromCharCode(parseInt(c.slice(1), 16)))
    return [...s].map(c => {
      const b = c.charCodeAt(0)
      if (b > 255) throw new Error(`not a byte: ${c}`)
      return b
    })
  }
  const res: number[] = []
  for (let tk of text.trim().split(/[\s,;]+/).filter(Boolean)) {
    if (format === 'hex') tk = tk.replace(/^0x/i, '')
    else if (format === 'bin') tk = tk.replace(/^0b/i, '')
    if (!digits[format].test(tk)) throw new Error(`invalid ${format}: ${tk}`)
    if (format === 'hex' && tk.length > 2 && tk.length % 2) throw new Error(`odd number of hex digits: ${tk}`)
    for (const p of format === 'hex' && tk.length > 2 ? tk.match(/.{1,2}/g)! : [tk]) {
      const b = parseInt(p, bases[format])
      if (b > 255) throw new Error(`not a byte: ${p}`)
      res.push(b)
    }
  }
  return res
}
