<script lang="ts">
  import { app } from './store.svelte'
  import { checkFirmware, flashFirmware, type ByteLink, type FirmwareInfo, type FlashProgress } from './flasher'
  import {
    openByteLink, requestBootloaderPort, touchToBootloader, waitBootloaderPort, webSerialSupported,
    type SerialPortLike,
  } from './transports/webserial'
  import { createSambaSim } from './transports/sambaSim'

  let { onbusy }: { onbusy: (b: boolean) => void } = $props()

  type Phase = 'idle' | 'running' | 'needPort' | 'done' | 'error'
  let phase = $state<Phase>('idle')
  let bin = $state<Uint8Array | null>(null)
  let fileName = $state('')
  let info = $state<FirmwareInfo | null>(null)
  let keep = $state(true)
  let progress = $state<FlashProgress | null>(null)
  let log = $state<string[]>([])
  let error = $state('')
  let demo = $state(false)

  const hex = (n: number) => '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0')
  const add = (s: string) => (log = [...log, s])
  const setPhase = (p: Phase) => {
    phase = p
    const busy = p === 'running' || p === 'needPort'
    app.flashing = busy
    onbusy(busy)
  }

  async function pick(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0]
    if (!f) return
    fileName = f.name
    bin = new Uint8Array(await f.arrayBuffer())
    info = checkFirmware(bin)
    phase = 'idle'
    error = ''
    log = []
    progress = null
  }

  async function run(link: ByteLink) {
    const r = await flashFirmware(link, bin!, (p) => {
      if (progress?.step !== p.step) add(p.text.replace(/\s\d+ %$/, '…'))
      progress = p
    })
    add(`Bootloader : ${r.version}`)
    setPhase('done')
  }

  async function runOnPort(port: SerialPortLike) {
    const link = await openByteLink(port)
    try { await run(link) } finally { await link.close() }
  }

  function fail(e: unknown) {
    error = e instanceof Error ? e.message : String(e)
    setPhase('error')
  }

  async function start() {
    if (!bin || !info?.ok) return
    demo = app.demo && app.connected
    const what = demo ? 'le boîtier SIMULÉ (démo)' : 'le Regulator'
    if (!confirm(`Flasher « ${fileName} » (${bin.length} o) sur ${what} ?\n\n` +
      'Le flashage efface aussi les réglages enregistrés dans la carte.' +
      (keep && app.connected ? '\nIls vont être sauvegardés pour pouvoir les restaurer ensuite.' : ''))) return
    log = []
    error = ''
    progress = null
    setPhase('running')
    try {
      if (app.connected) {
        if (keep) add('Sauvegarde des réglages actuels…')
        await app.prepareFirmwareUpdate(keep)
      }
      if (demo) {
        add('Démo : bootloader simulé.')
        await run(createSambaSim({ eraseMs: 1200 }))
        return
      }
      add('Passage de la carte en mode bootloader…')
      const touched = await touchToBootloader()
      const port = await waitBootloaderPort(touched ? 8000 : 1500)
      if (!port) {
        add('Port du bootloader à sélectionner (première fois, ou carte déjà en mode bootloader).')
        setPhase('needPort')
        return
      }
      await runOnPort(port)
    } catch (e) { fail(e) }
  }

  // clic utilisateur : le sélecteur de port du navigateur exige un geste
  async function choosePort() {
    try {
      const port = await requestBootloaderPort()
      setPhase('running')
      await runOnPort(port)
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') return // sélecteur annulé
      fail(e)
    }
  }

  function cancel() {
    setPhase('idle')
    add('Annulé.')
  }

  async function reconnect() {
    await new Promise((r) => setTimeout(r, 1500)) // le temps que le port de l'application réapparaisse
    await app.connect({ demo })
  }

  const pct = $derived(progress ? Math.round((progress.done / progress.total) * 100) : 0)
</script>

<div class="flash">
  <p class="muted small">
    Fichier attendu : <span class="mono">.pio/build/seeed_xiao/firmware.bin</span> (compilé par PlatformIO).
    Fermez les autres logiciels qui utilisent le port (driver ASCOM, appli Windows, ScriptCommunicator).
  </p>

  <div class="row">
    <input type="file" accept=".bin" onchange={pick} disabled={phase === 'running' || phase === 'needPort'} />
  </div>

  {#if info}
    {#if info.ok}
      <p class="ok small mono">✓ {fileName} - {info.size} o - pile {hex(info.stack)} - reset {hex(info.reset)}</p>
    {:else}
      <p class="bad small">✗ {info.error}</p>
    {/if}
  {/if}

  <label class="row small">
    <input type="checkbox" bind:checked={keep} disabled={!app.connected || phase === 'running'} />
    Sauvegarder les réglages actuels pour les restaurer après le flashage
    {#if !app.connected}<span class="muted">(boîtier non connecté)</span>{/if}
  </label>

  {#if !webSerialSupported() && !(app.demo && app.connected)}
    <p class="bad small">Web Serial indisponible : utilisez Chrome ou Edge (ou le mode Démo).</p>
  {/if}

  <div class="row">
    <button class="primary" disabled={!info?.ok || phase === 'running' || phase === 'needPort'} onclick={start}>
      Flasher le firmware
    </button>
    {#if phase === 'needPort'}
      <button class="primary" onclick={choosePort}>Choisir le port du bootloader…</button>
      <button onclick={cancel}>Annuler</button>
    {/if}
    {#if phase === 'done'}
      <button class="primary" onclick={reconnect}>Reconnecter le boîtier</button>
    {/if}
  </div>

  {#if phase === 'needPort'}
    <p class="small">
      Dans la liste, choisissez le port Seeed du <b>bootloader</b> (nouveau port COM).
      S'il n'apparaît pas : court-circuitez <b>deux fois rapidement</b> les pastilles RST de la XIAO
      (LED orange qui « respire »), puis recliquez.
    </p>
  {/if}

  {#if progress}
    <progress max="100" value={pct}></progress>
    <p class="small mono">{progress.text}</p>
  {/if}

  {#if log.length}
    <pre class="log mono">{log.join('\n')}</pre>
  {/if}

  {#if phase === 'error'}
    <p class="bad small">✗ {error}</p>
    <p class="small">
      Si la carte est restée en mode bootloader (LED orange qui « respire »), le firmware est peut-être effacé :
      relancez simplement le flashage, le bootloader (protégé) n'est jamais touché.
    </p>
  {/if}
  {#if phase === 'done'}
    <p class="ok small">
      ✓ Terminé. Reconnectez le boîtier{app.savedSettings ? ', puis restaurez vos réglages dans l’onglet Réglages' : ''}.
    </p>
  {/if}
</div>

<style>
  .flash { display: flex; flex-direction: column; gap: 10px; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .small { font-size: 13px; margin: 0; }
  .ok { color: var(--ok); }
  .bad { color: var(--bad); }
  progress { width: 100%; accent-color: var(--accent); }
  .log { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 8px; margin: 0;
    font-size: 12.5px; max-height: 160px; overflow: auto; white-space: pre-wrap; }
</style>
