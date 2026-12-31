#!/usr/bin/env node
// Rapport de santé du système - Clinique Médicale Mamou SARL
// Usage: node maintenance/health-check.js
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT_DIR = path.join(__dirname, '..');
const DATA_DIR = process.env.APPOINTMENTS_DB_PATH
  ? path.dirname(path.resolve(process.env.APPOINTMENTS_DB_PATH))
  : path.join(ROOT_DIR, 'data');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' o';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' Ko';
  return (bytes / (1024 * 1024)).toFixed(2) + ' Mo';
}

function checkFile(label, filePath, warn) {
  if (!fs.existsSync(filePath)) {
    const prefix = warn ? '[ATTENTION]' : '[ABSENT]  ';
    console.log('  ' + prefix + ' ' + label + ': absent (' + path.relative(ROOT_DIR, filePath) + ')');
    return false;
  }
  const stat = fs.statSync(filePath);
  const modified = stat.mtime.toLocaleString('fr-FR');
  console.log('  [OK]        ' + label + ': ' + formatBytes(stat.size) + ' - modifié ' + modified);
  return true;
}

function checkServer() {
  return new Promise((resolve) => {
    const req = http.request(
      { hostname: HOST, port: PORT, path: '/api/health', method: 'GET', timeout: 4000 },
      (res) => {
        let data = '';
        res.on('data', (d) => { data += d; });
        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            console.log('  [OK]        Serveur HTTP: statut=' + json.status + ', port=' + PORT);
            if (json.lastAppointmentId) {
              console.log('  [INFO]      Dernier RDV: ' + json.lastAppointmentId);
            }
          } catch (e) {
            console.log('  [OK]        Serveur HTTP: port=' + PORT + ' (réponse reçue)');
          }
          resolve(true);
        });
      }
    );
    req.on('error', () => {
      console.log('  [HORS LIGNE] Serveur HTTP: port=' + PORT + ' inaccessible');
      console.log('               → Démarrez le serveur avec: npm start');
      resolve(false);
    });
    req.on('timeout', () => {
      req.destroy();
      console.log('  [TIMEOUT]    Serveur HTTP: port=' + PORT + ' (délai dépassé)');
      resolve(false);
    });
    req.end();
  });
}

function countLogLines(filePath) {
  if (!fs.existsSync(filePath)) return 0;
  const content = fs.readFileSync(filePath, 'utf8');
  return content.split('\n').filter(Boolean).length;
}

(async () => {
  console.log('\n╔══════════════════════════════════════════════╗');
  console.log('║  Rapport de santé - Clinique Médicale Mamou  ║');
  console.log('╚══════════════════════════════════════════════╝');
  console.log('  Date: ' + new Date().toLocaleString('fr-FR') + '\n');

  console.log('── Fichiers de données ──────────────────────────');
  checkFile('Base SQLite (rendez-vous)', path.join(DATA_DIR, 'appointments.db'), true);
  checkFile('Journal notifications   ', path.join(DATA_DIR, 'notifications.log'), false);
  checkFile('Journal formulaires     ', path.join(DATA_DIR, 'form-submissions.log'), false);
  checkFile('Config clinique         ', path.join(ROOT_DIR, 'clinic-config.json'), true);

  const notifCount = countLogLines(path.join(DATA_DIR, 'notifications.log'));
  const formCount = countLogLines(path.join(DATA_DIR, 'form-submissions.log'));
  if (notifCount > 0) console.log('  [INFO]      Entrées notifications: ' + notifCount);
  if (formCount > 0) console.log('  [INFO]      Entrées formulaires: ' + formCount);

  const backupsDir = path.join(DATA_DIR, 'backups');
  console.log('\n── Sauvegardes ──────────────────────────────────');
  if (fs.existsSync(backupsDir)) {
    const backups = fs.readdirSync(backupsDir).filter(f => f.endsWith('.db')).sort();
    if (backups.length === 0) {
      console.log('  [ATTENTION]  Aucune sauvegarde trouvée - lancez: npm run backup');
    } else {
      console.log('  [OK]        ' + backups.length + ' sauvegarde(s) disponible(s)');
      const recent = backups.slice(-3).reverse();
      for (const f of recent) {
        const stat = fs.statSync(path.join(backupsDir, f));
        console.log('              ' + f + ' (' + formatBytes(stat.size) + ')');
      }
    }
  } else {
    console.log('  [ABSENT]    Dossier backups inexistant - lancez: npm run backup');
  }

  console.log('\n── Serveur ──────────────────────────────────────');
  await checkServer();

  const savedConfig = path.join(DATA_DIR, 'clinic-config.json');
  const configFile = fs.existsSync(savedConfig) ? savedConfig : path.join(ROOT_DIR, 'clinic-config.json');
  if (fs.existsSync(configFile)) {
    try {
      const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      console.log('\n── Configuration clinique ───────────────────────');
      console.log('  Nom      : ' + (config.clinic && config.clinic.name || 'non défini'));
      console.log('  Téléphone: ' + (config.clinic && config.clinic.phone || 'non défini'));
      console.log('  Email    : ' + (config.clinic && config.clinic.email || 'non défini'));
      console.log('  Médecins : ' + (config.doctors ? config.doctors.length : 0));
      console.log('  Services : ' + (config.services ? config.services.length : 0));
    } catch (e) {
      console.log('\n  [ERREUR] clinic-config.json invalide: ' + e.message);
    }
  }

  console.log('\n── Commandes utiles ─────────────────────────────');
  console.log('  Démarrer le serveur : npm start');
  console.log('  Sauvegarder la DB   : npm run backup');
  console.log('  Rotation des logs   : npm run log-rotate');
  console.log('  Ce rapport          : npm run health\n');
})();
