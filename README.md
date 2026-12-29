# PGLOG — Catalogues digitaux

Vous créez un catalogue sur Canva, vous l'exportez en PDF et vous l'envoyez ici. Vous obtenez un lien propre (`https://votre-domaine.fr/c/mon-catalogue`) qui ouvre un livre feuilletable, sans watermark ni mention de la plateforme.

- **Gratuit dans les limites de l'étape 5** : tout est chez Cloudflare (site, base de données, fichiers). Aucune API payante.
- **Conversion dans le navigateur** : votre navigateur (pdf.js) calcule chaque page en haute définition à partir du PDF vectoriel au moment de l'upload. Le serveur ne fait aucun calcul lourd et les clients ne téléchargent jamais le PDF pour feuilleter.
- **Qualité du PDF d'origine** : pages par défaut en 1600 px, et pages HD en 3200 px que le lecteur charge seul quand on zoome ou sur un grand écran Retina. Le petit texte reste net même à 400 %.
- **Aperçu soigné** : titre, description et image de couverture apparaissent quand le lien est collé dans WhatsApp, LinkedIn ou un mail.
- **PDF téléchargeable** : votre fichier Canva d'origine, sans aucune recompression (texte net et sélectionnable, liens cliquables), réglé pour s'ouvrir en doubles pages.
- **Liens permanents** : un lien fonctionne tant que vous ne le désactivez pas depuis l'administration.

> 👉 En ligne sur <https://www.pgd-catalogues.workers.dev> (administration : `/admin`).

---

## Sommaire

