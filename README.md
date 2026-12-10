# Newthom Regulator V5 — application web

Supervision et réglage du boîtier de régulation de télescope **Newthom Regulator V5** (firmware 5.1).
Application web (Svelte + TypeScript) qui dialogue avec le boîtier par USB grâce à l'API **Web Serial**.

## Utilisation

- Navigateur **Chrome ou Edge** (Firefox et Safari ne gèrent pas Web Serial).
- Ouvrir l'application, brancher le boîtier, cliquer sur **Connecter** et choisir le port la première fois.
- Un seul programme à la fois peut utiliser le port COM : fermer l'application avant d'utiliser le driver ASCOM, et inversement.
- Le bouton **Démo** lance un simulateur de boîtier, sans matériel.
- L'application s'installe comme un logiciel (icône d'installation dans la barre d'adresse) et fonctionne ensuite sans réseau.

## Développement

Prérequis : [Node.js](https://nodejs.org) 22 ou plus récent.

```sh
npm install
npm run dev       # serveur de développement : http://localhost:5173
npm run check     # vérification des types
npm run build     # version publiable dans dist/
npm run preview   # sert dist/ pour tester la version publiée (PWA, hors ligne)
```

Structure :

| Fichier | Rôle |
|---|---|
| `src/lib/protocol.ts` | Protocole série (`<CMD>` → `valeur#`), sémaphore, lecture/écriture des réglages |
| `src/lib/transports/webserial.ts` | Port série réel (Web Serial, 9600 bauds 8N1, DTR/RTS) |
| `src/lib/transports/simulator.ts` | Simulateur du firmware (ajouter `?nan` à l'adresse : capteur d'ambiance en panne) |
| `src/lib/store.svelte.ts` | État de l'application, boucle de relevé |
| `src/lib/Supervision.svelte`, `SettingsPanel.svelte`, `Graphs.svelte` | Écrans |
| `public/sw.js`, `public/manifest.webmanifest` | Mode hors ligne et installation (PWA) |

## Déploiement (GitHub Pages)

Chaque envoi sur la branche `main` compile et publie le site via `.github/workflows/deploy.yml`.
Dans les réglages du dépôt : **Settings → Pages → Source : GitHub Actions** (une seule fois).
L'application est alors disponible à `https://<utilisateur>.github.io/<nom-du-dépôt>/`.

L'HTTPS est indispensable à Web Serial (hors `localhost`).
