<script lang="ts">
  import type { Snippet } from 'svelte'
  // locked : fermeture impossible (Échap, clic à côté, ✕) - ex. pendant un flashage
  let { title, onclose, children, locked = false }: { title: string; onclose: () => void; children: Snippet; locked?: boolean } = $props()
  let el: HTMLDialogElement
  $effect(() => { el.showModal() })
</script>

<dialog bind:this={el} {onclose} oncancel={(e) => { if (locked) e.preventDefault() }}
  onclick={(e) => { if (e.target === el && !locked) el.close() }}>
  <div class="head">
    <h2>{title}</h2>
    <button onclick={() => el.close()} aria-label="Fermer" disabled={locked}>✕</button>
  </div>
  {@render children()}
</dialog>

<style>
  dialog {
    background: var(--panel); color: var(--text); border: 1px solid var(--border); border-radius: 10px;
    padding: 16px 18px; width: min(640px, 92vw); box-shadow: 0 20px 60px rgba(0, 0, 0, .6);
  }
  dialog::backdrop { background: rgba(0, 0, 0, .55); }
  .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
  .head h2 { margin: 0; }
  .head button { padding: 2px 9px; }
</style>
