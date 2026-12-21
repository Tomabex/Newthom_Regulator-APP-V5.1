// Mise à jour du firmware par le bootloader SAM-BA (UF2 Bootloader Seeed, XIAO SAMD21 / ATSAMD21G18).
// Même séquence que bossac (PlatformIO) : N# / V# -> X (effacement) -> S + Y (écriture) -> Z (CRC) -> reset.
// Indépendant du navigateur : la liaison est une ByteLink (Web Serial, ou simulateur pour la démo / les tests).

/** Liaison binaire avec le bootloader (octets bruts). */
export interface ByteLink {
  write(data: Uint8Array): Promise<void>
  onData: (chunk: Uint8Array) => void
  close(): Promise<void>
}

// ── Carte : ATSAMD21G18 (256 Ko de flash, 32 Ko de RAM), bootloader 8 Ko protégé ──
export const APP_START = 0x2000 // le bootloader occupe 0x0000-0x1FFF : jamais touché
export const FLASH_END = 0x40000
const RAM_START = 0x20000000
const RAM_END = 0x20008000
const PAGE = 64 // page flash (écriture)
const RAM_BUF = 0x20004100 // tampon RAM (zone « user » de bossac, hors pile et hors 0x20006000 du bootloader)
const CHUNK = 1024 // octets par cycle S + Y (multiple de PAGE)
const AIRCR = 0xe000ed0c // reset logiciel Cortex-M0+
const AIRCR_RESET = 0x05fa0004

// ───────────────────────── Vérification du fichier ─────────────────────────

export interface FirmwareInfo {
  ok: boolean
  error?: string
  size: number
  stack: number // pointeur de pile initial (vecteur 0)
  reset: number // adresse du Reset_Handler (vecteur 1)
}

const hex = (n: number, d = 8) => '0x' + (n >>> 0).toString(16).toUpperCase().padStart(d, '0')

/** Contrôle qu'un .bin est bien une application SAMD21 compilée pour l'adresse 0x2000 (bootloader 8 Ko). */
export function checkFirmware(bin: Uint8Array): FirmwareInfo {
  const info: FirmwareInfo = { ok: false, size: bin.length, stack: 0, reset: 0 }
  if (bin.length < 1024) return { ...info, error: 'Fichier trop petit pour un firmware.' }
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  if (dv.getUint32(0, true) === 0x0a324655)
    return { ...info, error: 'Fichier .uf2 : choisissez le .bin (.pio/build/seeed_xiao/firmware.bin).' }
  if (bin.length > FLASH_END - APP_START)
    return { ...info, error: `Fichier trop gros (${bin.length} o, max ${FLASH_END - APP_START} o).` }
  info.stack = dv.getUint32(0, true)
  info.reset = dv.getUint32(4, true)
  if (info.stack < RAM_START || info.stack > RAM_END || info.stack % 4)
    return { ...info, error: `Pile initiale ${hex(info.stack)} hors RAM : ce n'est pas un firmware SAMD21.` }
  if (!(info.reset & 1) || info.reset < APP_START || info.reset >= APP_START + bin.length)
    return { ...info, error: `Vecteur de reset ${hex(info.reset)} invalide : firmware non prévu pour 0x2000 (bootloader 8 Ko) ?` }
  return { ...info, ok: true }
}

