// Demonstration: npm run demo
// Base a part (data/demo), recreee a chaque lancement, avec des patients fictifs.
// Aucun email ni webhook n'est envoye, et les vraies donnees ne sont jamais touchees.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEMO_DIR = path.join(__dirname, 'data', 'demo');
fs.rmSync(DEMO_DIR, { recursive: true, force: true });

const password = process.env.DEMO_PASSWORD || crypto.randomBytes(4).toString('hex');
process.env.DEMO_MODE = '1';
process.env.APPOINTMENTS_DB_PATH = path.join(DEMO_DIR, 'appointments.db');
process.env.NOTIFICATIONS_LOG_PATH = path.join(DEMO_DIR, 'notifications.log');
process.env.FORM_SUBMISSIONS_LOG_PATH = path.join(DEMO_DIR, 'form-submissions.log');
process.env.SUPER_ADMIN_PASSWORD = password;
process.env.ADMIN_PASSWORD = crypto.randomBytes(12).toString('hex');

const server = require('./server');
const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'clinic-config.json'), 'utf8'));
const [doctorA, doctorB = doctorA] = config.doctors;
const unassigned = config.doctors.find((doctor) => /^autre/i.test(doctor)) || doctorA;

// [jours par rapport a aujourd'hui, heure, patient, medecin, service, statut]
const samples = [
  [-6, '08:30', 'Awa Exemple', doctorA, 0, 'completed'],
  [-5, '09:00', 'Issa Exemple', doctorB, 5, 'completed'],
  [-4, '10:00', 'Moussa Exemple', doctorA, 0, 'no_show'],
  [-3, '09:30', 'Fatou Exemple', doctorB, 7, 'completed'],
  [-2, '11:00', 'Awa Exemple', doctorA, 0, 'completed'],
  [0, '08:00', 'Salif Exemple', doctorA, 0, 'confirmed'],
  [0, '09:00', 'Mariam Exemple', doctorB, 2, 'confirmed'],
  [0, '10:30', 'Paul Exemple', doctorA, 4, 'pending'],
  [1, '08:30', 'Aicha Exemple', doctorA, 0, 'confirmed'],
  [1, '09:00', 'Moussa Exemple', doctorB, 7, 'confirmed'],
  [1, '09:30', 'Jean Exemple', unassigned, 0, 'pending'],
  [1, '11:00', 'Rasmata Exemple', doctorA, 2, 'confirmed'],
  [2, '10:00', 'Karim Exemple', doctorB, 5, 'pending'],
  [3, '08:00', 'Fatou Exemple', doctorA, 7, 'confirmed']
];
const names = Array.from(new Set(samples.map((sample) => sample[2])));

server.ensureDataStore();
samples.forEach(([offset, time, patientName, doctor, service, status], index) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  const id = `RDV-DEMO-${String(index + 1).padStart(2, '0')}`;
  server.saveAppointment({
    id, status, time, doctor, patientName,
    date: date.toISOString().slice(0, 10),
    service: config.services[service] || config.services[0],
    // Numeros volontairement inexistants.
    patientPhone: `10 00 00 ${String(names.indexOf(patientName) + 1).padStart(2, '0')}`,
    source: index % 3 === 0 ? 'accueil' : 'web',
    accessToken: crypto.randomBytes(18).toString('base64url')
  });
  server.recordEvent(id, 'Démonstration', 'Rendez-vous fictif');
});

console.log('DEMONSTRATION: patients fictifs, base a part, aucun envoi automatique.');
console.log(`Mot de passe Super Admin (laisser l identifiant vide): ${password}`);
server.startServer();
