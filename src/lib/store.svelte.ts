import {
  RegulatorClient, applySettings, readMeasures, readSettings, readSwitches, scanI2c, toggleCmd,
  type AlertState, type Live, type Sample, type SettingsValues, type SwitchState,
} from './protocol'
import { openSerial } from './transports/webserial'
import { createSimulator } from './transports/simulator'
import { clearSession, loadSession, saveSession } from './history'

export type Status = 'disconnected' | 'connecting' | 'connected'

const POLL_MS = 5000
const MAX_FAILS = 3
const SAVED_KEY = 'regulator.settingsBeforeFlash'

/** Réglages sauvegardés avant une mise à jour du firmware (le flashage efface la mémoire de réglages). */
export interface SavedSettings {
  at: number // date (ms)
  firmware: string
  values: SettingsValues
}

function loadSaved(): SavedSettings | null {
  try {
    const s = localStorage.getItem(SAVED_KEY)
    return s ? (JSON.parse(s) as SavedSettings) : null
  } catch {
    return null
  }
}

class AppState {
  status = $state<Status>('disconnected')
  demo = $state(false)
  error = $state('')
  firmware = $state('')
  live = $state<Live | null>(null)
  sw = $state<SwitchState>({
    usable: [false, false, false], auto: [true, true, true], on: [false, false, false],
  })
  alert = $state<AlertState>({ on: false, reason: '' })
  history = $state.raw<Sample[]>([])
  rev = $state(0) // incrémenté à chaque nouvel échantillon (déclenche les graphiques)
  settings = $state<SettingsValues | null>(null)
  scan = $state<number[] | null>(null)
  savedSettings = $state<SavedSettings | null>(loadSaved())
  flashing = $state(false) // mise à jour du firmware en cours (connexion bloquée)

  private client: RegulatorClient | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private fails = 0
  private unsaved = 0
  private running = false

  constructor() {
    loadSession().then((s) => {
      if (s.length && !this.history.length) {
        this.history = s
        this.rev++
      }
    })
    // Fermeture / rechargement de la page : libérer explicitement le port COM (et sauver la session)
    addEventListener('pagehide', () => void this.disconnect())
  }

  get connected() {
    return this.status === 'connected'
  }

  async connect(opts: { demo?: boolean; choosePort?: boolean } = {}) {
    if (this.status !== 'disconnected' || this.flashing) return
    this.status = 'connecting'
    this.error = ''
    this.demo = !!opts.demo
    try {
      const transport = opts.demo ? createSimulator(20) : await openSerial(opts.choosePort)
      transport.onClose = () => this.handleClosed()
      const client = new RegulatorClient(transport)
      this.client = client
      await client.handshake()
      this.firmware = await client.query('V')
      this.status = 'connected'
      this.fails = 0
      this.running = true
      await this.poll()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
      if (e instanceof DOMException && e.name === 'NotFoundError') this.error = '' // sélecteur annulé
      await this.disconnect()
    }
  }

  async disconnect() {
    this.running = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const c = this.client
    this.client = null
    if (c) await c.close().catch(() => {})
    this.status = 'disconnected'
    this.live = null
    this.settings = null
    void saveSession(this.history)
  }

  private handleClosed() {
    if (this.client) {
      this.error = this.error || 'Connexion perdue.'
      void this.disconnect()
    }
  }

  private async poll() {
    if (!this.running || !this.client) return
    const c = this.client
    try {
      // un relevé = une transaction : mesures et états des voies forment un instantané cohérent
      const { live, sw, alert } = await c.exclusive(async (io) => ({
        live: await readMeasures(io),
        ...(await readSwitches(io)),
      }))
      this.sw = sw
      this.alert = alert
      live.sw = sw.on.map((b) => (b ? 1 : 0)) as [number, number, number]
      this.live = live
      const { alt: _alt, ...sample } = live
      this.history = [...this.history, sample]
      this.rev++
      if (++this.unsaved >= 12) {
        this.unsaved = 0
        void saveSession(this.history)
      }
      this.fails = 0
    } catch (e) {
      if (!this.running) return
      if (++this.fails >= MAX_FAILS) {
        this.error = e instanceof Error ? e.message : String(e)
        await this.disconnect()
        return
      }
    }
    if (this.running) this.timer = setTimeout(() => void this.poll(), this.demo ? 1500 : POLL_MS)
  }