/** CRC-16/XMODEM (poly 0x1021, init 0) : celui du bootloader (commande Z) et de bossac. */
export function crc16(data: Uint8Array, crc = 0): number {
  for (const b of data) {
    crc ^= b << 8
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}

// ───────────────────────── Protocole SAM-BA ─────────────────────────

const enc = new TextEncoder()
const h8 = (n: number) => (n >>> 0).toString(16).toUpperCase().padStart(8, '0')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class Samba {
  private buf = new Uint8Array(0)
  private wake: (() => void) | null = null
  ext = { erase: false, write: false, crc: false }
  version = ''

  constructor(private link: ByteLink) {
    link.onData = (c) => {
      const b = new Uint8Array(this.buf.length + c.length)
      b.set(this.buf)
      b.set(c, this.buf.length)
      this.buf = b
      this.wake?.()
    }
  }

  /** Commande texte, envoyée seule (le bootloader se trompe si commande et données binaires partagent un paquet USB). */
  private async cmd(s: string) {
    await this.link.write(enc.encode(s))
  }

  /** Lit jusqu'à la séquence « \n\r » (fin de réponse texte du bootloader). */
  private async readLine(timeoutMs: number, what: string): Promise<string> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      for (let i = 0; i + 1 < this.buf.length; i++) {
        if (this.buf[i] === 0x0a && this.buf[i + 1] === 0x0d) {
          const line = new TextDecoder().decode(this.buf.slice(0, i))
          this.buf = this.buf.slice(i + 2)
          return line
        }
      }
      const left = deadline - Date.now()
      if (left <= 0) throw new Error(`Pas de réponse du bootloader (${what}).`)
      await new Promise<void>((res) => {
        const t = setTimeout(res, left)
        this.wake = () => { clearTimeout(t); res() }
      })
      this.wake = null
    }
  }

  private async expect(letter: string, timeoutMs: number, what: string) {
    const line = await this.readLine(timeoutMs, what)
    if (!line.endsWith(letter)) throw new Error(`Réponse inattendue du bootloader (${what}) : « ${line} »`)
  }

  /** Mode binaire + version ; vérifie le support des commandes étendues X / Y (Z optionnel). */
  async init() {
    await this.cmd('N#')
    await sleep(150)
    this.buf = new Uint8Array(0) // « \n\r » éventuel du mode N
    await this.cmd('V#')
    this.version = (await this.readLine(1500, 'version')).replace(/[^\x20-\x7e]/g, '').trim()
    const m = /\[Arduino:([A-Z]*)\]/.exec(this.version)
    const flags = m ? m[1] : ''
    this.ext = { erase: flags.includes('X'), write: flags.includes('Y'), crc: flags.includes('Z') }
    if (!this.ext.erase || !this.ext.write)
      throw new Error(`Bootloader non compatible (« ${this.version} ») : commandes étendues X/Y absentes.`)
  }

  /** Efface la flash de `addr` jusqu'à la fin (refusé sous APP_START : le bootloader n'est jamais effacé). */
  async eraseFrom(addr: number) {
    if (addr < APP_START) throw new Error(`Effacement refusé sous ${hex(APP_START)}.`)
    await this.cmd(`X${h8(addr)}#`)
    await this.expect('X', 30000, 'effacement')
  }

  /** Copie `data` en RAM (S) puis la programme en flash à `dst` (Y). */
  async writeFlash(dst: number, data: Uint8Array) {
    if (dst < APP_START || dst + data.length > FLASH_END) throw new Error(`Écriture refusée à ${hex(dst)}.`)
    if (dst % PAGE || data.length % PAGE) throw new Error('Écriture non alignée sur une page.')
    await this.cmd(`S${h8(RAM_BUF)},${h8(data.length)}#`)
    await sleep(2)
    await this.link.write(data)
    await this.cmd(`Y${h8(RAM_BUF)},0#`)
    await this.expect('Y', 2000, 'tampon')
    await this.cmd(`Y${h8(dst)},${h8(data.length)}#`)
    await this.expect('Y', 5000, 'écriture')
  }

  /** CRC-16 calculé par le bootloader sur la flash. */
  async crc(addr: number, size: number): Promise<number> {
    await this.cmd(`Z${h8(addr)},${h8(size)}#`)
    const line = await this.readLine(10000, 'vérification')
    const m = /Z([0-9A-Fa-f]{8})#/.exec(line)
    if (!m) throw new Error(`Réponse CRC inattendue : « ${line} »`)
    return parseInt(m[1], 16) & 0xffff
  }

  /** Reset logiciel (AIRCR) : la carte redémarre sur le nouveau firmware. Pas de réponse. */
  async reset() {
    await this.cmd(`W${h8(AIRCR)},${h8(AIRCR_RESET)}#`)
    await sleep(100)
  }
}

// ───────────────────────── Séquence complète ─────────────────────────

export type FlashStep = 'init' | 'erase' | 'write' | 'verify' | 'reset' | 'done'
export interface FlashProgress { step: FlashStep; done: number; total: number; text: string }

/** Flashe `bin` à 0x2000 puis redémarre la carte. Lève une erreur (en français) en cas d'échec. */
export async function flashFirmware(
  link: ByteLink, bin: Uint8Array, onProgress: (p: FlashProgress) => void = () => {},
): Promise<{ version: string; verified: boolean; size: number }> {
  const fw = checkFirmware(bin)
  if (!fw.ok) throw new Error(fw.error)
  const size = Math.ceil(bin.length / PAGE) * PAGE
  const image = new Uint8Array(size).fill(0xff) // complément de page : 0xFF (= flash effacée)
  image.set(bin)
  const p = (step: FlashStep, done: number, text: string) => onProgress({ step, done, total: size, text })

  const s = new Samba(link)
  p('init', 0, 'Connexion au bootloader…')
  await s.init()

  p('erase', 0, 'Effacement de la flash…')
  await s.eraseFrom(APP_START)

  for (let off = 0; off < size; off += CHUNK) {
    const part = image.subarray(off, Math.min(off + CHUNK, size))
    await s.writeFlash(APP_START + off, part)
    p('write', off + part.length, `Écriture ${Math.round(((off + part.length) / size) * 100)} %`)
  }

  let verified = false
  if (s.ext.crc) {
    p('verify', size, 'Vérification (CRC)…')
    const got = await s.crc(APP_START, size)
    const want = crc16(image)
    if (got !== want)
      throw new Error(`Vérification échouée (CRC carte ${hex(got, 4)} ≠ fichier ${hex(want, 4)}). Recommencez le flashage.`)
    verified = true
  }

  p('reset', size, 'Redémarrage de la carte…')
  await s.reset()
  p('done', size, verified ? 'Firmware flashé et vérifié.' : 'Firmware flashé (vérification CRC non disponible).')
  return { version: s.version, verified, size: bin.length }
}
