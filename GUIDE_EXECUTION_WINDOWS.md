# GUIDE D'EXECUTION SUR WINDOWS

Ce fichier explique comment lancer le projet sur n'importe quel ordinateur Windows.

## 1. Ce qu'il faut avant de commencer

- Un ordinateur sous Windows 10 ou Windows 11
- Le dossier complet du projet
- Node.js installe sur la machine

Version recommandee de Node.js:

- Node.js 22 ou plus recent

Verification:

```powershell
node -v
```

Si la commande affiche une version, Node.js est installe.

Si ce n'est pas le cas:

1. Aller sur `https://nodejs.org`
2. Telecharger la version LTS
3. Installer Node.js
4. Fermer puis rouvrir le terminal

## 2. Copier le projet sur un autre PC Windows

Il suffit de copier tout le dossier du projet, par exemple:

```text
C:\Clinique MAMOU
```

Le projet n'a pas besoin d'installation speciale supplementaire.

## 3. Ouvrir le projet dans le terminal

### Methode A: PowerShell

1. Ouvrir le dossier du projet dans l'Explorateur Windows
2. Cliquer dans la barre d'adresse
3. Taper:

```text
powershell
```

4. Appuyer sur `Entree`

### Methode B: Invite de commandes (CMD)

1. Ouvrir le dossier du projet
2. Cliquer dans la barre d'adresse
3. Taper:

```text
cmd
```

4. Appuyer sur `Entree`

## 4. Lancer le serveur du projet

### Option la plus simple (recommandee)

Dans le terminal, lancer:

```powershell
node server.js
```

### Option recommandee pour toujours reutiliser la bonne cle locale

Le projet inclut maintenant un demarrage Windows base sur un fichier local non versionne.

1. Copier le fichier d'exemple:

```powershell
Copy-Item .\server.local.example.ps1 .\server.local.ps1
```

2. Ouvrir `server.local.ps1`
3. Remplir vos vraies valeurs:

```powershell
$env:ADMIN_PASSWORD = 'votre-mot-de-passe'
$env:BREVO_API_KEY = 'votre-cle-api-brevo'
$env:BREVO_SENDER_EMAIL = 'email-valide@votredomaine.com'
$env:BREVO_SENDER_NAME = 'Clinique Medicale Mamou SARL'
$env:CLINIC_NOTIFICATION_EMAIL = 'votreadresse@email.com'
$env:CLINIC_REPLY_EMAIL = 'votreadresse@email.com'
```

4. Demarrer le serveur avec:

```powershell
.\start-server.cmd
```

Avantages:

- vous ne retapez plus la cle a chaque lancement
- `server.local.ps1` est ignore par Git
- vos secrets ne partent pas sur GitHub

Si tout fonctionne, vous verrez:

```text
Clinique Mamou server running at http://127.0.0.1:3000
```

Si PowerShell affiche:

```text
Erreur: le port 3000 est deja utilise
```

cela veut dire qu'un autre serveur tourne deja sur le port `3000`.

Dans ce cas, vous avez 3 possibilites:

1. Utiliser directement le serveur deja lance et ouvrir `http://127.0.0.1:3000`
2. Arreter l'ancien serveur puis relancer ce projet
3. Utiliser un autre port

### Arreter l'ancien serveur sur le port 3000

Rechercher le processus:

```powershell
netstat -ano | findstr LISTENING | findstr :3000
```

Puis arreter le PID affiche:

```powershell
Stop-Process -Id 12345
```

Ensuite relancer:

```powershell
node server.js
```

### Utiliser un autre port

Dans PowerShell:

```powershell
$env:PORT=3001
node server.js
```

Puis ouvrir:

```text
http://127.0.0.1:3001
```

### Option avec npm

Si vous preferez utiliser `npm`, tapez:

```powershell
npm.cmd start
```

Note:

- Sur certains Windows, `npm start` ne marche pas dans PowerShell a cause de la politique d'execution.
- Dans ce cas, utilisez `npm.cmd start` ou `node server.js`.

## 5. Ouvrir le site dans le navigateur

Une fois le serveur lance, ouvrir:

```text
http://127.0.0.1:3000
```

Ne pas ouvrir le projet en double-cliquant sur `index.html`.

Important:

- Le site doit etre ouvert via `http://127.0.0.1:3000`
- Sinon, les rendez-vous et l'API ne fonctionneront pas

## 6. Ouvrir l'espace d'administration

Pour acceder a l'administration:

```text
http://127.0.0.1:3000/admin-rendezvous.html
```

## 7. Definir un mot de passe admin

Si aucun mot de passe n'est defini, le serveur en genere un temporaire et l'affiche dans le terminal au demarrage. Il change a chaque redemarrage: definissez le votre.

### Dans PowerShell

```powershell
$env:ADMIN_PASSWORD='votre-mot-de-passe'
node server.js
```

### Dans CMD

```cmd
set ADMIN_PASSWORD=votre-mot-de-passe
node server.js
```

Ensuite, ouvrir:

```text
http://127.0.0.1:3000/admin-rendezvous.html
```

et se connecter avec ce mot de passe.

## 7.b Configurer Brevo (email automatique)

Si vous voulez envoyer les emails automatiquement avec Brevo, il faut configurer les variables d'environnement cote serveur.

Ne jamais mettre la cle API Brevo:

- dans un fichier HTML
- dans un fichier JavaScript du dossier `js`
- dans une page visible par le navigateur

La cle doit rester uniquement cote serveur.

### Variables utiles

