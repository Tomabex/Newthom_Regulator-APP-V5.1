import type { Transport } from '../protocol'

/* Types minimaux de l'API Web Serial (absents de lib.dom). */
interface SerialPortLike {
  open(o: { baudRate: number }): Promise<void>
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
