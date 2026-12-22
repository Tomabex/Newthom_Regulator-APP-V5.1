<script lang="ts">
  import { app } from './store.svelte'
  import Dialog from './Dialog.svelte'
  import InfoBox from './InfoBox.svelte'
  import ConsoleBox from './ConsoleBox.svelte'
  import FlashBox from './FlashBox.svelte'
  import { FIELDS, diffSettings, type FieldSpec, type SettingsValues } from './protocol'

  const groupTitles: Record<FieldSpec['group'], string> = {
    sensors: 'Capteurs : adresses I2C et offsets',
    current: 'Capteur de courant (carte)',
    regulation: 'Régulation',
    pwm: 'PWM',
    channels: 'Voies équipées',
    leds: 'LED du boîtier',
  }
  const order: FieldSpec['group'][] = ['sensors', 'current', 'regulation', 'pwm', 'channels', 'leds']

  let draft = $state<SettingsValues | null>(null)
  let busy = $state(false)
  let msg = $state('')
  let dlg = $state<'info' | 'console' | 'flash' | null>(null)
  let flashLocked = $state(false) // fenêtre de flashage non fermable pendant l'écriture

  async function load() {
    busy = true
    msg = ''
    const t0 = performance.now()
    try {
      await app.loadSettings()
      draft = app.settings ? { ...app.settings } : null
      msg = `Réglages lus en ${((performance.now() - t0) / 1000).toFixed(1)} s.`
    } catch (e) {
      msg = 'Lecture impossible : ' + (e instanceof Error ? e.message : e)
    } finally { busy = false }
  }

  $effect(() => {
    if (app.connected && !app.settings) void load()
    if (!app.connected) draft = null
  })

  const changes = $derived(app.settings && draft ? diffSettings(app.settings, draft) : [])

  const show = (s: FieldSpec, v: number) => (s.scale ? (v / s.scale).toFixed(1) : String(v))

  async function save() {
    if (!draft || !changes.length) return
    if (!confirm(`Envoyer ${changes.length} modification(s) au Regulator ?`)) return
    busy = true
    try {
      const n = await app.saveSettings(draft)
      draft = app.settings ? { ...app.settings } : null
      msg = `${n} réglage(s) mis à jour.`
    } catch (e) {
      msg = 'Échec : ' + (e instanceof Error ? e.message : e)
    } finally { busy = false }
  }

  async function guarded(fn: () => Promise<void>, text: string) {
    if (!confirm(text)) return
    busy = true
    try { await fn(); draft = app.settings ? { ...app.settings } : null } catch (e) {
      msg = 'Échec : ' + (e instanceof Error ? e.message : e)
    } finally { busy = false }
  }

  async function restore() {
    const s = app.savedSettings
    if (!s || !confirm(`Renvoyer au Regulator les réglages sauvegardés le ${new Date(s.at).toLocaleString()} ?`)) return
    busy = true
    try {
      const n = await app.restoreSavedSettings()
      draft = app.settings ? { ...app.settings } : null
      msg = `${n} réglage(s) restauré(s).`
    } catch (e) {
      msg = 'Restauration impossible : ' + (e instanceof Error ? e.message : e)
    } finally { busy = false }
  }

  async function scan() {
    busy = true
    try { await app.doScan() } catch (e) { msg = 'Scan impossible : ' + (e instanceof Error ? e.message : e) } finally { busy = false }
  }
</script>

<div class="bar">
  <button class="primary" disabled={busy || !draft || !changes.length} onclick={save}>
    Envoyer au Regulator{changes.length ? ` (${changes.length})` : ''}
  </button>
  <button disabled={busy || !app.connected} onclick={load}>Relire</button>
  <button disabled={busy || !changes.length} onclick={() => (draft = { ...app.settings! })}>Annuler les modifs</button>
  <span class="grow"></span>
  <button onclick={() => (dlg = 'info')}>Infos</button>
  <button onclick={() => (dlg = 'console')}>Console</button>
  <button disabled={busy} onclick={() => (dlg = 'flash')}>Mettre à jour le firmware…</button>
  <a class="btn" href="http://www.astrosurf.com/bex/NewthomRegulatorV5.html" target="_blank" rel="noreferrer">Aide</a>
  <button disabled={busy || !app.connected} onclick={() => guarded(() => app.restoreDefaults(), 'Les réglages du Regulator seront réinitialisés comme au premier jour. Continuer ?')}>Réglages d'usine</button>
  <button class="danger" disabled={busy || !app.connected} onclick={() => guarded(() => app.resetMcu(), 'Voulez-vous vraiment redémarrer le Regulator ? La connexion sera fermée.')}>Redémarrer le boîtier</button>
