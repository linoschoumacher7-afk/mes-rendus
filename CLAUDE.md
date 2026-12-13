# Mes Rendus — notes pour Claude Code

PWA iPhone personnelle qui suit les rendus, quiz, examens et notes d'un étudiant sur Brightspace (D2L) et le notifie.
Utilisateur **débutant** : expliquer en français simple, instructions clic par clic, avancer par phases et attendre son « OK ».

## Règles absolues
- **Dépôt public** (minutes GitHub Actions illimitées) → aucune donnée perso dans le code, les commits ni les **logs** :
  utiliser `log()` de `collector/log.js` (masquage) ; détails perso seulement via `logPrivate()` (local uniquement).
  Ne pas écrire le nom de l'école, l'e-mail ou l'URL Brightspace dans les fichiers versionnés : ils viennent des secrets / `.env`.
- Ne jamais demander de mot de passe dans le chat. Secrets : GitHub Secrets + `.env` local (ignoré par Git, ne pas l'afficher).
- Ne jamais contourner une vérification Microsoft (MFA, captcha…) → `NeedsHumanError`, notifier, `npm run relogin` sur le Mac.
- Un mot de passe refusé n'est jamais réessayé (empreinte dans `vault.bad_cred_fp`) pour ne pas bloquer le compte.
- Max 1 requête/s vers Brightspace, pas de téléchargement de fichiers.

## Architecture
- `collector/` (Node 24, GitHub Actions cron `*/10`, `.github/workflows/collect.yml`)
  - `index.js` orchestre : iCal → session (cookies chiffrés AES-GCM dans `vault`) → API `/d2l/api` → fusion → Supabase.
  - `login.js` Playwright (Chromium installé seulement si reconnexion nécessaire). `brightspace.js` client API.
  - `ical.js` flux iCal personnel (source de secours, garde seulement échéances/examens). `normalize.js` dédoublonnage + priorité.
  - IDs : `api:devoir:<ou>:<folderId>`, `api:quiz:<ou>:<quizId>`, `ical:<sha1(uid)>`, `perso:<uuid>`.
- `supabase/schema.sql` : tables `items` (écrite par le collecteur), `item_state` (fait/reporté, écrite par l'app),
  `courses`, `collector_status`, `vault` (illisible par l'app), `app_owner` (RLS : seul le propriétaire lit).
- `app/` : PWA statique sans build, publiée par GitHub Pages (`.github/workflows/pages.yml`). supabase-js via esm.sh.
  Connexion **e-mail + mot de passe de l'app** (le gratuit Supabase n'autorise pas à mettre un code dans l'e-mail ; un lien magique s'ouvrirait dans Safari, pas dans la PWA). Mot de passe choisi via `npm run set-password` (Terminal). Inscriptions désactivées. `?demo` = fausses données.

## Notifications (phase 2)
- `collector/notify.js` : événements (nouveau devoir/quiz/examen, date modifiée, nouvelle note, relance J-`settings.remind_days`,
  panne > 1 h, reconnexion Microsoft, mot de passe refusé) → clé unique dans `notif_log` (jamais 2 fois). Max 8 par passage.
- Abonnements dans `push_subscriptions` (écrits par l'app). Bouton test = notif locale + ligne `push_requests` envoyée au passage suivant.
- Clés VAPID : publique dans `app/config.js`, privée dans `.env` + secret GitHub `VAPID_PRIVATE_KEY`.
- `.github/workflows/keepalive.yml` réactive chaque lundi les workflows planifiés (pause GitHub après 60 j sans activité).

## Règles métier
- Priorité selon la date limite uniquement : 🔴 < 48 h ou dépassée avec dépôt tardif possible (fin de dépôt future,
  ou pas de fin et retard < 14 j) ; 🟠 48 h–7 j ; ⚪ > 7 j ou sans date. Seuils réglables (phase 3).
- Rendu/fait → onglet Terminé. Examen passé → « Passé ». Dépassé sans dépôt possible → « Clos, non rendu ».
- Heure de Paris partout à l'affichage ; stockage en UTC.

## Commandes
- `npm run test:local` : collecte à blanc avec navigateur visible + dump des réponses API dans `debug/`.
- `npm run relogin` : connexion manuelle (vérification Microsoft) → session enregistrée dans Supabase.
- `npm run icons` : régénère les icônes.

## Phases
0 ✅ vérifs · 1 ✅ échéances + notes dans l'app · 2 ⏳ notifications push (web-push, VAPID, test, relance J-7, panne > 1 h)
· 3 notes/moyennes, fait/reporter/tâches perso, réglages · 4 mails école (Graph, sinon alternative)
· 5 après ≥ 1 semaine fiable : rappeler à l'utilisateur de supprimer lui-même son ancien brief de 9h30.
