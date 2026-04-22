#!/usr/bin/env node
// Rotation manuelle des fichiers journaux.
// Usage: node maintenance/log-rotate.js [taille_max_en_Mo]
// Exemple: node maintenance/log-rotate.js 5   (rotations si > 5 Mo, défaut: 2 Mo)
'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const MAX_SIZE_MB = Number(process.argv[2]) || 2;

const LOG_FILES = [
  { file: path.join(DATA_DIR, 'notifications.log'), label: 'Notifications' },
  { file: path.join(DATA_DIR, 'form-submissions.log'), label: 'Formulaires' }
];

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' o';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' Ko';
  return (bytes / (1024 * 1024)).toFixed(2) + ' Mo';
}

let rotated = 0;

for (const { file, label } of LOG_FILES) {
  if (!fs.existsSync(file)) {
    console.log('[ABSENT]  ' + label + ': fichier inexistant (' + path.basename(file) + ')');
    continue;
  }

  const stats = fs.statSync(file);
  const sizeMB = stats.size / (1024 * 1024);

  if (sizeMB >= MAX_SIZE_MB) {
    const date = new Date().toISOString().slice(0, 10);
    const rotatedPath = file.replace(/\.log$/, '.' + date + '.log');
    fs.renameSync(file, rotatedPath);
    fs.writeFileSync(file, '', 'utf8');
    console.log('[ROTATION] ' + label + ': ' + path.basename(file) + ' → ' + path.basename(rotatedPath) + ' (' + formatBytes(stats.size) + ')');
    rotated++;
  } else {
    console.log('[OK]       ' + label + ': ' + formatBytes(stats.size) + ' (seuil: ' + MAX_SIZE_MB + ' Mo)');
  }
}

if (rotated === 0) {
  console.log('[INFO] Aucune rotation nécessaire.');
} else {
  console.log('[INFO] ' + rotated + ' fichier(s) rotaté(s).');
}