  /** Relit immédiatement les voies (hors transaction). */
  async refreshSwitches() {
    if (!this.client) return
    const r = await this.client.exclusive((io) => readSwitches(io))
    this.sw = r.sw
    this.alert = r.alert
  }

  /** Envoie une bascule puis relit les voies dans la même transaction (sémaphore tenu). */
  private async sendThenRead(cmd: string) {
    if (!this.client) return
    const r = await this.client.exclusive(async (io) => {
      await io.send(cmd)
      return readSwitches(io)
    })
    this.sw = r.sw
    this.alert = r.alert
  }

  toggleMode(n: number) {
    return this.sendThenRead(toggleCmd.mode(n))
  }

  async toggleState(n: number) {
    const i = n - 1
    if (this.sw.auto[i] || !this.sw.usable[i]) return
    await this.sendThenRead(toggleCmd.state(n))
  }

  async loadSettings() {
    if (!this.client) return
    this.settings = await this.client.exclusive((io) => readSettings(io))
  }

  async saveSettings(next: SettingsValues): Promise<number> {
    if (!this.client || !this.settings) return 0
    const before = this.settings
    // écriture + relecture sans qu'un relevé automatique ne s'intercale
    const { n, fresh, r } = await this.client.exclusive(async (io) => {
      const n = await applySettings(io, before, next)
      return { n, fresh: await readSettings(io), r: await readSwitches(io) }
    })
    this.settings = fresh
    this.sw = r.sw
    this.alert = r.alert
    return n
  }

  async doScan() {
    if (this.client) this.scan = await this.client.exclusive((io) => scanI2c(io))
  }

  async restoreDefaults() {
    if (!this.client) return
    const { fresh, r } = await this.client.exclusive(async (io) => {
      await io.send('RESDEF')
      return { fresh: await readSettings(io), r: await readSwitches(io) }
    })
    this.settings = fresh
    this.sw = r.sw
    this.alert = r.alert
  }

  async resetMcu() {
    await this.client?.send('RESETMCU')
    await this.disconnect()
  }

  raw(cmd: string) {
    if (!this.client) return Promise.resolve('Non connecté')
    return this.client.raw(cmd.replace(/^<|>$/g, ''))
  }

  // ───────────── Mise à jour du firmware ─────────────

  /**
   * Avant flashage : sauvegarde (facultative) des réglages actuels du boîtier, puis libération du port.
   * Renvoie true si une sauvegarde a été faite.
   */
  async prepareFirmwareUpdate(keepSettings: boolean): Promise<boolean> {
    let saved = false
    if (keepSettings && this.client && this.connected) {
      const values = await this.client.exclusive((io) => readSettings(io))
      this.savedSettings = { at: Date.now(), firmware: this.firmware, values }
      localStorage.setItem(SAVED_KEY, JSON.stringify(this.savedSettings))
      saved = true
    }
    await this.disconnect()
    return saved
  }

  /** Après flashage et reconnexion : renvoie au boîtier les réglages sauvegardés. */
  async restoreSavedSettings(): Promise<number> {
    if (!this.client || !this.savedSettings) return 0
    if (!this.settings) await this.loadSettings()
    const n = await this.saveSettings({ ...this.settings!, ...this.savedSettings.values })
    this.discardSavedSettings()
    return n
  }

  discardSavedSettings() {
    this.savedSettings = null
    localStorage.removeItem(SAVED_KEY)
  }

  async resetHistory() {
    this.history = []
    this.rev++
    await clearSession()
  }
}

export const app = new AppState()
