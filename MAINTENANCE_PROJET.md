# Maintenance Du Projet

Ce document sert de point d'entree rapide pour reprendre le projet sans relire tout le code.

## Vue D'Ensemble

Le projet repose sur 2 blocs:

- Frontend statique: pages HTML/CSS/JS servies par `server.js`
- Backend Node.js sans framework: API HTTP, stockage SQLite, notifications

Le serveur expose le site et l'API sur `http://127.0.0.1:3000` par defaut.

## Fichiers A Connaitre En Priorite

- `server.js`
  Point d'entree principal. Gere l'API, l'auth admin, SQLite, les notifications et le service des fichiers statiques.

- `js/appointments.js`
  Gere le formulaire public de rendez-vous et la page `confirmation.html`.

- `js/admin-rendezvous.js`
  Gere la connexion admin, le tableau des rendez-vous, les mises a jour, les actions de contact et la suppression.

- `js/admin-extras.js`
  Rappels, planning des medecins, comptes des employes et statistiques.

- `lib/accounts.js`
  Comptes des employes (mots de passe haches).

- `demo.js`
  Demonstration avec patients fictifs (`npm run demo`).

- `js/admin-agenda.js`
  Gere l'agenda jour / semaine et la fiche de rendez-vous (saisie par l'accueil, modification).

- `admin-rendezvous.html`
  Interface d'administration.

- `index.html`
  Contient un formulaire rapide de prise de rendez-vous sur la page d'accueil.

- `appoinment.html`
  Page dediee de prise de rendez-vous.

- `confirmation.html`
  Page de recapitulatif d'un rendez-vous cree.

- `data/appointments.db`
  Base SQLite creee automatiquement au demarrage.

- `data/notifications.log`
  Journal technique des notifications envoyees ou echouees.

## Flux Fonctionnel

### 1. Creation D'Un Rendez-Vous

1. Le formulaire HTML porte l'attribut `data-appointment-form`.
2. `js/appointments.js` intercepte l'envoi du formulaire.
3. Le script envoie un `POST /api/appointments`.
4. `server.js` valide les donnees, detecte les doublons, enregistre en base, puis declenche les notifications.
5. Le navigateur redirige vers `confirmation.html?appointment=...`.

### 2. Consultation De La Confirmation

1. `confirmation.html` charge `js/appointments.js`.
2. Le script lit l'identifiant du rendez-vous dans l'URL.
3. Il appelle `GET /api/appointments/:id`.
4. Le detail du rendez-vous est injecte dynamiquement dans la page.

### 3. Gestion Admin

1. `admin-rendezvous.html` affiche d'abord un formulaire de connexion.
2. `js/admin-rendezvous.js` appelle `POST /api/admin/login`.
3. Le serveur cree une session en memoire et renvoie un cookie HttpOnly.
4. L'admin charge ensuite `GET /api/admin/appointments`.
5. Les mises a jour passent par `PATCH /api/admin/appointments/:id`.
6. Les suppressions passent par `DELETE /api/admin/appointments/:id`, uniquement si le statut est `completed` ou `cancelled`.

## Variables D'Environnement Importantes

- `ADMIN_PASSWORD`
  Mot de passe de l'espace admin.

- `APPOINTMENTS_DB_PATH`
  Permet de changer l'emplacement de la base SQLite.

- `NOTIFICATIONS_LOG_PATH`
  Permet de changer l'emplacement du journal des notifications.

- `BREVO_API_KEY`
  Active l'envoi email via Brevo.

- `BREVO_SENDER_EMAIL`
  Adresse expeditrice valide cote Brevo.

- `BREVO_SENDER_NAME`
  Nom affiche comme expéditeur.

- `BREVO_SANDBOX`
  Active ou desactive le mode test Brevo.

- `CLINIC_NOTIFICATION_EMAIL`
  Adresse qui recoit les notifications email internes du site.

- `CLINIC_REPLY_EMAIL`
  Adresse de reponse proposee dans les emails.

- `PUBLIC_BASE_URL`
  Base URL publique pour generer les liens de suivi dans les messages.

## Regles Metier Actuelles

- Le formulaire public ne propose que les creneaux libres, dans les horaires du jour (voir `BACKEND_SETUP.md`).
- "Autre / Non specifie" ne bloque pas le creneau des autres patients.
- Un rendez-vous passe peut etre marque termine; on ne peut pas deplacer un rendez-vous actif dans le passe.
- La page de confirmation demande le code d'acces du rendez-vous (`token`).
- Un medecin ne peut pas avoir 2 rendez-vous actifs sur le meme creneau.
- Un rendez-vous annule ne bloque plus le creneau.
- Un rendez-vous passe ne peut pas etre cree.
- Un rendez-vous ne peut etre supprime par l'admin que s'il est termine ou annule.
- L'email patient est optionnel, mais s'il est rempli il doit etre valide.

## Bonnes Pratiques Pour Les Futures Modifications

- Ajouter d'abord les nouvelles routes API dans `server.js`, puis brancher le frontend.
- Conserver la logique de validation cote navigateur et cote serveur.
- Ne pas modifier les fichiers des plugins tiers si le besoin concerne seulement le metier.
- Verifier `data/notifications.log` avant de diagnostiquer un probleme d'envoi.
- Tester via `http://127.0.0.1:3000` et non en ouvrant les fichiers HTML en `file://`.

## Verification Rapide Apres Modification

1. Lancer `node --check server.js`
2. Lancer `node --check js/appointments.js`
3. Lancer `node --check js/admin-rendezvous.js`
4. Lancer `npm test`
5. Redemarrer le serveur avec `node server.js`
6. Tester un rendez-vous public
7. Tester une connexion admin puis une mise a jour

