# BACKEND RDV - CLINIQUE MAMOU

## Demarrage

1. Installer Node.js (version 22+ recommandee).
2. Depuis le dossier du projet, lancer:

```powershell
npm start
```

Le site et l'API seront servis sur `http://127.0.0.1:3000`.

Note: le serveur utilise `node:sqlite`, disponible sur les versions recentes de Node.js (v22+). Sur Node 24, ce module est encore marque experimental, mais il fonctionne correctement pour ce projet.

## URLs utiles

- Site: `http://127.0.0.1:3000/`
- Prise de rendez-vous: `http://127.0.0.1:3000/appoinment.html`
- Administration: `http://127.0.0.1:3000/admin-rendezvous.html`
- Sante API: `http://127.0.0.1:3000/api/health`

## Variables d'environnement optionnelles

- `PORT`: change le port du serveur.
- `HOST`: change l'hote d'ecoute.
- `APPOINTMENTS_DB_PATH`: chemin personnalise du fichier SQLite si vous ne voulez pas utiliser `data/appointments.db`.
- `NOTIFICATIONS_LOG_PATH`: chemin personnalise du fichier de logs des notifications.
- `ADMIN_PASSWORD`: mot de passe de l'espace d'administration. Sans vrai mot de passe, le serveur en genere un temporaire et l'affiche au demarrage. `change-me` et les valeurs d'exemple sont refusees.
- `BREVO_API_KEY`: cle API Brevo. Si elle est definie, Brevo devient le canal email prioritaire.
- `BREVO_SENDER_EMAIL`: email expediteur pour Brevo (doit etre valide dans Brevo).
- `BREVO_SENDER_NAME`: nom expediteur pour Brevo.
- `BREVO_SANDBOX`: mettre `true` pour demander a Brevo de simuler l'envoi sans delivrer le message.
- `CLINIC_NAME`: nom affiche dans les messages automatiques. Valeur par defaut: `Clinique Medicale Mamou SARL`.
- `CLINIC_PHONE`: numero affiche dans les messages automatiques.
- `CLINIC_NOTIFICATION_EMAIL`: adresse email destinataire des notifications email. Valeur par defaut: `contact@cliniquemamou.bf`.
- `CLINIC_REPLY_EMAIL`: adresse de reponse pour les notifications email. Valeur par defaut: meme valeur que `CLINIC_NOTIFICATION_EMAIL`.
- `CLINIC_WHATSAPP_NUMBER`: numero expediteur/reference pour le payload WhatsApp.
- `PUBLIC_BASE_URL`: URL publique du site (ex: `https://www.cliniquemamou.bf`) pour generer un lien de suivi dans les messages.
- `EMAIL_WEBHOOK_URL`: webhook de secours pour l'email si `BREVO_API_KEY` n'est pas defini.
- `WHATSAPP_WEBHOOK_URL`: webhook appele a chaque creation ou mise a jour de rendez-vous pour le circuit WhatsApp.
- `NOTIFICATION_WEBHOOK_URL`: webhook generique supplementaire.

## Stockage

- Base de donnees principale: `data/appointments.db`
- Fichier JSON heritage pour migration initiale: `data/appointments.json`
- Historique des notifications: `data/notifications.log`

## Templates automatiques de notification

Le serveur genere maintenant deux templates automatiques a chaque creation ou mise a jour:

- `email`: message destine a l'equipe de la clinique (notification interne)
- `whatsapp`: message destine au patient, en utilisant `patientPhone`

En plus:

- le site affiche un bouton WhatsApp gratuit (`wa.me`) avec message pre-rempli sur les formulaires de rendez-vous
- la page de confirmation affiche aussi un bouton WhatsApp direct vers la clinique

Si un webhook n'est pas configure, un apercu du message genere est tout de meme ecrit dans `data/notifications.log`.

## Mode Brevo direct

Si `BREVO_API_KEY` est defini:

- le serveur envoie directement l'email a Brevo
- `EMAIL_WEBHOOK_URL` n'est plus utilise pour l'email
- le log stocke le provider `brevo` et l'identifiant `messageId` retourne

Brevo recoit un envoi transactionnel construit a partir du template email (sujet, texte, HTML, tags, reply-to).

## Structure du payload email (mode webhook de secours)

Si `BREVO_API_KEY` n'est pas defini mais que `EMAIL_WEBHOOK_URL` l'est, alors le webhook recoit un JSON de ce type:

```json
{
  "channel": "email",
  "event": "appointment.created",
  "to": "contact@cliniquemamou.bf",
  "replyTo": "contact@cliniquemamou.bf",
  "subject": "[Clinique Medicale Mamou SARL] Nouveau rendez-vous - Nom Patient",
  "text": "Bonjour, ...",
  "html": "<p>Bonjour, ...</p>",
  "metadata": {
    "appointmentId": "RDV-...",
    "patientPhone": "+226...",
    "status": "pending"
  }
}
```

## Structure du payload WhatsApp

Le webhook `WHATSAPP_WEBHOOK_URL` recoit un JSON de ce type:

