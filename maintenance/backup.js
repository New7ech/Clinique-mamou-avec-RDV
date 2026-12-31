#!/usr/bin/env node
// Sauvegarde manuelle de la base SQLite dans data/backups/
// Usage: node maintenance/backup.js
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_FILE = process.env.APPOINTMENTS_DB_PATH || path.join(DATA_DIR, 'appointments.db');
const BACKUPS_DIR = path.join(path.dirname(path.resolve(DB_FILE)), 'backups');

if (!fs.existsSync(DB_FILE)) {
  console.error('[ERREUR] Base de données introuvable:', DB_FILE);
  process.exit(1);
}

if (!fs.existsSync(BACKUPS_DIR)) {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backupPath = path.join(BACKUPS_DIR, 'appointments-' + timestamp + '.db');

fs.copyFileSync(DB_FILE, backupPath);

const stats = fs.statSync(backupPath);
const sizeKo = (stats.size / 1024).toFixed(1);
console.log('[OK] Sauvegarde créée: ' + path.basename(backupPath) + ' (' + sizeKo + ' Ko)');

// Lister les sauvegardes existantes
const backups = fs.readdirSync(BACKUPS_DIR)
  .filter(f => f.endsWith('.db'))
  .sort();

console.log('[INFO] Total sauvegardes: ' + backups.length);

// Nettoyer les sauvegardes de plus de 30 jours si plus de 10 fichiers
if (backups.length > 10) {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  let deleted = 0;
  for (const f of backups.slice(0, backups.length - 10)) {
    const fPath = path.join(BACKUPS_DIR, f);
    const fStat = fs.statSync(fPath);
    if (fStat.mtimeMs < cutoff) {
      fs.unlinkSync(fPath);
      deleted++;
    }
  }
  if (deleted > 0) {
    console.log('[INFO] ' + deleted + ' ancienne(s) sauvegarde(s) supprimée(s) (> 30 jours).');
  }
}
