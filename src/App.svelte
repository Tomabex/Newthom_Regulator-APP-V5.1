<script lang="ts">
  import { app } from './lib/store.svelte'
  import { webSerialSupported } from './lib/transports/webserial'
  import Supervision from './lib/Supervision.svelte'
  import SettingsPanel from './lib/SettingsPanel.svelte'

  const tabs = [
    ['sup', 'Supervision'],
    ['set', 'Réglages'],
  ] as const
  let tab = $state<(typeof tabs)[number][0]>('sup')
  const supported = webSerialSupported()

  // comme la fermeture de l'appli C# : prévenir si on quitte la page alors que le boîtier est connecté
  function beforeUnload(e: BeforeUnloadEvent) {
    if (app.connected) e.preventDefault()
  }
</script>

<svelte:window onbeforeunload={beforeUnload} />

<header>
  <div class="brand">
    <strong>Newthom Regulator V5</strong>
    {#if app.demo && app.connected}<span class="badge">DÉMO</span>{/if}
  </div>
  <nav>
    {#each tabs as [id, label]}
      <button class:active={tab === id} onclick={() => (tab = id)}>{label}</button>
    {/each}
  </nav>
  <div class="conn">
    <span class="dot {app.status}"></span>
    {#if app.status === 'connected'}
      <button onclick={() => confirm('Déconnecter le Regulator ?') && app.disconnect()}>Déconnecter</button>
    {:else}
      <button class="primary" disabled={!supported || app.status === 'connecting' || app.flashing} onclick={() => app.connect()}>
        {app.status === 'connecting' ? 'Connexion…' : 'Connecter'}
      </button>
      <button title="Choisir un autre port COM" disabled={!supported || app.status === 'connecting' || app.flashing}
        onclick={() => app.connect({ choosePort: true })}>Port…</button>
      <button title="Simulateur de boîtier (sans matériel)" disabled={app.status === 'connecting' || app.flashing}
        onclick={() => app.connect({ demo: true })}>Démo</button>
    {/if}
  </div>
</header>

{#if !supported}
  <div class="banner bad">
    Ce navigateur ne gère pas Web Serial. Ouvrez cette page dans <b>Chrome</b> ou <b>Edge</b> pour piloter le boîtier
    (le mode Démo reste utilisable).
  </div>
{/if}
{#if app.error}
  <div class="banner bad">{app.error}</div>
{/if}
{#if app.connected && app.alert.on}
  <div class="banner warn">⚠ ALERTE : {app.alert.reason}</div>
{/if}

<main>
  {#if tab === 'sup'}<Supervision />{/if}
  {#if tab === 'set'}<SettingsPanel />{/if}
</main>

<style>
  header {
    display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: center; justify-content: space-between;
    padding: 10px 20px; background: var(--panel); border-bottom: 1px solid var(--border);
    position: sticky; top: 0; z-index: 5;
  }
  .brand { display: flex; gap: 10px; align-items: center; font-size: 17px; }
  .badge { background: var(--warn); color: #222; font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 10px; }
  nav { display: flex; gap: 4px; }
  nav button { background: transparent; border-color: transparent; }
  nav button.active { background: var(--panel2); border-color: var(--border); color: var(--accent); }
  .conn { display: flex; gap: 8px; align-items: center; }
  .dot { width: 10px; height: 10px; border-radius: 50%; background: #666; }
  .dot.connected { background: var(--ok); box-shadow: 0 0 8px var(--ok); }
  .dot.connecting { background: var(--warn); }
  .banner { padding: 8px 20px; font-size: 14px; }
  .banner.bad { background: #4a2326; color: #ffc9c9; }
  .banner.warn { background: #4d3a14; color: #ffd98a; }
  main { padding: 18px 20px 40px; }
</style>