</div>
{#if msg}<p class="msg">{msg}</p>{/if}

{#if dlg === 'info'}
  <Dialog title="Informations" onclose={() => (dlg = null)}><InfoBox /></Dialog>
{:else if dlg === 'console'}
  <Dialog title="Console firmware" onclose={() => (dlg = null)}><ConsoleBox /></Dialog>
{:else if dlg === 'flash'}
  <Dialog title="Mise à jour du firmware" locked={flashLocked} onclose={() => (dlg = null)}>
    <FlashBox onbusy={(b) => (flashLocked = b)} />
  </Dialog>
{/if}

{#if app.savedSettings && app.connected && draft}
  <div class="card saved">
    <span>
      Réglages sauvegardés avant la mise à jour du firmware
      ({new Date(app.savedSettings.at).toLocaleString()}{app.savedSettings.firmware ? ` - ${app.savedSettings.firmware}` : ''}).
    </span>
    <button class="primary" disabled={busy} onclick={restore}>Restaurer ces réglages</button>
    <button disabled={busy} onclick={() => confirm('Oublier les réglages sauvegardés ?') && app.discardSavedSettings()}>Ignorer</button>
  </div>
{/if}

{#if !app.connected}
  <p class="muted">Connectez le boîtier pour lire et modifier ses réglages.</p>
{:else if !draft}
  <p class="muted">Lecture des réglages…</p>
{:else}

  <div class="grid cols">
    {#each order as g}
      <section class="card">
        <h2>{groupTitles[g]}</h2>
        {#each FIELDS.filter((f) => f.group === g) as s}
          {@const dirty = app.settings![s.key] !== draft[s.key]}
          <div class="row" class:dirty>
            <label for={s.key}>{s.label}</label>
            {#if s.readonly}
              <output class="mono ro" id={s.key}>{show(s, draft[s.key])}{s.unit ? ' ' + s.unit : ''}</output>
            {:else if s.toggle}
              <input id={s.key} type="checkbox" checked={!!draft[s.key]}
                onchange={(e) => (draft![s.key] = e.currentTarget.checked ? 1 : 0)} />
            {:else}
              <input id={s.key} type="range" min={s.min} max={s.max} step={s.step ?? 1} bind:value={draft[s.key]} />
              <output class="mono">{show(s, draft[s.key])}{s.unit ? ' ' + s.unit : ''}</output>
            {/if}
          </div>
        {/each}
        {#if g === 'sensors'}
          <div class="scan">
            <button disabled={busy} onclick={scan}>Scanner le bus I2C</button>
            {#if app.scan}
              <span class="mono">{app.scan.length ? app.scan.join(', ') : 'aucun capteur détecté'}</span>
              <p class="muted small">Défauts : 118 = ambiance, 64 = capteur de courant (carte).</p>
            {/if}
          </div>
        {/if}
        {#if g === 'current'}
          <p class="muted small">INA228 soudé sur la carte, adresse I2C fixe 64. Le courant maximal attendu (5 A d'origine) est pris en compte après redémarrage du boîtier. Le shunt n'est pas modifiable depuis l'application.</p>
        {/if}
        {#if g === 'pwm'}
          <p class="muted small">Un PWM trop faible peut empêcher les ventilateurs de tourner (testé OK jusqu'à 30 % avec 3 ventilateurs de 55 mm).</p>
        {/if}
      </section>
    {/each}
  </div>
{/if}

<style>
  .cols { grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); }
  .bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; }
  .grow { flex: 1; }
  .row { display: grid; grid-template-columns: 1fr 140px 80px; gap: 8px; align-items: center; padding: 4px 6px; border-radius: 6px; }
  .row label { font-size: 14px; }
  .row input[type='checkbox'] { justify-self: end; margin-right: 50px; grid-column: 2 / 4; width: 18px; height: 18px; }
  .row.dirty { background: rgba(95, 179, 255, 0.1); }
  output { text-align: right; font-size: 14px; }
  output.ro { grid-column: 2 / 4; }
  .msg { color: var(--accent); }
  a.btn { font: inherit; color: var(--text); background: var(--panel2); border: 1px solid var(--border); border-radius: 6px; padding: 6px 14px; text-decoration: none; }
  a.btn:hover { border-color: var(--accent); }
  .scan { margin-top: 10px; display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  .small { font-size: 12.5px; margin: 8px 0 0; }
  .saved { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 12px; border-color: var(--accent); }
  .saved span { flex: 1; min-width: 260px; }
</style>