1. [Prérequis](#1-prérequis)
2. [Installer sur Cloudflare](#2-installer-sur-cloudflare)
3. [Lancer le projet en local](#3-lancer-le-projet-en-local)
4. [Utilisation au quotidien](#4-utilisation-au-quotidien)
5. [Limites du gratuit](#5-limites-du-gratuit)
6. [Brancher un domaine personnalisé](#6-brancher-un-domaine-personnalisé)
7. [Durée des liens et envoi par e-mail (Outlook)](#7-durée-des-liens-et-envoi-par-e-mail-outlook)
8. [Architecture et sécurité](#8-architecture-et-sécurité)
9. [Dépannage](#9-dépannage)

---

## 1. Prérequis

1. Un compte **Cloudflare** avec **R2** activé (carte bancaire demandée, même pour l'offre gratuite).
2. **Node.js 22 ou plus récent** (<https://nodejs.org>, version LTS).
3. Pour publier des catalogues : **Chrome, Edge ou Firefox** récent sur ordinateur. Safari ne sait pas encoder les images en WebP.

## 2. Installer sur Cloudflare

### Mettre en ligne une modification

`git push` ne met **pas** le site à jour. Depuis le dossier du projet :

```bash
npm install
npx wrangler login      # une seule fois par ordinateur
npm run deploy
```

Changer le mot de passe de l'administration : `npm run password` (effet immédiat, déconnecte toutes les sessions).

### Tout réinstaller de zéro

1. `npx wrangler login`
2. Fichiers : `npx wrangler r2 bucket create pgd-catalogues`, puis `npx wrangler r2 bucket create pgd-cache`.
3. Base : `npx wrangler d1 create pgd-catalogues`, recopiez le `database_id` affiché dans `wrangler.jsonc` (deux fois), puis `npm run db:schema`.
4. Relais des fichiers : `npm run deploy:fichiers`. Mettez l'adresse affichée dans `R2_PUBLIC_URL` (`wrangler.jsonc`).
5. Site : `npm run deploy`. Mettez son adresse dans `.env.production`, puis relancez `npm run deploy`.
6. Secrets : `npm run password`, puis une même longue chaîne aléatoire pour les deux programmes :
   `npx wrangler secret put R2_SIGNING_SECRET` et `npx wrangler secret put SIGNING_SECRET -c cloudflare/fichiers.wrangler.jsonc`.

### Anciennes adresses

`pgd-catalogues.netlify.app` et `pglog.vercel.app` ne servent plus qu'à rediriger les liens déjà envoyés (`redirection/_redirects` et `vercel.json`). Ne supprimez pas ces deux projets tant que des clients peuvent avoir d'anciens liens.

## 3. Lancer le projet en local

1. `git clone https://github.com/Paris-Gastronomy-Distribution/PGLOG.git`, puis `npm install` dans le dossier.
2. Copiez `.env.example` en `.env.local` et choisissez un `ADMIN_PASSWORD`.
3. `npm run dev`, puis ouvrez <http://localhost:3000/c/demo> ou <http://localhost:3000/admin>.

En local, les catalogues sont enregistrés sur votre ordinateur (dossier `.local-data/`, ignoré par git) : rien ne touche au site en ligne.

## 4. Utilisation au quotidien

1. **Sur Canva** : *Partager → Télécharger → PDF Standard*. Le poids maximum est de 500 Mo par PDF, mais un PDF léger se télécharge plus vite chez vos clients.
2. Ouvrez `https://votre-domaine/admin` et saisissez le mot de passe (`ADMIN_PASSWORD`). La session dure 30 jours.
3. **Accueil** : la liste de vos catalogues. Cliquez sur **Nouveau catalogue**.
4. **1 · Le PDF** : glissez le fichier dans la zone (ou cliquez pour le choisir). Un aperçu de la couverture et le nombre de pages s'affichent. Le titre est pré-rempli depuis le nom du fichier.
5. **2 · Les informations** :
   - **Titre** : visible par vos clients et dans l'aperçu WhatsApp/LinkedIn ;
   - **Lien** : se remplit tout seul depuis le titre, reste modifiable, et indique s'il est disponible ;
   - **Description** (facultatif), **couleur des boutons** du lecteur ;
   - **Proposer le téléchargement en PDF** (activé par défaut) : ajoute le bouton « Télécharger ». C'est votre PDF d'origine, réglé pour s'ouvrir en doubles pages comme le lecteur.
6. Cliquez sur **Publier le catalogue**. L'écran de chargement affiche la progression réelle (« Conversion de la page 7/24 »). **Gardez l'onglet ouvert** : la conversion se fait dans votre navigateur. **Annuler** nettoie ce qui a déjà été envoyé.
7. **Lien prêt** : **Copier le lien**, **Ouvrir**, ou envoyez-le directement par **WhatsApp** ou **e-mail**.
8. Depuis l'accueil, chaque catalogue propose : **Copier le lien**, **Ouvrir**, **Renommer / modifier** et **Supprimer**.
   - **Modifier** : titre, description, couleur, téléchargement PDF (s'il n'existe pas encore, choisissez le PDF d'origine) et **Lien actif**. Le lien ne change jamais.
   - **Lien actif** décoché : le lien affiche « Ce catalogue n'est plus en ligne ». Rien n'est supprimé, vous pouvez le réactiver à tout moment. Le badge « Lien désactivé » apparaît sur la carte.
   - **Supprimer** : la fiche et tous ses fichiers sont effacés, définitivement.

## 5. Limites du gratuit

| Service Cloudflare | Limite gratuite | Ce que ça représente |
|---|---|---|
| R2 (fichiers) | 10 Go, trafic non facturé | Un catalogue de 24 pages occupe environ 30 à 45 Mo, plus son PDF (500 Mo au maximum) : environ 70 catalogues avec un PDF de 100 Mo, ou 200 avec un PDF plus léger. **Au-delà, Cloudflare facture** environ 0,02 $ par Go et par mois. La place utilisée est affichée en bas de l'accueil de l'administration. |
| Workers (site et relais) | 100 000 requêtes/jour | Une requête par page de catalogue affichée, par ouverture de lien et par PDF téléchargé. Au-delà, erreurs jusqu'à minuit UTC. |
| Workers | 10 ms de calcul par requête | Un catalogue en cache demande environ 3 ms. L'administration et le premier affichage d'un catalogue dépassent (12 à 250 ms mesurés) : Cloudflare l'a toléré dans tous les essais, sans le garantir. Si une « Error 1102 » apparaît, l'offre Workers payante (environ 5 $ par mois) règle le problème. |
| D1 (base) | 5 Go, 5 millions de lignes lues/jour | Très loin des besoins du site. |

## 6. Brancher un domaine personnalisé

Avec un domaine ajouté au compte Cloudflare : **Workers & Pages → www → Settings → Domains & Routes → Add → Custom domain**. Mettez ensuite cette adresse dans `.env.production`, `redirection/_redirects` et `vercel.json`, puis `npm run deploy` et `git push`. L'adresse `workers.dev` continue de fonctionner.

Pour les fichiers, faites de même sur le programme `fichiers` ; ne changez `R2_PUBLIC_URL` que si `cover_url` et `pdf_url` sont aussi corrigés en base.

## 7. Durée des liens et envoi par e-mail (Outlook)

### Un lien reste valable tant que vous ne le désactivez pas

- L'adresse `/c/{lien}` ne dépend d'aucun jeton ni d'aucune date d'expiration : les pages sont des fichiers publics du stockage, la fiche est en base.
- Renommer, changer la couleur ou le PDF ne change **jamais** le lien.
- Le lien cesse de fonctionner dans trois cas seulement : vous décochez **Lien actif**, vous **supprimez** le catalogue, ou l'hébergement est interrompu.
- Pour que l'hébergement ne s'interrompe pas : surveillez les limites de l'étape 5, et gardez les projets Netlify et Vercel qui redirigent les anciens liens.
- Désactiver un lien masque le lecteur. Un fichier déjà téléchargé (le PDF) reste évidemment chez la personne qui l'a.

### Envoyer le lien par Outlook sans finir en spam

Un lien seul ne bloque jamais l'envoi d'un e-mail. Le classement en spam dépend surtout de votre domaine d'envoi et de la réputation du domaine du lien. Le site est préparé pour ça :

- page catalogue qui répond immédiatement (y compris aux robots de sécurité d'Outlook, *Safe Links*, qui ouvrent le lien avant votre client) ;
- aucune redirection (sauf pour les anciens liens Netlify et Vercel), aucun formulaire, aucun traceur sur les pages clients ;
- titre, description et image d'aperçu propres pour l'aperçu du lien dans Outlook ;
- bouton **E-mail** de l'administration : brouillon en texte simple, un seul lien écrit en clair.

Ce qui reste de votre côté, par ordre d'importance :

1. **Brancher un domaine de l'entreprise** (étape 6), par exemple `catalogues.votre-domaine.fr`. Les adresses gratuites partagées (`*.workers.dev`, `*.netlify.app`) hébergent aussi des sites malveillants et sont plus souvent signalées par Microsoft Defender. Un lien sur le même domaine que l'adresse d'envoi est le signal le plus rassurant pour les filtres.
2. **Envoyer depuis la messagerie de l'entreprise** (Microsoft 365 / Outlook), dont le domaine est authentifié (SPF, DKIM, DMARC : à vérifier avec votre prestataire informatique si ce n'est pas déjà fait).
3. **Écrire le lien en clair** ou sur un texte explicite (« Voir le catalogue »). Évitez les raccourcisseurs (bit.ly…) et un texte de lien qui affiche une autre adresse que la vraie destination.
4. Préférez le lien à la pièce jointe : un PDF lourd joint au mail est plus souvent bloqué qu'un lien.

## 8. Architecture et sécurité

```
Canva ─PDF─▶ /admin (navigateur)
               │ pdf.js : chaque page → <canvas> 3200 px → WebP HD 0.90
               │ réduction → 1600 px → WebP 0.92 (pages par défaut)
               │ + miniature 400 px + aperçu og.jpg 1200×630
               ▼
        URLs d'upload signées (générées par le serveur après vérif. du mot de passe)
               ▼
        relais « fichiers » ─▶ R2   {slug}/page-001.webp …
        site « www »        ─▶ D1   table catalogs
               ▼
        /c/{slug} : le viewer charge uniquement des images légères (StPageFlip)
```

- **Stack** : Next.js 15 (App Router) · TypeScript · Tailwind CSS · Cloudflare Workers, D1 et R2 (OpenNext) · pdfjs-dist · page-flip (StPageFlip).
- **Lecture des catalogues** : côté serveur uniquement. Ni la base ni la liste des fichiers ne sont accessibles publiquement : un lien n'est connu que de ceux qui le reçoivent.
- **Indexation** : les pages catalogue sont marquées `noindex` et n'apparaissent pas dans Google.
- **Cache** : chaque page catalogue est gardée en cache (bucket `pgd-cache`) dès sa première visite. L'admin l'invalide à chaque modification.
- **Images** : servies par le relais `cloudflare/worker.mjs`, sans optimiseur d'images.
- **Qualité des pages** : chaque page est calculée une seule fois depuis le PDF vectoriel, en 3200 px (page HD), puis réduite à 1600 px (page par défaut). Ce suréchantillonnage affine le texte et les filets. Le lecteur mesure l'écran (taille × densité × zoom) : au-delà de 110 % d'agrandissement de la page par défaut, il charge les pages HD, seulement pour la double page visible et ses voisines, puis revient aux pages par défaut pour ménager la mémoire des téléphones. Un catalogue publié avant cette version n'a pas de pages HD : republiez-le pour en profiter.
- **PDF téléchargeable** : le PDF d'origine. Son contenu n'est pas modifié (vérifié octet pour octet : images, polices, textes) ; `pdf-lib` y ajoute seulement l'ouverture en doubles pages (`/PageLayout /TwoPageRight`) et le titre du catalogue. Si le fichier ne se laisse pas réécrire, il est envoyé tel quel. Pour un catalogue publié sans PDF, l'admin choisit le PDF d'origine dans **Modifier** (même nombre de pages exigé).
- **Désactivation** : colonne `is_active` ; un lien désactivé affiche une page sobre « Ce catalogue n'est plus en ligne ».
- **Identité visuelle** : logo dans `public/brand/`, icône d'onglet (chapeau, fichier d'origine) dans `src/app/icon.svg`, `favicon.ico` et `apple-icon.png` pour les anciens clients et l'écran d'accueil iPhone.
- **Catalogue de démonstration** : `/c/demo` est servi depuis `public/demo/` (fichiers générés par `node scripts/generate-demo.mjs`). Visible en local, masqué en ligne.
- **En-têtes HTTP** : pas d'en-tête `X-Powered-By`, `nosniff` partout, et l'administration refuse d'être affichée dans une iframe.
- **Administration** : `/admin` est protégé par un cookie de session signé (HMAC, `httpOnly`, 30 jours). Le middleware bloque `/admin` sans session, et chaque action serveur (création, modification, suppression) revérifie la session. Les fichiers partent du navigateur directement vers le relais R2 via des URLs d'upload signées, chacune valable deux heures pour un seul fichier.
- **Police** : Inter, auto-hébergée via le paquet npm `@fontsource-variable/inter` (aucun appel à Google).

### Commandes utiles

| Commande | Effet |
|---|---|
| `npm run dev` | Serveur de développement sur <http://localhost:3000> |
| `npm run deploy` | Met le site en ligne |
| `npm run deploy:fichiers` | Met en ligne le relais des fichiers |
| `npm run password` | Change le mot de passe de l'administration en ligne |
| `npm run build` | Build de production, sans mise en ligne |
| `npm run start` | Lance le build de production en local |
| `npm run lint` | Vérification ESLint |
| `node scripts/generate-demo.mjs` | Régénère le catalogue de démonstration |

## 9. Dépannage

| Symptôme | Cause probable | Solution |
|---|---|---|
| « Mot de passe non configuré » sur la page de connexion | `ADMIN_PASSWORD` absent | En local : `.env.local`. En ligne : `npm run password`. |
| La publication échoue après plusieurs essais | Connexion instable pendant l'envoi | Cliquez sur **Réessayer** : les fichiers partiels sont nettoyés automatiquement. |
| « Ce navigateur ne sait pas créer d'images WebP » | Safari | Utilisez Chrome, Edge ou Firefox pour l'administration (les clients, eux, peuvent utiliser Safari). |
| « Ce PDF pèse … la limite est de 500 Mo » | Export *PDF Impression* | Sur Canva, exportez en *PDF Standard*. |
| `npm run dev` : *address already in use :::3000* | Un ancien serveur tourne encore | Fermez-le (Gestionnaire des tâches → *Node.js*) ou lancez `npm run dev -- -p 3001`. |
| Un lien collé dans LinkedIn montre un ancien aperçu | Cache de LinkedIn | Passez le lien dans le *Post Inspector* LinkedIn. |
| « Error 1102 » ou « Error 1027 » | Limite de calcul (1102) ou de requêtes du jour (1027) atteinte | Réessayez ; si cela se répète, passez à l'offre Workers payante (étape 5). |