```json
{
  "channel": "whatsapp",
  "event": "appointment.created",
  "from": "+226...",
  "to": "+226...",
  "templateName": "appointment_created_fr",
  "templateLanguage": "fr",
  "message": "Bonjour ..., votre demande de rendez-vous ...",
  "variables": {
    "clinicName": "Clinique Medicale Mamou SARL",
    "appointmentId": "RDV-...",
    "patientName": "Nom Patient",
    "service": "Vaccination",
    "doctor": "Dr ...",
    "dateTime": "31 decembre 2099 a 14:00",
    "status": "En attente",
    "clinicPhone": "+226 ...",
    "appointmentLink": ""
  }
}
```

## Payload webhook generique

Si `NOTIFICATION_WEBHOOK_URL` est defini, le webhook recoit:

- la fiche du rendez-vous
- le template email deja genere
- le template WhatsApp deja genere

Cela permet de choisir cote automatisation quel canal envoyer.

## Demonstration

`npm run demo` lance le site avec une base a part (`data/demo`), recreee a chaque lancement et remplie de patients fictifs. Le mot de passe Super Admin s'affiche au demarrage (`DEMO_PASSWORD` pour le choisir). Aucun email ni webhook n'est envoye.

## Emplacement des donnees

Journaux, reglages (`clinic-config.json`) et sauvegardes (`backups/`) sont ranges dans le dossier de la base. Le fichier `clinic-config.json` a la racine ne sert que de valeurs de depart: les reglages modifies depuis l'administration vont dans `data/clinic-config.json`.

## Sauvegarde et restauration

- Une copie `auto-...db` par jour dans `data/backups/`, 30 conservees. Copiez-les aussi hors du serveur.
- Pour restaurer: arreter le serveur, remplacer `data/appointments.db` par la copie choisie, relancer.

## Comptes, planning, historique

- Comptes des employes: Parametres > Comptes (Super Admin). Les mots de passe `ADMIN_PASSWORD` et `SUPER_ADMIN_PASSWORD` restent utilisables avec l'identifiant vide.
- Planning des medecins: Parametres > Planning. Une case vide suit les horaires de la clinique.
- Le patient peut deplacer ou annuler depuis sa page de confirmation. Un rendez-vous deplace repasse en attente.
- Historique: table `appointment_events`, sans nom ni telephone de patient.
- Avec `PUBLIC_BASE_URL` en `https://`, le cookie admin est marque `Secure` et les messages WhatsApp contiennent le lien de gestion du rendez-vous.

## Regles de reservation (formulaire public)

- Le patient choisit une date, puis une heure parmi les creneaux libres (`GET /api/availability`).
- Seuls les creneaux de `clinic-config.json` (`timeSlots`) sont proposes, et seulement pendant les horaires du jour (`hours`). Un creneau dure 30 minutes et doit finir avant la fermeture.
- Les rendez-vous se prennent au plus `bookingWindowDays` jours a l'avance (90 par defaut).
- Le service et le medecin doivent faire partie des listes de la clinique.
- "Autre / Non specifie" ne bloque pas le creneau: la clinique attribue le medecin ensuite.
- Un meme numero de telephone ne peut pas envoyer deux demandes au meme creneau.
- Heures interpretees a l'heure du Burkina Faso (UTC+0), quel que soit le fuseau du serveur.

## Confidentialite

- La note interne (`adminNote`) n'est jamais incluse dans les messages WhatsApp destines au patient.
- Seuls les fichiers du site sont servis (pages `.html` a la racine, `css/`, `js/`, `images/`, `mamouimage/`, `plugins/`). La base `data/`, le code serveur, les fichiers `.md`, la configuration et `.git` ne sont jamais accessibles depuis le navigateur.
- A la creation, chaque rendez-vous recoit un code d'acces. La page de confirmation du patient (`confirmation.html?appointment=...&token=...`) ne s'affiche qu'avec ce code.
- `GET /api/health` ne renvoie plus aucun numero de rendez-vous.
- `TRUST_PROXY=true` seulement derriere un proxy qui ajoute `X-Forwarded-For`.

## API principale

- `GET /api/availability?date=AAAA-MM-JJ&doctor=...` (creneaux libres, sans donnee patient)
- `GET /api/admin/session`
- `POST /api/admin/login`
- `POST /api/admin/logout`
- `GET /api/admin/appointments` (liste filtree, plus `counts` calcule sur tous les rendez-vous)
- `POST /api/admin/appointments` (saisie par l'accueil, statut `confirmed` par defaut)
- `GET /api/admin/agenda?from=AAAA-MM-JJ&to=AAAA-MM-JJ` (31 jours maximum)
- `PATCH /api/admin/appointments/:id`
- `GET /api/appointments/:id?token=...`
- `POST /api/appointments`
- `POST /api/appointments/:id/cancel` et `/reschedule` (avec le code d'acces du patient)
- `GET /api/admin/appointments/:id/history`, `POST /api/admin/appointments/:id/reminder`
- `GET/POST /api/admin/users`, `PATCH /api/admin/users/:id` (Super Admin)
- `GET /api/admin/stats?from=...&to=...`
