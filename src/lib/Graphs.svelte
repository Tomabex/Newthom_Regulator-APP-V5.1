<script module lang="ts">
  // Réglages du graphique conservés quand on change d'onglet (le composant est alors détruit),
  // et mémorisés dans le navigateur pour les prochaines sessions (séries cochées, échelle auto).
  const PREFS_KEY = 'regulator.graph.prefs'
  let viewScales: Record<string, [number, number]> = {} // zoom courant (mémoire seulement)
  function loadPrefs(): { enabled?: Record<string, boolean>; autoScale?: boolean } {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') } catch { return {} }
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import uPlot from 'uplot'
  import 'uplot/dist/uPlot.min.css'
  import { app } from './store.svelte'
  import { downloadCsv } from './history'
  import type { Sample } from './protocol'

  interface Ser {
    id: string
    label: string
    color: string
    scale: 'temp' | 'hum' | 'pres' | 'volt' | 'pow'
    get: (s: Sample) => number | null
    dash?: number[]
    marker?: boolean
  }

  const SERIES: Ser[] = [
    { id: 'tAmb', label: 'T. ambiante', color: '#7be07b', scale: 'temp', get: (s) => s.tAmb },
    { id: 'tPri', label: 'T. primaire', color: '#2fa84f', scale: 'temp', get: (s) => s.tPri },
    { id: 'tSec', label: 'T. secondaire', color: '#00e6a8', scale: 'temp', get: (s) => s.tSec },
    { id: 'tSpi', label: 'T. araignée', color: '#a3b34a', scale: 'temp', get: (s) => s.tSpi },
    { id: 'tPcb', label: 'T. PCB', color: '#a8f0ff', scale: 'temp', get: (s) => s.tPcb },
    { id: 'dew', label: 'Point de rosée', color: '#ff6a3d', scale: 'temp', get: (s) => s.dew, dash: [6, 5] },
    { id: 'hum', label: 'Humidité (%)', color: '#6495ed', scale: 'hum', get: (s) => s.hum, dash: [3, 4] },
    { id: 'pres', label: 'Pression (hPa)', color: '#ffd24a', scale: 'pres', get: (s) => s.pres, dash: [8, 4] },
    { id: 'volt', label: 'Tension (V)', color: '#d68cff', scale: 'volt', get: (s) => s.volt },
    { id: 'pow', label: 'Puissance (W)', color: '#ff9ec7', scale: 'pow', get: (s) => s.pow },
    { id: 'sw1', label: 'Ventilation ON', color: '#ff5c5c', scale: 'temp', get: (s) => (s.sw[0] ? s.tPri : null), marker: true },
    { id: 'sw2', label: 'Chauffage 1 ON', color: '#ff9a3c', scale: 'temp', get: (s) => (s.sw[1] ? s.tSec : null), marker: true },
    { id: 'sw3', label: 'Chauffage 2 ON', color: '#ffd23c', scale: 'temp', get: (s) => (s.sw[2] ? s.tSpi : null), marker: true },
  ]
  const DEFAULT_ON = new Set(['tAmb', 'tPri', 'tSec', 'dew', 'sw1', 'sw2'])
  const axisLabel = { temp: 'Température (°C)', hum: 'Humidité (%)', pres: 'Pression (hPa)', volt: 'Tension (V)', pow: 'Puissance (W)' }

  const prefs = loadPrefs() // relu à chaque affichage de l'onglet
  let enabled = $state<Record<string, boolean>>(
    Object.fromEntries(SERIES.map((s) => [s.id, prefs.enabled?.[s.id] ?? DEFAULT_ON.has(s.id)])),
  )
  let autoScale = $state(prefs.autoScale ?? true)
  $effect(() => {
    const p = { enabled: { ...enabled }, autoScale }
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)) } catch { /* stockage indisponible */ }
  })

  function currentScales(): Record<string, [number, number]> {
    const out: Record<string, [number, number]> = {}
    if (plot && !autoScale) {
      for (const [k, sc] of Object.entries(plot.scales)) {
        if (sc.min != null && sc.max != null) out[k] = [sc.min, sc.max]
      }
    }
    return out
  }
  let host: HTMLDivElement
  let plot: uPlot | null = null

  /** Taille utile du graphique : largeur intérieure du cadre (sans son padding), hauteur selon la fenêtre. */
  function chartSize() {
    const cs = getComputedStyle(host)
    const width = host.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    return { width: Math.max(320, Math.floor(width)), height: Math.max(340, Math.min(620, innerHeight - 300)) }
  }

  function build() {
    // Détruire le graphique ferait s'effondrer la hauteur de la page (le navigateur
    // ramène alors le défilement en haut) : on fige la hauteur le temps de la reconstruction.
    host.style.minHeight = host.offsetHeight + 'px'
    // et on conserve le zoom courant (si « Échelle auto » est décochée)
    const saved = plot ? currentScales() : autoScale ? {} : viewScales
    plot?.destroy()
    plot = null
    const act = SERIES.filter((s) => enabled[s.id])
    const scales = new Set(act.map((s) => s.scale))
    const axisFor = (sc: keyof typeof axisLabel, side: 1 | 3) => ({
      scale: sc, side, show: scales.has(sc), label: axisLabel[sc], labelSize: 18, size: 55,
      stroke: act.find((s) => s.scale === sc)?.color ?? '#aaa',
      grid: { show: sc === 'temp', stroke: '#2a292f' }, ticks: { stroke: '#3a3942' },
    })
    const opts: uPlot.Options = {
      ...chartSize(),
      scales: { x: { time: true }, hum: { range: [0, 100] }, temp: {}, pres: {}, volt: {}, pow: {} },
      axes: [
        { stroke: '#b0aebb', grid: { stroke: '#2a292f' }, ticks: { stroke: '#3a3942' } },
        axisFor('temp', 3), axisFor('hum', 1), axisFor('pres', 1), axisFor('volt', 1), axisFor('pow', 1),
      ],
      series: [
        {},
        ...act.map((s) => ({
          label: s.label, scale: s.scale, stroke: s.color, width: s.marker ? 0 : 2, dash: s.dash,
          paths: s.marker ? () => null : undefined,
          points: s.marker ? { show: true, size: 7, stroke: s.color, width: 2, fill: 'transparent' } : { show: false },
          spanGaps: false,
        })),
      ],
      legend: { show: true },
      cursor: { drag: { x: false, y: false } },
    }
    plot = new uPlot(opts, data(act), host)
    attachInteractions(plot, scales)
    for (const [k, [min, max]] of Object.entries(saved)) {
      if (plot.scales[k]) plot.setScale(k, { min, max })
    }
    requestAnimationFrame(() => (host.style.minHeight = ''))
  }

  // ── Zoom / déplacement façon ScottPlot (uniquement si « Échelle auto » est décochée) ──
  type Region = { kind: 'plot' } | { kind: 'x' } | { kind: 'y'; scale: string }

  function regionAt(u: uPlot, e: MouseEvent): Region {
    const o = u.over.getBoundingClientRect()
    if (e.clientY > o.bottom) return { kind: 'x' }
    if (e.clientX >= o.left && e.clientX <= o.right) return { kind: 'plot' }
    // axes verticaux : on cherche lequel est sous la souris (gauche, puis droite empilés)
    const side = e.clientX < o.left ? 3 : 1
    const dist = side === 3 ? o.left - e.clientX : e.clientX - o.right
    let acc = 0
    for (const ax of u.axes) {
      if (ax.side !== side || !ax.show || !ax.scale) continue
      acc += (ax as unknown as { _size?: number })._size ?? 55
      if (dist <= acc) return { kind: 'y', scale: ax.scale }
    }
    return { kind: 'plot' }
  }

  function targets(r: Region, ys: Set<string>): string[] {
    if (r.kind === 'x') return ['x']
    if (r.kind === 'y') return [r.scale]
    return ['x', ...ys]
  }

  function attachInteractions(u: uPlot, ys: Set<string>) {
    const root = u.root
    const box = () => u.over.getBoundingClientRect()

    root.addEventListener('wheel', (e) => {
      if (autoScale) return
      const r = regionAt(u, e)
      e.preventDefault()
      const f = e.deltaY < 0 ? 0.8 : 1.25
      const b = box()
      u.batch(() => {
        for (const k of targets(r, ys)) {
          const sc = u.scales[k]
          if (sc.min == null || sc.max == null) continue
          const c = u.posToVal(k === 'x' ? e.clientX - b.left : e.clientY - b.top, k)
          u.setScale(k, { min: c - (c - sc.min) * f, max: c + (sc.max - c) * f })
        }
      })
    }, { passive: false })

    root.addEventListener('mousedown', (e) => {
      if (autoScale || e.button !== 0) return
      const ks = targets(regionAt(u, e), ys)
      const b = box()
      const start = ks.map((k) => ({ k, min: u.scales[k].min!, max: u.scales[k].max! }))
      const sx = e.clientX, sy = e.clientY
      root.style.cursor = 'grabbing'
      const move = (m: MouseEvent) => {
        u.batch(() => {
          for (const s of start) {
            const range = s.max - s.min
            const shift = s.k === 'x' ? -((m.clientX - sx) / b.width) * range : ((m.clientY - sy) / b.height) * range
            u.setScale(s.k, { min: s.min + shift, max: s.max + shift })
          }
        })
      }
      const up = () => {
        root.style.cursor = ''
        removeEventListener('mousemove', move)
        removeEventListener('mouseup', up)
      }
      addEventListener('mousemove', move)
      addEventListener('mouseup', up)
      e.preventDefault()
    })

    root.addEventListener('dblclick', () => u.setData(u.data, true))
  }

  const data = (act = SERIES.filter((s) => enabled[s.id])): uPlot.AlignedData => {
    const h = app.history
    // valeur invalide (nan) = trou dans la courbe
    const fin = (v: number | null) => (v !== null && Number.isFinite(v) ? v : null)
    return [h.map((s) => s.t), ...act.map((ser) => h.map((s) => fin(ser.get(s))))] as uPlot.AlignedData
  }

  // reconstruire quand on (dé)coche une série
  $effect(() => {
    void Object.values(enabled).join()
    if (host) untrack(build)
  })
  // mise à jour des données à chaque nouvel échantillon
  $effect(() => {
    void app.rev
    if (plot) plot.setData(data(), autoScale)
  })
  $effect(() => {
    const ro = new ResizeObserver(() => plot?.setSize(chartSize()))
    ro.observe(host)
    return () => { ro.disconnect(); viewScales = currentScales(); plot?.destroy(); plot = null }
  })

  const n = $derived(app.history.length)
  const span = $derived(n > 1 ? app.history[n - 1].t - app.history[0].t : 0)
  const dur = $derived(
    span >= 3600 ? `${(span / 3600).toFixed(1)} h` : `${Math.round(span / 60)} min`,
  )
