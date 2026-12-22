// Protocole série du Newthom Regulator V5.x (firmware SAMD21), compatible V5.1 et V5.2-dec26.
// Requête : <CMD> ou <CMD,valeur>   Réponse : valeur#   (les setters ne répondent pas)

export interface Transport {
  write(data: string): Promise<void>
  close(): Promise<void>
  onData: (chunk: string) => void
  onClose: () => void
}

export class TimeoutError extends Error {
  constructor(cmd: string) {
    super(`Pas de réponse du Regulator à <${cmd}>`)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Sémaphore asynchrone FIFO. Avec 1 permis, une seule transaction à la fois utilise le port série
 * (équivalent du SemaphoreSlim(1, 1) de l'application C#).
 */
export class Semaphore {
  private waiters: Array<() => void> = []
  constructor(private permits = 1) {}

  acquire(): Promise<void> {
    if (this.permits > 0) {
      this.permits--
      return Promise.resolve()
    }
    return new Promise((res) => this.waiters.push(res))
  }

  release() {
    const next = this.waiters.shift()
    if (next) next() // le permis passe directement au suivant (ordre d'arrivée)
    else this.permits++
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire()
    try {
      return await fn()
    } finally {
      this.release()
    }
  }
}

/** Opérations série de base. Sur le client elles prennent le sémaphore ; dans `exclusive()` elles ne le reprennent pas. */
export interface Io {
  query(cmd: string, timeoutMs?: number): Promise<string>
  queryMany(cmds: string[], timeoutMs?: number, chunk?: number): Promise<string[]>
  send(cmd: string): Promise<void>
}

export class RegulatorClient implements Io {
  private buf = ''
  private wake: (() => void) | null = null
  private readonly sem = new Semaphore(1)

  constructor(private t: Transport) {
    t.onData = (s) => {
      this.buf += s
      this.wake?.()
    }
  }

  private async readUntil(cmd: string, timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const i = this.buf.indexOf('#')
      if (i >= 0) {
        const out = this.buf.slice(0, i)
        this.buf = this.buf.slice(i + 1)
        return out.trim()
      }
      const left = deadline - Date.now()
      if (left <= 0) throw new TimeoutError(cmd)
      await new Promise<void>((res) => {
        const timer = setTimeout(res, left)
        this.wake = () => {
          clearTimeout(timer)
          res()
        }
      })
      this.wake = null
    }
  }

  // ── opérations sans verrou (appelées uniquement sous sémaphore) ──
  private readonly raw0: Io = {
    query: async (cmd, timeoutMs = 3000) => {
      this.buf = '' // purge des lignes parasites (messages de démarrage…)
      await this.t.write(`<${cmd}>`)
      return this.readUntil(cmd, timeoutMs)
    },
    // Pipeline : plusieurs requêtes d'un coup, réponses lues dans l'ordre (le firmware traite
    // les commandes une à une). Envoi par paquets pour ne pas saturer son tampon de réception.
    queryMany: async (cmds, timeoutMs = 3000, chunk = 8) => {
      const out: string[] = []
      for (let i = 0; i < cmds.length; i += chunk) {
        const part = cmds.slice(i, i + chunk)
        this.buf = ''
        await this.t.write(part.map((c) => `<${c}>`).join(''))
        for (const c of part) out.push(await this.readUntil(c, timeoutMs))
      }
      return out
    },
    send: async (cmd) => {
      await this.t.write(`<${cmd}>`)
      await sleep(80) // écriture flash côté firmware
    },
  }

  // ── opérations publiques : chacune prend le sémaphore ──
  query(cmd: string, timeoutMs?: number) {
    return this.sem.run(() => this.raw0.query(cmd, timeoutMs))
  }
  queryMany(cmds: string[], timeoutMs?: number, chunk?: number) {
    return this.sem.run(() => this.raw0.queryMany(cmds, timeoutMs, chunk))
  }
  send(cmd: string) {
    return this.sem.run(() => this.raw0.send(cmd))
  }

  /**
   * Séquence de commandes indivisible : le sémaphore reste tenu jusqu'à la fin de `fn`
   * (aucun relevé automatique ne peut s'intercaler). N'appelez pas les méthodes du client
   * dans `fn` (interblocage) : utilisez l'objet `io` fourni.
   */
  exclusive<T>(fn: (io: Io) => Promise<T>): Promise<T> {
    return this.sem.run(() => fn(this.raw0))
  }

  /** Commande brute : renvoie tout ce qui arrive pendant `windowMs` (HELP, LRR… n'ont pas de '#'). */
  raw(cmd: string, windowMs = 1500): Promise<string> {
    return this.sem.run(async () => {
      this.buf = ''
      await this.t.write(`<${cmd}>`)
      await sleep(windowMs)
      const out = this.buf
      this.buf = ''
      return out
    })
  }

  async handshake(): Promise<string> {
    const a = await this.query('C', 4000)
    if (!a.startsWith('Regulator-v5.')) throw new Error(`Appareil inattendu : « ${a} »`)
    return a
  }

  close() {
    return this.t.close()
  }
}

// ───────────────────────── Modèle de données ─────────────────────────

export interface Sample {
  t: number // epoch (s)
  mcu: number // temps depuis le démarrage du boîtier (s)
  tAmb: number
  tPri: number
  tSec: number
  tSpi: number
  hum: number
  dew: number
  pres: number
  tPcb: number
  volt: number // V
  cur: number // mA
  pow: number // W
  sw: [number, number, number]
}

export interface Live extends Sample {
  alt: number
}

export interface SwitchState {
  usable: [boolean, boolean, boolean]
  auto: [boolean, boolean, boolean]
  on: [boolean, boolean, boolean]
}

export interface AlertState {
  on: boolean
  reason: string
}

/**
 * Convertit une réponse numérique. Le firmware écrit « nan » / « inf » / « ovf » quand un capteur
 * est absent ou renvoie une valeur invalide : ce n'est pas une erreur de liaison, on renvoie NaN.
 */
function num(x: string, cmd: string): number {
  const v = parseFloat(x)
  if (!Number.isNaN(v)) return v
  if (/^[-+]?(nan|inf|ovf)/i.test(x.trim())) return NaN
  throw new Error(`Réponse non numérique à <${cmd}> : « ${x} »`)
}

/** Libellés des mesures, pour signaler les capteurs sans valeur valide. */
export const MEASURE_LABELS: Partial<Record<keyof Live, string>> = {
  tAmb: 'T. ambiante', hum: 'humidité', dew: 'point de rosée', pres: 'pression', alt: 'altitude',
  tPri: 'T. primaire', tSec: 'T. secondaire', tSpi: 'T. araignée',
  volt: 'tension', cur: 'courant', pow: 'puissance', tPcb: 'T. PCB',
}

const MEASURE_CMDS = [
  'TIME', 'SAMBT', 'SAMBH', 'SAMBD', 'SAMBP', 'SAMBA', 'S1T', 'S2T', 'S3T',
  'SENSEVOLT', 'SENSECUR', 'SENSEPOW', 'SENSETPCB', 'TSLU', 'TIMESENS',
]

/**
 * Le capteur d'ambiance (BME280) est-il périmé ?
 * Depuis la V5.2, SAMBT/SAMBH/SAMBD/SAMBP renvoient la dernière valeur valide (jamais « nan », pour le
 * driver ASCOM) et TSLU donne l'âge de cette mesure en secondes (-1 : aucune mesure valide depuis le
 * démarrage). Une mesure plus vieille que 3 relevés (15 s min.) est considérée invalide.
 */
export function ambientStale(tslu: number, pollS: number): boolean {
  if (!(tslu >= 0)) return true // -1 ou réponse invalide
  return tslu > Math.max(15, 3 * (Number.isFinite(pollS) ? pollS : 5))
}

export async function readMeasures(c: Io): Promise<Live> {
  const r = (await c.queryMany(MEASURE_CMDS)).map((x, i) => num(x, MEASURE_CMDS[i]))
  const [time, tAmb, hum, dew, pres, alt, tPri, tSec, tSpi, volt, cur, pow, tPcb, tslu, poll] = r
  // ambiance périmée -> NaN : signalée « sans valeur valide » et absente des graphiques
  const amb = (v: number) => (ambientStale(tslu, poll) ? NaN : v)
  return {
    t: Date.now() / 1000, mcu: time / 1000, tAmb: amb(tAmb), tPri, tSec, tSpi, hum: amb(hum), dew: amb(dew),
    pres: amb(pres), tPcb, volt: volt / 1000, cur, pow: pow / 1000,
    alt: amb(Number.isNaN(alt) ? alt : Math.max(0, alt)), sw: [0, 0, 0],
  }
}

export async function readSwitches(c: Io): Promise<{ sw: SwitchState; alert: AlertState }> {
  const r = await c.queryMany(['SWU1', 'SWU2', 'SWU3', 'SWM1', 'SWM2', 'SWM3', 'SWS1', 'SWS2', 'SWS3', 'ALERT'])
  const b = (i: number) => r[i] === '1'
  const on = r[9].startsWith('1')
  return {
    sw: { usable: [b(0), b(1), b(2)], auto: [b(3), b(4), b(5)], on: [b(6), b(7), b(8)] },
    alert: { on, reason: on ? await c.query('REAS') : '' },
  }
}

// ───────────────────────── Réglages ─────────────────────────

export interface FieldSpec {
  key: string
  label: string
  get: string
  set?: string // commande setter (absent : bascule, voir toggle)
  toggle?: string // commande de bascule (SWU*C)
  min: number
  max: number
  step?: number
  scale?: number // valeur affichée = brut / scale
  unit?: string
  readonly?: boolean // affiché seulement, jamais renvoyé au boîtier
  group: 'sensors' | 'current' | 'regulation' | 'pwm' | 'channels' | 'leds'
}

const f = (s: FieldSpec) => s
export const FIELDS: FieldSpec[] = [
  f({ key: 'cs1', label: 'Capteur ambiance (BME280)', get: 'CS1', set: 'CS1', min: 8, max: 119, group: 'sensors' }),
  f({ key: 'cs2', label: 'Capteur miroir primaire', get: 'CS2', set: 'CS2', min: 8, max: 119, group: 'sensors' }),
  f({ key: 'cs3', label: 'Capteur miroir secondaire', get: 'CS3', set: 'CS3', min: 8, max: 119, group: 'sensors' }),
  f({ key: 'cs4', label: 'Capteur araignée', get: 'CS4', set: 'CS4', min: 8, max: 119, group: 'sensors' }),
  f({ key: 'of1', label: 'Offset ambiance', get: 'SENS1OFF', set: 'SENS1OFF', min: -100, max: 100, scale: 10, unit: '°C', group: 'sensors' }),
  f({ key: 'of2', label: 'Offset primaire', get: 'SENS2OFF', set: 'SENS2OFF', min: -100, max: 100, scale: 10, unit: '°C', group: 'sensors' }),
  f({ key: 'of3', label: 'Offset secondaire', get: 'SENS3OFF', set: 'SENS3OFF', min: -100, max: 100, scale: 10, unit: '°C', group: 'sensors' }),
  f({ key: 'of4', label: 'Offset araignée', get: 'SENS4OFF', set: 'SENS4OFF', min: -100, max: 100, scale: 10, unit: '°C', group: 'sensors' }),
  // Capteur de courant de la carte (INA228, adresse fixe 0x40). Le shunt reste en lecture seule :
  // <SENSERV,x> du firmware fait une division entière et enregistrerait 0.
  f({ key: 'imax', label: 'Courant maximal attendu', get: 'SENSEMXC', set: 'SENSEMXC', min: 1, max: 8, unit: 'A', group: 'current' }),
  f({ key: 'shunt', label: 'Résistance de shunt', get: 'SENSERV', min: 0, max: 1000, unit: 'mΩ', readonly: true, group: 'current' }),
  f({ key: 'poll', label: 'Intervalle de relevé', get: 'TIMESENS', set: 'TIMESENS', min: 2, max: 60, unit: 's', group: 'regulation' }),
  f({ key: 'vt', label: 'Seuil de ventilation', get: 'VENTTRES', set: 'VENTTRES', min: 0, max: 100, scale: 10, unit: '°C', group: 'regulation' }),
  f({ key: 'vh', label: 'Hystérésis ventilation', get: 'HYSV', set: 'HYSV', min: 0, max: 10, scale: 10, unit: '°C', group: 'regulation' }),
  f({ key: 'ht', label: 'Seuil de chauffage (au-dessus du point de rosée)', get: 'HEATTRES', set: 'HEATTRES', min: 0, max: 100, scale: 10, unit: '°C', group: 'regulation' }),
  f({ key: 'hh', label: 'Hystérésis chauffage', get: 'HYSH', set: 'HYSH', min: 0, max: 10, scale: 10, unit: '°C', group: 'regulation' }),
  f({ key: 'pw1', label: 'PWM ventilation', get: 'PW1', set: 'PW1', min: 1, max: 100, unit: '%', group: 'pwm' }),
  f({ key: 'pw2', label: 'PWM chauffage 1', get: 'PW2', set: 'PW2', min: 1, max: 100, unit: '%', group: 'pwm' }),
  f({ key: 'pw3', label: 'PWM chauffage 2', get: 'PW3', set: 'PW3', min: 1, max: 100, unit: '%', group: 'pwm' }),
  f({ key: 'pwf', label: 'Fréquence PWM', get: 'PWMF', set: 'PWMF', min: 10, max: 10000, step: 10, unit: 'Hz', group: 'pwm' }),
  f({ key: 'u1', label: 'Voie 1 – ventilation', get: 'SWU1', toggle: 'SWU1C', min: 0, max: 1, group: 'channels' }),
  f({ key: 'u2', label: 'Voie 2 – chauffage 1 (secondaire)', get: 'SWU2', toggle: 'SWU2C', min: 0, max: 1, group: 'channels' }),
  f({ key: 'u3', label: 'Voie 3 – chauffage 2 (correcteur)', get: 'SWU3', toggle: 'SWU3C', min: 0, max: 1, group: 'channels' }),
  f({ key: 'lmx', label: 'Luminosité max des LED', get: 'LEDMX', set: 'LEDMX', min: 1, max: 255, group: 'leds' }),
  f({ key: 'h1', label: 'LED 1 – teinte', get: 'L0H', set: 'L0H', min: 0, max: 255, group: 'leds' }),
  f({ key: 's1', label: 'LED 1 – saturation', get: 'L0S', set: 'L0S', min: 1, max: 255, group: 'leds' }),
  f({ key: 'h2', label: 'LED 2 – teinte', get: 'L1H', set: 'L1H', min: 0, max: 255, group: 'leds' }),
  f({ key: 's2', label: 'LED 2 – saturation', get: 'L1S', set: 'L1S', min: 1, max: 255, group: 'leds' }),
  f({ key: 'h3', label: 'LED 3 – teinte', get: 'L2H', set: 'L2H', min: 0, max: 255, group: 'leds' }),
  f({ key: 's3', label: 'LED 3 – saturation', get: 'L2S', set: 'L2S', min: 1, max: 255, group: 'leds' }),
]

export type SettingsValues = Record<string, number>

export async function readSettings(c: Io): Promise<SettingsValues> {
  const replies = await c.queryMany(FIELDS.map((s) => s.get))
  const out: SettingsValues = {}
  FIELDS.forEach((s, i) => {
    const v = parseFloat(replies[i])
    if (Number.isNaN(v)) throw new Error(`Réponse non numérique à <${s.get}> : « ${replies[i]} »`)
    out[s.key] = Math.round(v)
  })
  return out
}

export function diffSettings(before: SettingsValues, after: SettingsValues): FieldSpec[] {
  return FIELDS.filter((s) => !s.readonly && before[s.key] !== after[s.key])
}

/** Applique les différences ; renvoie le nombre de réglages modifiés. */
export async function applySettings(c: Io, before: SettingsValues, after: SettingsValues) {
  const changes = diffSettings(before, after)
  for (const s of changes) {
    if (s.toggle) await c.send(s.toggle)
    else if (s.set) await c.send(`${s.set},${after[s.key]}`)
  }
  return changes.length
}

export const toggleCmd = {
  mode: (n: number) => `SWM${n}C`,
  state: (n: number) => `SWS${n}C`,
}

export async function scanI2c(c: Io): Promise<number[]> {
  const r = await c.query('SCA', 5000)
  return r.split(',').map((x) => parseInt(x)).filter((n) => !Number.isNaN(n))
}