- `BREVO_API_KEY`: votre cle API Brevo
- `BREVO_SENDER_EMAIL`: email expediteur valide dans Brevo
- `BREVO_SENDER_NAME`: nom expediteur affiche dans les emails
- `CLINIC_NOTIFICATION_EMAIL`: email qui recoit les notifications du projet
- `CLINIC_REPLY_EMAIL`: email de reponse

### Avant de relancer avec Brevo

Si un ancien serveur tourne deja, arretez-le d'abord pour que les nouvelles variables soient prises en compte:

```powershell
Stop-Process -Id 12345
```

ou simplement:

```text
Ctrl + C
```

dans le terminal ou il tourne.

### PowerShell (test temporaire)

Cette methode est valable seulement pour le terminal actuel.

```powershell
$env:BREVO_API_KEY='votre-cle-api-brevo'
$env:BREVO_SENDER_EMAIL='email-valide@votredomaine.com'
$env:BREVO_SENDER_NAME='Clinique Medicale Mamou SARL'
$env:CLINIC_NOTIFICATION_EMAIL='votreadresse@email.com'
$env:CLINIC_REPLY_EMAIL='votreadresse@email.com'
node server.js
```

### CMD (test temporaire)

```cmd
set BREVO_API_KEY=votre-cle-api-brevo
set BREVO_SENDER_EMAIL=email-valide@votredomaine.com
set BREVO_SENDER_NAME=Clinique Medicale Mamou SARL
set CLINIC_NOTIFICATION_EMAIL=votreadresse@email.com
set CLINIC_REPLY_EMAIL=votreadresse@email.com
node server.js
```

### Enregistrer les variables de maniere permanente dans Windows

Si vous voulez eviter de retaper les variables a chaque fois, utilisez `setx`.

Dans PowerShell:

```powershell
setx BREVO_API_KEY "votre-cle-api-brevo"
setx BREVO_SENDER_EMAIL "email-valide@votredomaine.com"
setx BREVO_SENDER_NAME "Clinique Medicale Mamou SARL"
setx CLINIC_NOTIFICATION_EMAIL "votreadresse@email.com"
setx CLINIC_REPLY_EMAIL "votreadresse@email.com"
```

Important:

- apres `setx`, il faut fermer puis rouvrir PowerShell
- ensuite relancer `node server.js`

### Exemple complet PowerShell

```powershell
$env:BREVO_API_KEY='votre-cle-api-brevo'
$env:BREVO_SENDER_EMAIL='email-valide@votredomaine.com'
$env:BREVO_SENDER_NAME='Clinique Medicale Mamou SARL'
$env:CLINIC_NOTIFICATION_EMAIL='votreadresse@email.com'
$env:CLINIC_REPLY_EMAIL='votreadresse@email.com'
node server.js
```

### Comment verifier que Brevo fonctionne

1. Lancer le serveur
2. Faire un test de rendez-vous sur le site
3. Ouvrir les logs dans un autre terminal

```powershell
Get-Content data\notifications.log -Wait
```

Si Brevo fonctionne correctement, vous ne devez plus voir:

```text
Key not found
```

ni:

```text
BREVO_API_KEY non configure
```

### Si l'email ne part pas

Verifier en priorite:

- la cle `BREVO_API_KEY`
- que `BREVO_SENDER_EMAIL` est bien valide dans votre compte Brevo
- que vous avez bien relance le serveur apres avoir defini les variables
- que `CLINIC_NOTIFICATION_EMAIL` contient la bonne adresse de destination

Important:

- L'email expediteur doit etre valide dans votre compte Brevo.
- Sans configuration Brevo, le projet continue de fonctionner mais l'email n'est pas envoye automatiquement.
- Si vous utilisez `server.local.ps1`, il suffit ensuite de lancer `.\start-server.cmd` a chaque fois.

## 7.c Utiliser WhatsApp gratuitement

Le projet inclut deja un bouton WhatsApp gratuit:

- sur les formulaires de rendez-vous
- sur la page de confirmation

Ce bouton:

- n'utilise pas d'API payante
- ouvre simplement WhatsApp avec un message deja rempli vers la clinique

## 8. Arreter le serveur

Dans le terminal, appuyer sur:

```text
Ctrl + C
```

## 9. Probleme courant: erreur npm dans PowerShell

Si PowerShell affiche une erreur comme:

```text
npm.ps1 ... l’execution de scripts est desactivee
```

Utiliser simplement:

```powershell
node server.js
```

ou:

```powershell
npm.cmd start
```

## 10. Probleme courant: le site ne s'ouvre pas

Verifier:

1. Que `node -v` fonctionne
2. Que vous etes bien dans le dossier du projet
3. Que `node server.js` est lance sans erreur
4. Que vous ouvrez bien `http://127.0.0.1:3000`

## 11. Probleme courant: le port 3000 est deja utilise

Vous pouvez lancer le projet sur un autre port.

### PowerShell

```powershell
$env:PORT='3001'
node server.js
```

Puis ouvrir:

```text
http://127.0.0.1:3001
```

### CMD

```cmd
set PORT=3001
node server.js
```

## 12. Fichiers importants

- `server.js` : demarre le serveur
- `package.json` : script de lancement
- `admin-rendezvous.html` : espace d'administration
- `BACKEND_SETUP.md` : documentation technique

## 13. Resume rapide

Sur n'importe quel PC Windows:

1. Installer Node.js 22+
2. Copier le dossier du projet
3. Ouvrir PowerShell ou CMD dans ce dossier
4. Lancer:

```powershell
node server.js
```

5. Ouvrir:

```text
http://127.0.0.1:3000
```

## 14. Commande minimale a retenir

```powershell
node server.js
```

Puis:

```text
http://127.0.0.1:3000
```
