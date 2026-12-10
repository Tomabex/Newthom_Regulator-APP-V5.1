import { openDB } from 'idb'
import type { Sample } from './protocol'

const db = openDB('regulator', 1, {
  upgrade(d) {
    d.createObjectStore('session')
  },
})

/** Conserve la dernière session pour survivre à un rechargement de la page. */
export async function saveSession(samples: Sample[]) {
  try {
    await (await db).put('session', JSON.parse(JSON.stringify(samples)), 'last')
  } catch { /* stockage indisponible : on continue en mémoire */ }
}

export async function loadSession(): Promise<Sample[]> {
  try {
    return ((await (await db).get('session', 'last')) as Sample[] | undefined) ?? []
  } catch {
    return []
  }
}

export async function clearSession() {
  try { await (await db).delete('session', 'last') } catch { /* ignore */ }
}

const HEADER =
  '#Temps (s);T. Ambiante;T. Primaire;T. Secondaire;T. araignee;Humidite;Point de rosee;Pression atmospherique;T. PCB;' +
  'Tension (V);Courant (mA);Puissance (W);Etat voie 1 (ventilation);Etat voie 2 (chauffage 1);Etat voie 3 (chauffage 2)'

export function toCsv(samples: Sample[]): string {
  const t0 = samples[0]?.t ?? 0
  const rows = samples.map((s) =>
    [
      Math.round(s.t - t0), s.tAmb, s.tPri, s.tSec, s.tSpi, s.hum, s.dew, s.pres, s.tPcb,
      s.volt, s.cur, s.pow, ...s.sw,
    ].map((v) => (Number.isFinite(v) ? v : '')).join(';'), // valeur invalide = cellule vide
  )
  return [HEADER, ...rows].join('\n') + '\n'
}

export function downloadCsv(samples: Sample[]) {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const name = `Session_${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}-${p(d.getHours())}-${p(d.getMinutes())}.csv`
  const url = URL.createObjectURL(new Blob(['﻿' + toCsv(samples)], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}
