<script lang="ts">
  import { app } from './store.svelte'
</script>

<table>
  <tbody>
    <tr><td class="muted">Application</td><td>Regulator Web 0.1</td></tr>
    <tr><td class="muted">Firmware</td><td class="mono">{app.firmware || '—'}</td></tr>
    <tr><td class="muted">Liaison</td><td class="mono">9600 bauds · 8N1 · DTR/RTS activés</td></tr>
  </tbody>
</table>
<p class="muted small">
  Une seule application peut utiliser le port série à la fois : fermez la connexion ici avant d'utiliser le driver
  ASCOM (et inversement).
</p>

<style>
  td { padding: 3px 14px 3px 0; }
  .small { font-size: 12.5px; }
</style>
