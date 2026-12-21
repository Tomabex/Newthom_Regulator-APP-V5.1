import type { Transport } from '../protocol'
import type { ByteLink } from '../flasher'

/* Types minimaux de l'API Web Serial (absents de lib.dom). */
export interface SerialPortLike {
  open(o: { baudRate: number; bufferSize?: number }): Promise<void>
  close(): Promise<void>
  setSignals(s: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>
  readable: ReadableStream<Uint8Array> | null
  writable: WritableStream<Uint8Array> | null
  getInfo(): { usbVendorId?: number; usbProductId?: number }
}
interface SerialLike {
  getPorts(): Promise<SerialPortLike[]>
  requestPort(o?: object): Promise<SerialPortLike>
  addEventListener(t: 'disconnect', cb: (e: Event & { target: SerialPortLike }) => void): void
}
const serial = (): SerialLike | undefined => (navigator as unknown as { serial?: SerialLike }).serial

export const webSerialSupported = () => !!serial()

const LAST_KEY = 'regulator.lastPort'

/** Ouvre un port : réutilise un port déjà autorisé, sinon ouvre le sélecteur du navigateur. */
export async function openSerial(forceChoose = false): Promise<Transport> {
  const s = serial()
  if (!s) throw new Error('Web Serial indisponible : utilisez Chrome ou Edge.')

  let port: SerialPortLike | undefined
  if (!forceChoose) {
    const granted = await s.getPorts()
    const last = localStorage.getItem(LAST_KEY)
    port = granted.find((p) => {
      const i = p.getInfo()
      return last && `${i.usbVendorId}:${i.usbProductId}` === last
    }) ?? (granted.length === 1 ? granted[0] : undefined)
  }
  if (!port) port = await s.requestPort()

  await port.open({ baudRate: 9600 }) // 8N1, sans contrôle de flux (défaut)
  await port.setSignals({ dataTerminalReady: true, requestToSend: true })
  const i = port.getInfo()
  localStorage.setItem(LAST_KEY, `${i.usbVendorId}:${i.usbProductId}`)

  const reader = port.readable!.getReader()
  const writer = port.writable!.getWriter()
  const enc = new TextEncoder()
  const dec = new TextDecoder()
  let closed = false

  const t: Transport = {
    onData: () => {},
    onClose: () => {},
    async write(d) {
      await writer.write(enc.encode(d))
    },
    async close() {
      if (closed) return
      closed = true
      try { await reader.cancel() } catch { /* déjà fermé */ }
      try { reader.releaseLock(); writer.releaseLock() } catch { /* ignore */ }
      try { await port!.close() } catch { /* ignore */ }
      t.onClose()
    },
  }

  ;(async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        if (value) t.onData(dec.decode(value, { stream: true }))
      }
    } catch { /* câble débranché */ }
    if (!closed) {
      closed = true
      try { reader.releaseLock(); writer.releaseLock() } catch { /* ignore */ }
      try { await port!.close() } catch { /* ignore */ }
      t.onClose()
    }
  })()

  return t
}

// ───────────────────────── Mise à jour du firmware (bootloader SAM-BA) ─────────────────────────

const SEEED_VID = 0x2886
const XIAO_BOOT_PID = 0x002f // XIAO SAMD21 : application 0x802F, bootloader 0x002F
const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms))

function lastAppIds(): { vid?: number; pid?: number } {
  const last = localStorage.getItem(LAST_KEY)
  if (!last) return {}
  const [vid, pid] = last.split(':').map(Number)
  return { vid, pid }
}

/** Port de l'application (dernier port utilisé par la PWA), parmi les ports déjà autorisés. */
async function findAppPort(): Promise<SerialPortLike | undefined> {
  const s = serial()
  if (!s) return undefined
  const { vid, pid } = lastAppIds()
  return (await s.getPorts()).find((p) => {
    const i = p.getInfo()
    return i.usbVendorId === vid && i.usbProductId === pid
  })
}

/**
 * « Touch 1200 bauds » : ouverture du port de l'application à 1200 bauds puis fermeture DTR bas.
 * Le core Arduino SAMD redémarre alors la carte dans son bootloader (comme PlatformIO / l'IDE Arduino).
 * Renvoie false si le port de l'application n'est pas disponible (carte déjà en bootloader, ou jamais connectée).
 */
export async function touchToBootloader(): Promise<boolean> {
  const port = await findAppPort()
  if (!port) return false
  try {
    await port.open({ baudRate: 1200 })
    await port.setSignals({ dataTerminalReady: false, requestToSend: false })
    await sleepMs(100)
    await port.close()
  } catch {
    try { await port.close() } catch { /* ignore */ }
    return false
  }
  return true
}

// Détection automatique stricte (VID Seeed + PID bootloader XIAO SAMD21) : d'autres cartes Seeed
// (XIAO ESP32…) partagent le VID. Le port est de toute façon validé par la réponse « V » avant effacement.
function isBootloaderPort(p: SerialPortLike): boolean {
  const i = p.getInfo()
  return i.usbVendorId === SEEED_VID && i.usbProductId === XIAO_BOOT_PID
}

/** Attend l'apparition du port du bootloader parmi les ports déjà autorisés (sans sélecteur). */
export async function waitBootloaderPort(timeoutMs = 6000): Promise<SerialPortLike | undefined> {
  const s = serial()
  if (!s) return undefined
  const deadline = Date.now() + timeoutMs
  do {
    const p = (await s.getPorts()).find(isBootloaderPort)
    if (p) return p
    await sleepMs(300)
  } while (Date.now() < deadline)
  return undefined
}

/** Sélecteur du navigateur filtré sur Seeed (doit être appelé depuis un clic : geste utilisateur). */
export async function requestBootloaderPort(): Promise<SerialPortLike> {
  const s = serial()
  if (!s) throw new Error('Web Serial indisponible : utilisez Chrome ou Edge.')
  return s.requestPort({ filters: [{ usbVendorId: SEEED_VID }] })
}

/** Ouvre le port du bootloader en liaison binaire. */
export async function openByteLink(port: SerialPortLike): Promise<ByteLink> {
  await port.open({ baudRate: 921600, bufferSize: 8192 }) // USB CDC : le débit n'a pas d'effet réel
  const reader = port.readable!.getReader()
  const writer = port.writable!.getWriter()
  let closed = false
  const link: ByteLink = {
    onData: () => {},
    async write(d) {
      await writer.write(d)
    },
    async close() {
      if (closed) return
      closed = true
      try { await reader.cancel() } catch { /* déjà fermé */ }
      try { reader.releaseLock(); writer.releaseLock() } catch { /* ignore */ }
      try { await port.close() } catch { /* ignore (carte déjà redémarrée) */ }
    },
  }
  ;(async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        if (value) link.onData(value)
      }
    } catch { /* port disparu (reset de la carte) */ }
  })()
  return link
}