</script>

<div class="top">
  <div class="checks">
    {#each SERIES as s}
      {#if s.id === 'hum' || s.id === 'sw1'}<span class="brk"></span>{/if}
      <label style="--c:{s.color}"><input type="checkbox" bind:checked={enabled[s.id]} /><i></i>{s.label}</label>
    {/each}
  </div>
  <div class="actions">
    <label class="auto"><input type="checkbox" bind:checked={autoScale} /> Échelle auto</label>
    <button onclick={() => plot?.setData(data(), true)} title="Rétablir la vue complète (ou double-clic sur le graphique)">Vue complète</button>
    <button disabled={!n} onclick={() => downloadCsv(app.history)}>Exporter CSV</button>
    <button class="danger" disabled={!n} onclick={() => confirm('Effacer toutes les données de la session ?') && app.resetHistory()}>Effacer</button>
  </div>
</div>
<p class="muted info">{n} mesures{n > 1 ? ` sur ${dur}` : ''} · décochez « Échelle auto » pour zoomer : molette sur le graphique = tous les axes, molette sur un axe = cet axe seul, glisser = déplacer, double-clic = vue complète</p>
<div class="card chart" bind:this={host}></div>
{#if !n}<p class="muted">Aucune donnée : connectez le boîtier (ou le mode Démo) pour commencer l'enregistrement.</p>{/if}

<style>
  .top { display: flex; flex-direction: column; gap: 10px; margin-bottom: 6px; }
  .checks { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 6px 12px; }
  .brk { grid-column: 1 / -1; height: 0; }
  .checks label { display: flex; align-items: center; gap: 6px; font-size: 13.5px; cursor: pointer; white-space: nowrap; }
  .checks i { width: 12px; height: 12px; border-radius: 3px; background: var(--c); opacity: .9; display: inline-block; }
  .actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .auto { font-size: 13.5px; }
  .info { font-size: 13px; margin: 4px 0 10px; }
  .chart { padding: 8px; }
  :global(.uplot) { color: var(--text); }
  :global(.u-legend) { font-size: 12.5px; }
  :global(.u-legend .u-label), :global(.u-legend .u-value) { color: var(--text); }
</style>
