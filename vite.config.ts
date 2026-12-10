import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // chemins relatifs : l'application fonctionne à la racine d'un domaine comme dans un sous-dossier
  // (ex. GitHub Pages : https://utilisateur.github.io/nom-du-depot/)
  base: './',
  plugins: [svelte()],
})
