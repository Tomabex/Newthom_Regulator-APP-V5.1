<script lang="ts">
  import type { Snippet } from 'svelte'
  let { title, onclose, children }: { title: string; onclose: () => void; children: Snippet } = $props()
  let el: HTMLDialogElement
  $effect(() => { el.showModal() })
</script>

<dialog bind:this={el} {onclose} onclick={(e) => { if (e.target === el) el.close() }}>
  <div class="head">
    <h2>{title}</h2>
    <button onclick={() => el.close()} aria-label="Fermer">✕</button>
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
