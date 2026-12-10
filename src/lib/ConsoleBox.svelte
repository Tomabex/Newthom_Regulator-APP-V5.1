<script lang="ts">
  import { app } from './store.svelte'

  let cmd = $state('HELP')
  let out = $state('')
  let busy = $state(false)

  async function run() {
    if (!cmd.trim() || busy) return
    busy = true
    out = `> <${cmd}>\n` + (await app.raw(cmd).catch((e) => String(e)))
    busy = false
  }
</script>

<form onsubmit={(e) => { e.preventDefault(); void run() }}>
  <input type="text" bind:value={cmd} placeholder="HELP, V, SCA, SWM1C…" disabled={!app.connected} />
  <button class="primary" disabled={!app.connected || busy}>Envoyer</button>
</form>
<p class="muted small">
  Équivalent de ScriptCommunicator : saisissez la commande sans les chevrons. Attention, les commandes d'écriture
  sont appliquées réellement.
</p>
<pre class="mono">{out}</pre>

<style>
  form { display: flex; gap: 8px; }
  form input { flex: 1; width: auto; }
  pre { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 10px; min-height: 140px; max-height: 360px; overflow: auto; font-size: 12.5px; white-space: pre-wrap; margin: 8px 0 0; }
  .small { font-size: 12.5px; }
</style>
