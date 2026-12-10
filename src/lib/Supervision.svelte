<script lang="ts">
  import { app } from './store.svelte'
  import Graphs from './Graphs.svelte'
  import { MEASURE_LABELS, type Live } from './protocol'

  const names = ['Ventilation', 'Chauffage 1 (secondaire)', 'Chauffage 2 (correcteur)']
  let busy = $state(false)

  async function act(fn: () => Promise<void>) {
    if (busy) return
    busy = true
    try { await fn() } catch (e) { app.error = e instanceof Error ? e.message : String(e) } finally { busy = false }
  }

  const fmt = (v: number | undefined, d = 1) => (v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d))
  const hms = (s: number) => {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60)
    return [h, m, sec].map((n) => String(n).padStart(2, '0')).join(':')
  }
  const l = $derived(app.live)
  const invalid = $derived(
    l ? (Object.keys(MEASURE_LABELS) as (keyof Live)[]).filter((k) => !Number.isFinite(l[k] as number)).map((k) => MEASURE_LABELS[k]) : [],
  )

  const groups = $derived([
    { title: 'Ambiance', rows: [
      ['Température', fmt(l?.tAmb), '°C'], ['Humidité', fmt(l?.hum), '%'],
      ['Point de rosée', fmt(l?.dew), '°C'], ['Pression', fmt(l?.pres), 'hPa'],
      ['Altitude (indicative)', fmt(l?.alt, 0), 'm'] ] },
    { title: 'Télescope', rows: [
      ['Miroir primaire', fmt(l?.tPri, 2), '°C'], ['Miroir secondaire', fmt(l?.tSec, 2), '°C'],
      ['Araignée', fmt(l?.tSpi, 2), '°C'] ] },
    { title: 'Boîtier', rows: [
      ['Tension', fmt(l?.volt, 2), 'V'], ['Courant', fmt(l?.cur, 0), 'mA'],
      ['Puissance', fmt(l?.pow, 2), 'W'], ['Température PCB', fmt(l?.tPcb), '°C'],
      ['Temps depuis démarrage', l ? hms(l.mcu) : '—', ''] ] },
  ])
</script>

<div class="grid cols">
  <section class="card">
    <h2>Voies</h2>
    {#each names as name, i}
      {@const usable = app.sw.usable[i]}
      <div class="chan" class:off={!app.connected || !usable}>
        <div class="name">{name}{#if !usable && app.connected}<span class="muted"> – non équipée</span>{/if}</div>
        <div class="btns">
          <button disabled={!app.connected || !usable || busy} onclick={() => act(() => app.toggleMode(i + 1))}
            title="Basculer automatique / manuel">
            {app.sw.auto[i] ? 'AUTO' : 'MANUEL'}
          </button>
          <button class="state" class:on={app.sw.on[i] && usable}
            disabled={!app.connected || !usable || app.sw.auto[i] || busy}
            onclick={() => act(() => app.toggleState(i + 1))}
            title={app.sw.auto[i] ? 'Passer en manuel pour commander' : 'Allumer / éteindre'}>
            {app.sw.on[i] && usable ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>
    {/each}
    {#if app.connected && app.alert.on}
      <p class="alert">⚠ {app.alert.reason}</p>
    {/if}
    {#if invalid.length}
      <p class="alert">⚠ Pas de mesure valide (« nan ») : {invalid.join(', ')}. Vérifiez les capteurs correspondants.</p>
    {/if}
  </section>

  {#each groups as g}
    <section class="card">
      <h2>{g.title}</h2>
      <table>
        <tbody>
          {#each g.rows as [label, value, unit]}
            <tr><td class="muted">{label}</td><td class="v mono">{value}</td><td class="muted">{unit}</td></tr>
          {/each}
        </tbody>
      </table>
    </section>
  {/each}
</div>

<section class="graphs">
  <h2>Graphiques</h2>
  <Graphs />
</section>

{#if !app.connected}
  <p class="muted hint">Branchez le boîtier puis cliquez sur « Connecter », ou essayez le mode « Démo ».</p>
{/if}

<style>
  .cols { grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); }
  .chan { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--border); gap: 10px; }
  .chan:last-of-type { border-bottom: 0; }
  .chan.off .name { color: var(--muted); }
  .btns { display: flex; gap: 6px; }
  .btns button { min-width: 78px; }
  .state { background: #5a1d22; border-color: #8f3139; color: #ffd0d3; font-weight: 600; }
  .state.on { background: #2f9e5b; border-color: #6fe39b; color: #fff; }
  .state:disabled { opacity: .75; }
  .graphs { margin-top: 18px; }
  .alert { color: var(--warn); margin: 10px 0 0; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 4px 0; }
  td.v { text-align: right; padding-right: 8px; font-size: 16px; }
  .hint { margin-top: 20px; }
</style>
