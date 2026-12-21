import type { ByteLink } from '../flasher'

/**
 * Simulateur du bootloader SAM-BA (UF2 Bootloader Seeed XIAO) : reproduit le moniteur sam_ba_monitor.c
 * (lecture des nombres hexa, « , », lettre de commande, « # » exécute ; S suivi des octets bruts).
 * Sert au mode Démo et aux tests ; `flash` expose la mémoire programmée.
 */
export interface SambaSim extends ByteLink {
  flash: Uint8Array
  resetCount: number
}

export function createSambaSim(opts: { version?: string; corrupt?: boolean; eraseMs?: number } = {}): SambaSim {
  const version = opts.version ?? 'v3.7.0 [Arduino:XYZ] Dec 21 2026 12:00:00'
  const flash = new Uint8Array(0x40000).fill(0xff)
  flash.fill(0xaa, 0, 0x2000) // bootloader (doit rester intact)
  const ram = new Uint8Array(0x8000)
  let num = 0
  let first = 0
  let command = ''
  let binLeft = 0 // octets binaires attendus après S
  let binAddr = 0
  let src = 0
  let closed = false

  const reply = (s: string) => {
    const b = new TextEncoder().encode(s)
    setTimeout(() => !closed && sim.onData(b), 2)
  }
  const ramIdx = (addr: number) => {
    const i = addr - 0x20000000
    if (i < 0 || i >= ram.length) throw new Error(`accès RAM hors limites ${addr.toString(16)}`)
    return i
  }
  const crc16 = (d: Uint8Array) => {
    let c = 0
    for (const b of d) {
      c ^= b << 8
      for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff
    }
    return c
  }

  const exec = async () => {
    switch (command) {
      case 'N': reply('\n\r'); break
      case 'V': reply(version + '\n\r'); break
      case 'S': binAddr = first; binLeft = num; break
      case 'X': {
        await new Promise((r) => setTimeout(r, opts.eraseMs ?? 300))
        flash.fill(0xff, num) // comme le vrai moniteur : aucune protection logicielle
        reply('X\n\r')
        break
      }
      case 'Y':
        if (num === 0) src = first
        else {
          const data = ram.slice(ramIdx(src), ramIdx(src) + num)
          if (opts.corrupt) data[0] ^= 0xff
          for (let i = 0; i < data.length; i++) flash[first + i] &= data[i] // programmation flash : 1 -> 0
        }
        reply('Y\n\r')
        break
      case 'Z':
        reply('Z' + crc16(flash.subarray(first, first + num)).toString(16).toUpperCase().padStart(8, '0') + '#\n\r')
        break
      case 'W':
        if (first === 0xe000ed0c && num === 0x05fa0004) {
          sim.resetCount++
          setTimeout(() => { closed = true }, 10) // la carte redémarre : le port disparaît
        }
        break
    }
  }

  const sim: SambaSim = {
    flash,
    resetCount: 0,
    onData: () => {},
    async write(d) {
      if (closed) throw new Error('port fermé (carte redémarrée)')
      for (let k = 0; k < d.length; k++) {
        const c = d[k]
        if (binLeft > 0) { ram[ramIdx(binAddr++)] = c; binLeft--; continue }
        const ch = String.fromCharCode(c)
        if (/[0-9a-fA-F]/.test(ch)) { num = ((num << 4) | parseInt(ch, 16)) >>> 0; continue }
        if (ch === ',') { first = num; num = 0; continue }
        if (ch === '#') { await exec(); command = ''; num = 0; continue }
        command = ch; num = 0
      }
    },
    async close() { closed = true },
  }
  return sim
}
