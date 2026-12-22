import type { Transport } from '../protocol'

/** Simulateur du firmware V5.2-dec26 : mêmes commandes, mêmes réponses, régulation simplifiée. */
export function createSimulator(speed = 1): Transport {
  const simStart = Date.now()
  const st = {
    ambient: 11, primary: 14, secondary: 10, spider: 11, hum: 78, pres: 1008,
    bootMs: Date.now() - 5 * 60_000,
    on: [false, false, false],
    usable: [true, true, false],
    auto: [true, true, true],
    cfg: {
      CS1: 118, CS2: 78, CS3: 77, CS4: 79,
      SENS1OFF: 0, SENS2OFF: 0, SENS3OFF: 0, SENS4OFF: 0,
      TIMESENS: 5, VENTTRES: 20, HYSV: 2, HEATTRES: 20, HYSH: 2,
      PW1: 100, PW2: 100, PW3: 100, PWMF: 250,
      LEDMX: 100, L0H: 0, L1H: 80, L2H: 160, L0S: 255, L1S: 255, L2S: 255,
      SENSEMXC: 5, SENSERV: 20,
    } as Record<string, number>,
  }
  // Tests du capteur d'ambiance (BME280), paramètres d'adresse :
  //   ?nan     -> le capteur tombe en panne 30 s après la connexion
  //   ?nan0    -> capteur absent dès le démarrage
  //   ?hotplug -> capteur absent au démarrage, branché 30 s après la connexion
  //   ?replug  -> capteur débranché de 30 s à 60 s, puis rebranché
  // Comme le firmware V5.2 : SAMBx renvoie la dernière valeur valide (0.00 si aucune),
  // TSLU l'âge de cette valeur (-1 si aucune), ALERT/REAS signalent « No ambiant sensor ».
  // Hotplug : contrôle I2C toutes les 2 s ; capteur détecté -> begin() -> mesures au relevé suivant.
  const search = typeof location !== 'undefined' ? location.search : ''
  const since = () => Date.now() - simStart
  const present = (): boolean => {
    if (search.includes('nan0')) return false
    if (search.includes('nan')) return since() < 30_000
    if (search.includes('hotplug')) return since() >= 30_000
    if (search.includes('replug')) return since() < 30_000 || since() >= 60_000
    return true
  }
  let bmeReady = present() // initialisé au démarrage s'il est présent
  let lastI2cCheck = Date.now()
  const checkI2c = () => {
    // reflet de la boucle firmware : débranché -> bmeReady = false ; (re)branché -> begin()
    if (Date.now() - lastI2cCheck < 2000) return
    lastI2cCheck = Date.now()
    if (!present()) bmeReady = false
    else if (!bmeReady) bmeReady = true
  }
  const ambientDown = () => !present() || !bmeReady
  const report = { t: 0, h: 0, d: 0, p: 0, a: 0 } // valeurs transmises (dernière lecture valide)
  let lastRead = -Infinity // dernier relevé capteur (cadence TIMESENS)
  let lastValid = -1 // date de la dernière lecture valide (-1 : aucune)
  let rx = ''
  let closed = false

  const dewPoint = () => {
    const a = 17.271, b = 237.7
    const g = (a * st.ambient) / (b + st.ambient) + Math.log(st.hum / 100)
    return (b * g) / (a - g)
  }
  const power = () => {
    let p = 0.1 * 12
    if (st.on[0]) p += 1.8 * (st.cfg.PW1 / 100)
    if (st.on[1]) p += 2.6 * (st.cfg.PW2 / 100)
    if (st.on[2]) p += 2.6 * (st.cfg.PW3 / 100)
    return p
  }

  // Relevé du BME280 à la cadence du firmware (TIMESENS) ; ignoré si le capteur est en panne
  const readAmbient = () => {
    const now = Date.now()
    if (now - lastRead < st.cfg.TIMESENS * 1000) return
    lastRead = now
    if (ambientDown()) return
    report.t = st.ambient + st.cfg.SENS1OFF / 10
    report.h = st.hum
    report.d = dewPoint()
    report.p = st.pres
    report.a = 34
    lastValid = now
  }

  const regulate = () => {
    // Firmware V5.2 : mesures d'ambiance non fiables -> sorties en mode auto coupées
    if (ambientDown()) {
      for (const k of [0, 1, 2]) if (st.auto[k]) st.on[k] = false
      return
    }
    const c = st.cfg
    const vt = c.VENTTRES / 10, vh = c.HYSV / 10, ht = c.HEATTRES / 10, hh = c.HYSH / 10
    const d = Math.abs(st.primary - st.ambient)
    if (st.usable[0] && st.auto[0]) {
      if (d > vt + vh) st.on[0] = true
      else if (d < vt - vh) st.on[0] = false
    } else if (!st.usable[0]) st.on[0] = false
    const dew = dewPoint()
    for (const k of [1, 2]) {
      if (st.usable[k] && st.auto[k]) {
        if (st.secondary <= st.ambient + 2 && st.secondary <= dew + ht - hh) st.on[k] = true
        else if (st.secondary >= st.ambient + 3 || st.secondary > dew + ht + hh) st.on[k] = false
      } else if (!st.usable[k]) st.on[k] = false
    }
  }

  // Physique : la température ambiante baisse (nuit), les miroirs la suivent avec de l'inertie.
  const clock = Date.now()
  const timer = setInterval(() => {
    const dt = 1 * speed
    const tt = (Date.now() - clock) / 1000 * speed
    st.ambient = 11 - 4 * (1 - Math.exp(-tt / 1800)) + 0.15 * Math.sin(tt / 40) + (Math.random() - 0.5) * 0.04
    st.hum = Math.min(97, 70 + 22 * (1 - Math.exp(-tt / 2400)) + (Math.random() - 0.5) * 0.3)
    st.pres = 1008 + 0.4 * Math.sin(tt / 900) + (Math.random() - 0.5) * 0.05
    st.primary += (st.ambient + 3 - st.primary) * (0.0009 * dt) - (st.on[0] ? 0.012 * dt : 0)
    st.spider += (st.ambient - st.spider) * (0.01 * dt)
    st.secondary += (st.ambient - 1.5 - st.secondary) * (0.004 * dt) + (st.on[1] ? 0.012 * dt : 0)
    checkI2c()
    readAmbient()
    regulate()
  }, 1000)
  readAmbient() // première mesure immédiate (le boîtier « tourne » déjà depuis 5 min)

  const fmt = (v: number, d = 2) => v.toFixed(d)

  const handle = (cmd: string): string | null => {
    const [name, arg] = cmd.split(',')
    const c = st.cfg
    switch (name) {
      case 'C': return 'Regulator-v5.2-dec26#'
      case 'V': return 'firmware dec.2026 : V5.2 (simulé)#'
      case 'TIME': return `${Date.now() - st.bootMs}#`
      case 'SAMBT': return `${fmt(report.t)}#`
      case 'SAMBH': return `${fmt(report.h)}#`
      case 'SAMBD': return `${fmt(report.d)}#`
      case 'SAMBP': return `${fmt(report.p)}#`
      case 'SAMBA': return `${fmt(report.a)}#`
      case 'TSLU': return lastValid < 0 ? '-1#' : `${Math.floor((Date.now() - lastValid) / 1000)}#`
      case 'S1T': return `${fmt(st.primary + c.SENS2OFF / 10)}#`
      case 'S2T': return `${fmt(st.secondary + c.SENS3OFF / 10)}#`
      case 'S3T': return `${fmt(st.spider + c.SENS4OFF / 10)}#`
      case 'SENSEVOLT': return `${(12000 + Math.random() * 40).toFixed(0)}#`
      case 'SENSECUR': return `${(power() / 12 * 1000).toFixed(0)}#`
      case 'SENSEPOW': return `${(power() * 1000).toFixed(0)}#`
      case 'SENSETPCB': return `${fmt(st.ambient + 9 + power())}#`
      case 'ALERT': return ambientDown() ? '1 -> No ambiant sensor#' : '0#'
      case 'REAS': return ambientDown() ? 'No ambiant sensor#' : '#'
      case 'SCA': return '64,77,78,79,118,#'
      case 'RESDEF': return null
      case 'RESETMCU': return null
    }
    let m = /^SW([UMS])([123])(C?)$/.exec(name)
    if (m) {
      const arr = m[1] === 'U' ? st.usable : m[1] === 'M' ? st.auto : st.on
      const i = +m[2] - 1
      if (m[3]) {
        if (m[1] === 'S' && (!st.usable[i] || st.auto[i])) return null
        arr[i] = !arr[i]
        return null
      }
      return `${arr[i] ? 1 : 0}#`
    }
    if (name in c) {
      if (arg === undefined) return `${c[name]}#`
      const v = parseInt(arg)
      // Firmware V5.2 : adresse I2C hors 0x08..0x77 ignorée (sans réponse)
      if (/^CS[1-4]$/.test(name) && !(v >= 8 && v <= 119)) return null
      c[name] = v
      return null
    }
    return null
  }

  const t: Transport = {
    onData: () => {},
    onClose: () => {},
    async write(d) {
      if (closed) throw new Error('Simulateur fermé')
      rx += d
      for (;;) {
        const a = rx.indexOf('<'), b = rx.indexOf('>')
        if (a < 0 || b < a) break
        const cmd = rx.slice(a + 1, b)
        rx = rx.slice(b + 1)
        const reply = handle(cmd)
        if (reply) setTimeout(() => !closed && t.onData(reply), 25)
        if (cmd === 'RESETMCU') setTimeout(() => void t.close(), 100)
      }
    },
    async close() {
      if (closed) return
      closed = true
      clearInterval(timer)
      t.onClose()
    },
  }
  return t
}
