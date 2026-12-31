// Backend principal du site:
// - sert les fichiers statiques
// - expose l'API de rendez-vous
// - stocke les donnees dans SQLite
// - envoie les notifications (email / WhatsApp / webhooks)
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { AccountError, createAccountStore } = require('./lib/accounts');

// Sur Windows, certaines variables utilisateur ne sont pas rechargees
// automatiquement dans les terminaux deja ouverts. On lit donc aussi HKCU\Environment.
function readWindowsUserEnvironmentVariable(name) {
  if (process.platform !== 'win32') {
    return '';
  }

  try {
    const output = execFileSync(
      'reg.exe',
      ['query', 'HKCU\\Environment', '/v', name],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }
    );

    const lines = String(output || '').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.indexOf(name) !== 0) {
        continue;
      }

      const parts = trimmed.split(/\s{2,}/).filter(Boolean);
      if (parts.length >= 3) {
        return sanitize(parts.slice(2).join(' '));
      }
    }
  } catch (error) {
    return '';
  }

  return '';
}

function getConfigValue(name, fallback = '') {
  const processValue = sanitize(process.env[name]);
  if (processValue) {
    return processValue;
  }

  const userValue = readWindowsUserEnvironmentVariable(name);
  if (userValue) {
    return userValue;
  }

  return sanitize(fallback);
}

// Configuration centrale du serveur et des integrations externes.
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const LEGACY_APPOINTMENTS_FILE = path.join(DATA_DIR, 'appointments.json');
const APPOINTMENTS_DB_FILE = getConfigValue('APPOINTMENTS_DB_PATH', path.join(DATA_DIR, 'appointments.db'));
// Journaux, reglages et sauvegardes suivent la base: une base a part (demo, test)
// ne se melange donc jamais aux donnees reelles.
const STORE_DIR = path.dirname(path.resolve(APPOINTMENTS_DB_FILE));
const NOTIFICATIONS_LOG = getConfigValue('NOTIFICATIONS_LOG_PATH', path.join(STORE_DIR, 'notifications.log'));
const FORM_SUBMISSIONS_LOG = getConfigValue('FORM_SUBMISSIONS_LOG_PATH', path.join(STORE_DIR, 'form-submissions.log'));
// Mode demonstration (npm run demo): aucun envoi externe, meme si des cles sont configurees.
const DEMO_MODE = process.env.DEMO_MODE === '1';
// Mots de passe d'exemple: connus de tous, donc jamais acceptes.
const PLACEHOLDER_PASSWORDS = ['change-me', 'changez-moi-imperativement', 'super-mot-de-passe-different'];
const isPlaceholderPassword = (value) => PLACEHOLDER_PASSWORDS.includes(value.toLowerCase());
const CONFIGURED_ADMIN_PASSWORD = getConfigValue('ADMIN_PASSWORD');
const CONFIGURED_SUPER_ADMIN_PASSWORD = getConfigValue('SUPER_ADMIN_PASSWORD');
// Sans vrai mot de passe configure, on en genere un pour cette session du serveur.
const USES_TEMPORARY_ADMIN_PASSWORD = !CONFIGURED_ADMIN_PASSWORD || isPlaceholderPassword(CONFIGURED_ADMIN_PASSWORD);
const ADMIN_PASSWORD = USES_TEMPORARY_ADMIN_PASSWORD ? crypto.randomBytes(6).toString('hex') : CONFIGURED_ADMIN_PASSWORD;
const SUPER_ADMIN_PASSWORD = isPlaceholderPassword(CONFIGURED_SUPER_ADMIN_PASSWORD) ? '' : CONFIGURED_SUPER_ADMIN_PASSWORD;
const ADMIN_SESSION_COOKIE = 'clinique_mamou_admin_session';
const ADMIN_SESSION_TTL_MS = 1000 * 60 * 60 * 8;
const ADMIN_SESSIONS = new Map();
const CLINIC_NAME = getConfigValue('CLINIC_NAME', 'Clinique Medicale Mamou SARL');
const CLINIC_PHONE = getConfigValue('CLINIC_PHONE', '+226 65 40 46 28');
const CLINIC_NOTIFICATION_EMAIL = getConfigValue('CLINIC_NOTIFICATION_EMAIL', 'contact@cliniquemamou.bf');
const CLINIC_REPLY_EMAIL = getConfigValue('CLINIC_REPLY_EMAIL', CLINIC_NOTIFICATION_EMAIL);
const CLINIC_WHATSAPP_NUMBER = getConfigValue('CLINIC_WHATSAPP_NUMBER', CLINIC_PHONE);
const PUBLIC_BASE_URL = getConfigValue('PUBLIC_BASE_URL');
// clinic-config.json (suivi par git) donne les valeurs de depart; les reglages modifies depuis
// l'administration sont enregistres a cote de la base, pour ne pas gener les mises a jour du code.
const CLINIC_CONFIG_TEMPLATE = path.join(ROOT_DIR, 'clinic-config.json');
const CLINIC_CONFIG_FILE = path.join(STORE_DIR, 'clinic-config.json');
const BACKUPS_DIR = path.join(STORE_DIR, 'backups');
const AUTO_BACKUPS_KEPT = 30;
const OUTGOING_TIMEOUT_MS = 10 * 1000;
const APPOINTMENT_STATUSES = ['pending', 'confirmed', 'completed', 'no_show', 'cancelled'];
const ACTIVE_STATUSES = ['pending', 'confirmed'];
const BREVO_API_URL = getConfigValue('BREVO_API_URL', 'https://api.brevo.com/v3/smtp/email');
const BREVO_API_KEY = DEMO_MODE ? '' : getConfigValue('BREVO_API_KEY');
const BREVO_SENDER_EMAIL = getConfigValue('BREVO_SENDER_EMAIL', CLINIC_NOTIFICATION_EMAIL);
const BREVO_SENDER_NAME = getConfigValue('BREVO_SENDER_NAME', CLINIC_NAME);
const BREVO_SANDBOX = ['1', 'true', 'yes', 'on'].includes(getConfigValue('BREVO_SANDBOX').toLowerCase());
let APPOINTMENTS_DB = null;
let APPOINTMENTS_DB_STATEMENTS = null;
let ACCOUNTS = null;

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 60;
const RATE_LIMIT_LOGIN_MAX = 5;
// L'accueil navigue dans l'agenda et enregistre beaucoup: limite plus large une fois connecte.
const RATE_LIMIT_ADMIN_MAX = 300;
const _rateLimits = new Map();
// Ne faire confiance a X-Forwarded-For que derriere un proxy connu (nginx, etc.).
const TRUST_PROXY = ['1', 'true', 'yes', 'on'].includes(getConfigValue('TRUST_PROXY').toLowerCase());
// Nombre de jours a l'avance pendant lesquels un patient peut reserver.
const DEFAULT_BOOKING_WINDOW_DAYS = 90;
// Duree d'un creneau en minutes (sert a verifier les horaires d'ouverture).
const SLOT_DURATION_MINUTES = 30;
// Dossiers et fichiers publics: tout le reste (data/, .git, server.js, .md...) n'est jamais servi.
const PUBLIC_DIRECTORIES = ['css', 'js', 'images', 'mamouimage', 'plugins'];
const PUBLIC_ROOT_EXTENSIONS = ['.html', '.ico', '.png', '.jpg', '.jpeg', '.svg', '.webp'];

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.eot': 'application/vnd.ms-fontobject',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.ttf': 'font/ttf',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

// Initialise les dossiers, la base SQLite et les requetes preparees.
function ensureDataStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const appointmentsDbDir = path.dirname(APPOINTMENTS_DB_FILE);
  if (!fs.existsSync(appointmentsDbDir)) {
    fs.mkdirSync(appointmentsDbDir, { recursive: true });
  }

  const notificationsDir = path.dirname(NOTIFICATIONS_LOG);
  if (!fs.existsSync(notificationsDir)) {
    fs.mkdirSync(notificationsDir, { recursive: true });
  }

  if (!fs.existsSync(NOTIFICATIONS_LOG)) {
    fs.writeFileSync(NOTIFICATIONS_LOG, '', 'utf8');
  }

  const formSubmissionsDir = path.dirname(FORM_SUBMISSIONS_LOG);
  if (!fs.existsSync(formSubmissionsDir)) {
    fs.mkdirSync(formSubmissionsDir, { recursive: true });
  }

  if (!fs.existsSync(FORM_SUBMISSIONS_LOG)) {
    fs.writeFileSync(FORM_SUBMISSIONS_LOG, '', 'utf8');
  }

  if (!APPOINTMENTS_DB) {
    APPOINTMENTS_DB = new DatabaseSync(APPOINTMENTS_DB_FILE);
    APPOINTMENTS_DB.exec(
      [
        'CREATE TABLE IF NOT EXISTS appointments (',
        '  id TEXT PRIMARY KEY,',
        '  status TEXT NOT NULL,',
        '  createdAt TEXT NOT NULL,',
        '  updatedAt TEXT NOT NULL,',
        '  adminNote TEXT NOT NULL DEFAULT \'\',',
        '  service TEXT NOT NULL,',
        '  doctor TEXT NOT NULL,',
        '  date TEXT NOT NULL,',
        '  time TEXT NOT NULL,',
        '  patientName TEXT NOT NULL,',
        '  patientPhone TEXT NOT NULL,',
        '  patientEmail TEXT NOT NULL DEFAULT \'\',',
        '  notes TEXT NOT NULL DEFAULT \'\',',
        '  source TEXT NOT NULL DEFAULT \'web\',',
        '  accessToken TEXT NOT NULL DEFAULT \'\',',
        '  reminderAt TEXT NOT NULL DEFAULT \'\'',
        ');',
        // Historique: qui a fait quoi. Aucune donnee patient n'y est copiee.
        'CREATE TABLE IF NOT EXISTS appointment_events (',
        '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
        '  appointmentId TEXT NOT NULL,',
        '  at TEXT NOT NULL,',
        '  actor TEXT NOT NULL,',
        '  action TEXT NOT NULL,',
        '  detail TEXT NOT NULL DEFAULT \'\'',
        ');',
        'CREATE INDEX IF NOT EXISTS idx_events_appointment ON appointment_events(appointmentId);',
        'CREATE INDEX IF NOT EXISTS idx_appointments_schedule ON appointments(doctor, date, time);',
        'CREATE INDEX IF NOT EXISTS idx_appointments_status ON appointments(status);'
      ].join('\n')
    );

    ensureAppointmentSchema();
    ACCOUNTS = createAccountStore(APPOINTMENTS_DB);

    APPOINTMENTS_DB_STATEMENTS = {
      countAll: APPOINTMENTS_DB.prepare('SELECT COUNT(*) AS total FROM appointments'),
      deleteAll: APPOINTMENTS_DB.prepare('DELETE FROM appointments'),
      insert: APPOINTMENTS_DB.prepare(
        [
          'INSERT OR REPLACE INTO appointments (',
          '  id, status, createdAt, updatedAt, adminNote, service, doctor, date, time, patientName, patientPhone, patientEmail, notes, source, accessToken, reminderAt',
          ') VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ].join('\n')
      ),
      deleteOne: APPOINTMENTS_DB.prepare('DELETE FROM appointments WHERE id = ?'),
      insertEvent: APPOINTMENTS_DB.prepare(
        'INSERT INTO appointment_events (appointmentId, at, actor, action, detail) VALUES (?, ?, ?, ?, ?)'
      ),
      selectEvents: APPOINTMENTS_DB.prepare(
        'SELECT at, actor, action, detail FROM appointment_events WHERE appointmentId = ? ORDER BY id DESC'
      ),
      selectAll: APPOINTMENTS_DB.prepare(
        [
          'SELECT id, status, createdAt, updatedAt, adminNote, service, doctor, date, time, patientName, patientPhone, patientEmail, notes, source, accessToken, reminderAt',
          'FROM appointments',
          'ORDER BY date ASC, time ASC, createdAt DESC'
        ].join('\n')
      )
    };

    migrateLegacyAppointments();
  }
}

function closeDataStore() {
  if (APPOINTMENTS_DB) {
    APPOINTMENTS_DB.close();
    APPOINTMENTS_DB = null;
    APPOINTMENTS_DB_STATEMENTS = null;
    ACCOUNTS = null;
  }
}

// Migration defensive: ajoute les nouvelles colonnes sans casser les bases existantes.
function ensureAppointmentSchema() {
  if (!APPOINTMENTS_DB) {
    return;
  }

  const columns = APPOINTMENTS_DB.prepare('PRAGMA table_info(appointments)').all();
  const names = new Set(columns.map((column) => sanitize(column.name)));

  if (!names.has('patientEmail')) {
    APPOINTMENTS_DB.exec("ALTER TABLE appointments ADD COLUMN patientEmail TEXT NOT NULL DEFAULT ''");
  }

  if (!names.has('accessToken')) {
    APPOINTMENTS_DB.exec("ALTER TABLE appointments ADD COLUMN accessToken TEXT NOT NULL DEFAULT ''");
  }

  if (!names.has('reminderAt')) {
    APPOINTMENTS_DB.exec("ALTER TABLE appointments ADD COLUMN reminderAt TEXT NOT NULL DEFAULT ''");
  }
}

// Normalise chaque enregistrement lu depuis le stockage pour garder
// un format unique dans toute l'application.
function normalizeStoredAppointment(appointment) {
  return {
    id: sanitize(appointment.id),
    status: sanitize(appointment.status) || 'pending',
    createdAt: sanitize(appointment.createdAt) || new Date().toISOString(),
    updatedAt: sanitize(appointment.updatedAt) || sanitize(appointment.createdAt) || new Date().toISOString(),
    adminNote: sanitize(appointment.adminNote),
    service: sanitize(appointment.service),
    doctor: sanitize(appointment.doctor),
    date: sanitize(appointment.date),
    time: sanitize(appointment.time),
    patientName: sanitize(appointment.patientName),
    patientPhone: sanitize(appointment.patientPhone),
    patientEmail: sanitize(appointment.patientEmail),
    notes: sanitize(appointment.notes),
    source: sanitize(appointment.source) || 'web',
    accessToken: sanitize(appointment.accessToken),
    reminderAt: sanitize(appointment.reminderAt)
  };
}

function getAppointmentStatementValues(appointment) {
  const normalized = normalizeStoredAppointment(appointment);

  return [
    normalized.id,
    normalized.status,
    normalized.createdAt,
    normalized.updatedAt,
    normalized.adminNote,
    normalized.service,
    normalized.doctor,
    normalized.date,
    normalized.time,
    normalized.patientName,
    normalized.patientPhone,
    normalized.patientEmail,
    normalized.notes,
    normalized.source,
    normalized.accessToken,
    normalized.reminderAt
  ];
}

function replaceAppointmentsInDatabase(appointments) {
  const items = Array.isArray(appointments) ? appointments : [];

  APPOINTMENTS_DB.exec('BEGIN');

  try {
    APPOINTMENTS_DB_STATEMENTS.deleteAll.run();

    for (const appointment of items) {
      APPOINTMENTS_DB_STATEMENTS.insert.run(...getAppointmentStatementValues(appointment));
    }

    APPOINTMENTS_DB.exec('COMMIT');
  } catch (error) {
    APPOINTMENTS_DB.exec('ROLLBACK');
    throw error;
  }
}

function migrateLegacyAppointments() {
  if (!fs.existsSync(LEGACY_APPOINTMENTS_FILE)) {
    return;
  }

  const existingCountRow = APPOINTMENTS_DB_STATEMENTS.countAll.get();
  if (existingCountRow && Number(existingCountRow.total || 0) > 0) {
    return;
  }

  try {
    const raw = fs.readFileSync(LEGACY_APPOINTMENTS_FILE, 'utf8');
    const legacyAppointments = JSON.parse(raw);

    if (!Array.isArray(legacyAppointments) || !legacyAppointments.length) {
      return;
    }

    replaceAppointmentsInDatabase(legacyAppointments);
  } catch (error) {
    // Ignore legacy migration failures and start with an empty database.
  }
}

function mapAppointmentRow(row) {
  return normalizeStoredAppointment(row || {});
}

function readAppointments() {
  ensureDataStore();
  return APPOINTMENTS_DB_STATEMENTS.selectAll.all().map(mapAppointmentRow);
}

// N'ecrit que le rendez-vous concerne, jamais toute la base.
function saveAppointment(appointment) {
  ensureDataStore();
  APPOINTMENTS_DB_STATEMENTS.insert.run(...getAppointmentStatementValues(appointment));
}

function recordEvent(appointmentId, actor, action, detail = '') {
  ensureDataStore();
  APPOINTMENTS_DB_STATEMENTS.insertEvent.run(appointmentId, new Date().toISOString(), actor, action, detail);
}

function createDatabaseBackup(prefix) {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const backupPath = path.join(BACKUPS_DIR, `${prefix}-${timestamp}.db`);
  fs.copyFileSync(APPOINTMENTS_DB_FILE, backupPath);
  return backupPath;
}

// Une sauvegarde automatique par jour; les plus anciennes sont supprimees au-dela de 30.
function runDailyBackup() {
  try {
    ensureDataStore();
    const listAuto = () =>
      fs.existsSync(BACKUPS_DIR) ? fs.readdirSync(BACKUPS_DIR).filter((file) => /^auto-.*\.db$/.test(file)).sort() : [];
    if (listAuto().some((file) => file.startsWith(`auto-${getClinicToday()}`))) {
      return;
    }
    createDatabaseBackup('auto');
    listAuto().slice(0, -AUTO_BACKUPS_KEPT).forEach((file) => fs.unlinkSync(path.join(BACKUPS_DIR, file)));
  } catch (error) {
    console.error('Sauvegarde automatique impossible:', error.message);
  }
}

function sanitize(value) {
  return String(value || '').trim();
}

function getSecurityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-XSS-Protection': '1; mode=block'
  };
}

function getClientIp(request) {
  if (TRUST_PROXY) {
    const fwd = String(request.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) {
      return fwd;
    }
  }

  return String((request.socket && request.socket.remoteAddress) || 'unknown');
}

// Un compteur par adresse et par usage: les tentatives de connexion admin
// ont leur propre compteur et ne sont plus bloquees par la navigation normale.
function isRateLimited(request, max, bucket = 'api') {
  const key = bucket + '|' + getClientIp(request);
  const now = Date.now();
  if (_rateLimits.size > 5000) {
    for (const [storedKey, storedEntry] of _rateLimits) {
      if (storedEntry.resetAt <= now) {
        _rateLimits.delete(storedKey);
      }
    }
  }

  const entry = _rateLimits.get(key);
  if (!entry || entry.resetAt <= now) {
    _rateLimits.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > max;
}

function rotateLogIfNeeded(logPath) {
  try {
    const stats = fs.statSync(logPath);
    if (stats.size > 10 * 1024 * 1024) {
      const date = new Date().toISOString().slice(0, 10);
      const rotated = logPath.replace(/\.log$/, '.' + date + '.log');
      fs.renameSync(logPath, rotated);
      fs.writeFileSync(logPath, '', 'utf8');
    }
  } catch (error) {
    // ignore rotation failures
  }
}

function loadClinicConfig() {
  for (const file of [CLINIC_CONFIG_FILE, CLINIC_CONFIG_TEMPLATE]) {
    try {
      if (fs.existsSync(file)) {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      }
    } catch (error) {
      console.error(`Configuration illisible (${file}):`, error.message);
    }
  }
  return null;
}

function saveClinicConfig(config) {
  fs.mkdirSync(path.dirname(CLINIC_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CLINIC_CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
}

function getDefaultClinicConfig() {
  return {
    clinic: {
      name: CLINIC_NAME,
      tagline: 'Votre sante, notre priorite',
      phone: CLINIC_PHONE,
      phoneAlt: '',
      email: CLINIC_NOTIFICATION_EMAIL,
      whatsapp: CLINIC_WHATSAPP_NUMBER,
      address: 'Koudougou, Parcelle 20, Lot 35, Section BX secteur 10',
      city: 'Koudougou',
      country: 'Burkina Faso'
    },
    hours: {
      Lundi: '07:00 - 20:00',
      Mardi: '07:00 - 20:00',
      Mercredi: '07:00 - 20:00',
      Jeudi: '07:00 - 20:00',
      Vendredi: '07:00 - 18:00',
      Samedi: '07:00 - 18:00',
      Dimanche: '08:00 - 14:00'
    },
    services: [
      'Consultations médicales générales et spécialisées',
      'Soins infirmiers',
      'Maternité',
      'Hospitalisation',
      'Imagerie médicale',
      "Laboratoire d'analyses biomédicales",
      'Urgences médicales',
      'Vaccination'
    ],
    doctors: [
      'Dr KOALA Pegdewendé Arsène (Gérant)',
      'Dr TRAORE Karim (Gérant adjoint)',
      'Autre / Non spécifié'
    ],
    timeSlots: [
      '07:00', '07:30', '08:00', '08:30', '09:00', '09:30',
      '10:00', '10:30', '11:00', '11:30', '12:00', '12:30',
      '13:00', '13:30', '14:00', '14:30', '15:00', '15:30',
      '16:00', '16:30', '17:00', '17:30', '18:00', '18:30',
      '19:00', '19:30'
    ]
  };
}

function getClinicConfig() {
  return loadClinicConfig() || getDefaultClinicConfig();
}

function buildTemplateVars() {
  const config = getClinicConfig();
  const c = config.clinic || {};
  const phone = sanitize(c.phone || '');
  const phoneDigits = phone.replace(/[^\d]/g, '');
  const phoneLocal = phoneDigits.length >= 8 ? phoneDigits.slice(-8) : phoneDigits;
  const whatsappDigits = sanitize(c.whatsapp || phone).replace(/[^\d]/g, '');
  const email = sanitize(c.email || '');
  const phoneAlt = sanitize(c.phoneAlt || '');
  const phoneAltLocal = phoneAlt.replace(/[^\d]/g, '').slice(-8);

  const vars = {
    '{{CLINIC_NAME}}': escapeHtml(c.name || ''),
    '{{CLINIC_TAGLINE}}': escapeHtml(c.tagline || ''),
    '{{CLINIC_PHONE}}': escapeHtml(phone),
    '{{CLINIC_PHONE_ALT}}': escapeHtml(phoneAlt),
    '{{CLINIC_PHONE_ALT_LOCAL}}': phoneAltLocal,
    '{{CLINIC_PHONE_DIGITS}}': phoneDigits,
    '{{CLINIC_PHONE_LOCAL}}': phoneLocal,
    '{{CLINIC_PHONE_TEL}}': 'tel:+' + phoneDigits,
    '{{CLINIC_EMAIL}}': escapeHtml(email),
    '{{CLINIC_EMAIL_MAILTO}}': 'mailto:' + email,
    '{{CLINIC_WHATSAPP_DIGITS}}': whatsappDigits,
    '{{CLINIC_ADDRESS}}': escapeHtml(sanitize(c.address || '')),
    '{{CLINIC_CITY}}': escapeHtml(sanitize(c.city || '')),
    '{{CLINIC_COUNTRY}}': escapeHtml(sanitize(c.country || '')),
    '{{CLINIC_CAPITAL_SOCIAL}}': escapeHtml(sanitize(c.capitalSocial || '')),
    '{{CLINIC_SOCIAL_FACEBOOK}}': sanitize(c.socialFacebook || '#'),
    '{{CLINIC_SOCIAL_TWITTER}}': sanitize(c.socialTwitter || '#'),
    '{{CLINIC_SOCIAL_LINKEDIN}}': sanitize(c.socialLinkedin || '#')
  };

  const hours = config.hours || {};
  for (const [day, value] of Object.entries(hours)) {
    vars['{{CLINIC_HOURS_' + day.toUpperCase() + '}}'] = escapeHtml(sanitize(value));
  }

  return vars;
}

function injectTemplateVars(html) {
  const vars = buildTemplateVars();
  let result = html;
  for (const [key, value] of Object.entries(vars)) {
    result = result.split(key).join(value);
  }
  return result;
}

function appointmentsToCsv(appointments) {
  const headers = ['ID', 'Statut', 'Date', 'Heure', 'Service', 'Medecin', 'Nom', 'Telephone', 'Email', 'Notes', 'Note Admin', 'Cree le', 'Mis a jour le', 'Source'];
  // Un texte saisi par un patient ne doit pas devenir une formule dans Excel.
  const csvVal = (v) => {
    const text = String(v || '');
    const safe = /^[=+\-@\t\r]/.test(text) && !/^\+?[\d\s().-]+$/.test(text) ? `'${text}` : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const rows = appointments.map((a) =>
    [a.id, getStatusLabel(a.status), a.date, a.time, a.service, a.doctor,
     a.patientName, a.patientPhone, a.patientEmail, a.notes,
     a.adminNote, a.createdAt, a.updatedAt, a.source].map(csvVal).join(';')
  );
  // Point-virgule: separateur attendu par Excel en francais.
  return '\ufeff' + [headers.map(csvVal).join(';'), ...rows].join('\r\n');
}

// Le Burkina Faso vit en UTC+0 toute l'annee (Africa/Ouagadougou): les dates et heures
// des rendez-vous sont donc interpretees en UTC, quel que soit le fuseau du serveur.
function isValidDateString(dateValue) {
  const value = sanitize(dateValue);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function toDate(dateValue, timeValue = '00:00') {
  if (!isValidDateString(dateValue)) {
    return null;
  }

  const time = isValidTime(timeValue) ? sanitize(timeValue) : '00:00';
  const date = new Date(`${sanitize(dateValue)}T${time}:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getClinicToday() {
  return new Date().toISOString().slice(0, 10);
}

function addDaysToDateString(dateValue, days) {
  const date = new Date(`${dateValue}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function timeToMinutes(value) {
  const match = /^(\d{1,2})[:hH](\d{2})?$/.exec(sanitize(value));
  if (!match) {
    return null;
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2] || 0);
  if (hours > 24 || minutes > 59) {
    return null;
  }

  return hours * 60 + minutes;
}

function stripAccents(value) {
  return sanitize(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

// Lit une plage horaire du type "07:00 - 20:00" (ou "7h - 20h").
// Renvoie null si le jour est ferme ou si la plage est illisible.
function parseHoursRange(value) {
  const text = sanitize(value);
  if (!text || /ferm/i.test(stripAccents(text))) {
    return null;
  }

  const times = text.match(/\d{1,2}\s*[:hH]\s*(?:\d{2})?/g) || [];
  if (times.length < 2) {
    return null;
  }

  const open = timeToMinutes(times[0].replace(/\s+/g, ''));
  const close = timeToMinutes(times[1].replace(/\s+/g, ''));
  if (open === null || close === null || close <= open) {
    return null;
  }

  return { open, close };
}

const WEEKDAY_NAMES = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

function getDayHours(config, dateValue) {
  const date = toDate(dateValue);
  if (!date) {
    return { dayName: '', label: '', range: null };
  }

  const dayName = WEEKDAY_NAMES[date.getUTCDay()];
  const hours = (config && config.hours) || {};
  const key = Object.keys(hours).find((name) => stripAccents(name) === dayName);
  const label = key ? sanitize(hours[key]) : '';

  return { dayName, label, range: parseHoursRange(label) };
}

// Plusieurs plages possibles: "08:00 - 12:00, 15:00 - 18:00".
function parseHoursRanges(value) {
  return sanitize(value).split(/[,;]|\bet\b/).map(parseHoursRange).filter(Boolean);
}

function isReadableHours(value) {
  const parts = sanitize(value).split(/[,;]|\bet\b/);
  return !sanitize(value) || /ferm|absent|repos/i.test(stripAccents(value)) || parts.every((part) => parseHoursRange(part));
}

// Vrai si le medecin ne consulte pas a cette date (et a cette heure). Sans planning
// particulier, il suit les horaires de la clinique.
function isDoctorUnavailable(config, doctor, dateValue, timeValue) {
  const schedule = config && config.doctorSchedules && config.doctorSchedules[doctor];
  if (!schedule || isUnassignedDoctor(doctor)) {
    return false;
  }

  if ((schedule.absences || []).some((absence) => absence.from <= dateValue && dateValue <= absence.to)) {
    return true;
  }

  const date = toDate(dateValue);
  const days = schedule.days || {};
  const key = Object.keys(days).find((name) => date && stripAccents(name) === WEEKDAY_NAMES[date.getUTCDay()]);
  if (!key || !sanitize(days[key])) {
    return false;
  }

  const start = timeToMinutes(timeValue);
  return !parseHoursRanges(days[key]).some(
    (range) => start >= range.open && start + SLOT_DURATION_MINUTES <= range.close
  );
}

function normalizeDoctorSchedules(value, doctors) {
  const errors = [];
  const schedules = {};

  for (const doctor of doctors) {
    const source = value && typeof value === 'object' ? value[doctor] : null;
    if (!source || isUnassignedDoctor(doctor)) {
      continue;
    }

    const days = {};
    for (const [day, hours] of Object.entries(source.days || {})) {
      if (!WEEKDAY_NAMES.includes(stripAccents(day)) || !sanitize(hours)) continue;
      if (!isReadableHours(hours)) {
        errors.push(`Horaires illisibles pour ${doctor}, ${day}. Exemple: 08:00 - 12:00, 15:00 - 18:00`);
      }
      days[day] = sanitize(hours);
    }

    const absences = [];
    for (const absence of Array.isArray(source.absences) ? source.absences : []) {
      const from = sanitize(absence && absence.from);
      const to = sanitize(absence && absence.to) || from;
      if (!isValidDateString(from) || !isValidDateString(to) || to < from) {
        errors.push(`Dates d absence invalides pour ${doctor}.`);
        continue;
      }
      absences.push({ from, to, reason: sanitize(absence.reason).slice(0, 100) });
    }

    if (Object.keys(days).length || absences.length) {
      schedules[doctor] = { days, absences: absences.sort((a, b) => a.from.localeCompare(b.from)) };
    }
  }

  return { errors, schedules };
}

function getBookingWindowDays(config) {
  const value = Number(config && config.bookingWindowDays);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : DEFAULT_BOOKING_WINDOW_DAYS;
}

function getConfiguredTimeSlots(config) {
  const slots = Array.isArray(config && config.timeSlots) ? config.timeSlots : [];
  return Array.from(new Set(slots.map(sanitize).filter(isValidTime))).sort();
}

// "Autre / Non spécifié": la demande n'est pas encore attribuee a un medecin,
// elle ne doit donc pas bloquer le creneau des autres patients.
function isUnassignedDoctor(doctor) {
  const value = stripAccents(doctor);
  return !value || value.startsWith('autre') || value.includes('non specifie');
}

function isSlotWithinOpeningHours(config, dateValue, timeValue) {
  const { range } = getDayHours(config, dateValue);
  const start = timeToMinutes(timeValue);
  if (!range || start === null) {
    return false;
  }

  return start >= range.open && start + SLOT_DURATION_MINUTES <= range.close;
}

// Numero au format international sans "+". Un numero local a 8 chiffres recoit
// l'indicatif du Burkina Faso (226).
function toInternationalPhoneDigits(value) {
  const digits = sanitize(value).replace(/[^\d]/g, '').replace(/^00/, '');
  return digits.length === 8 ? `226${digits}` : digits;
}

function countPhoneDigits(value) {
  return sanitize(value).replace(/[^\d]/g, '').length;
}

function isPastSlot(dateValue, timeValue) {
  const selected = toDate(dateValue, timeValue);
  if (!selected) {
    return false;
  }

  return selected.getTime() < Date.now();
}

function isValidTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(sanitize(value));
}

// Nettoie les donnees recues du formulaire public avant validation.
function normalizeAppointmentPayload(payload) {
  return {
    service: sanitize(payload.service),
    doctor: sanitize(payload.doctor),
    date: sanitize(payload.date),
    time: sanitize(payload.time),
    patientName: sanitize(payload.patientName),
    patientPhone: sanitize(payload.patientPhone),
    patientEmail: sanitize(payload.patientEmail),
    notes: sanitize(payload.notes),
    source: sanitize(payload.source) || 'web'
  };
}

function isValidEmail(value) {
  const email = sanitize(value);

  if (!email) {
    return false;
  }

  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Validation metier minimale avant creation d'un rendez-vous.
function validateAppointmentPayload(payload, { allowStartedToday = false } = {}) {
  const errors = [];
  const service = payload.service.toLowerCase();
  const doctor = payload.doctor.toLowerCase();

  if (!payload.service || service.startsWith('choisir un service')) {
    errors.push('Le service est obligatoire.');
  }

  if (!payload.doctor || doctor.startsWith('choisir un m')) {
    errors.push('Le medecin est obligatoire.');
  }

  if (!payload.date || !toDate(payload.date)) {
    errors.push('La date du rendez-vous est invalide.');
  }

  if (!payload.time) {
    errors.push('L heure du rendez-vous est obligatoire.');
  } else if (!isValidTime(payload.time)) {
    errors.push('L heure du rendez-vous est invalide.');
  }

  if (!payload.patientName) {
    errors.push('Le nom complet du patient est obligatoire.');
  }

  if (!payload.patientPhone) {
    errors.push('Le numero de telephone du patient est obligatoire.');
  }

  if (payload.patientEmail && !isValidEmail(payload.patientEmail)) {
    errors.push('L adresse email du patient est invalide.');
  }

  const startedToday = allowStartedToday && payload.date === getClinicToday();
  if (!errors.length && !startedToday && isPastSlot(payload.date, payload.time)) {
    errors.push('Le creneau choisi est deja passe.');
  }

  return errors;
}

// Regles de reservation publiques: listes de la clinique, horaires d'ouverture,
// creneaux proposes et delai maximum de reservation.
function validateBookingRules(payload, config) {
  const errors = [];
  const services = Array.isArray(config.services) ? config.services.map(sanitize) : [];
  const doctors = Array.isArray(config.doctors) ? config.doctors.map(sanitize) : [];

  if (services.length && !services.includes(payload.service)) {
    errors.push('Ce service n est pas propose par la clinique.');
  }

  if (doctors.length && !doctors.includes(payload.doctor)) {
    errors.push('Ce medecin n est pas dans la liste de la clinique.');
  }

  const digits = countPhoneDigits(payload.patientPhone);
  if (digits < 8 || digits > 15) {
    errors.push('Le numero de telephone doit contenir au moins 8 chiffres.');
  }

  if (payload.patientName.length > 120) {
    errors.push('Le nom est trop long (120 caracteres maximum).');
  }

  if (payload.patientEmail.length > 160) {
    errors.push('L adresse email est trop longue.');
  }

  if (payload.notes.length > 1000) {
    errors.push('Le message est trop long (1000 caracteres maximum).');
  }

  const lastBookableDate = addDaysToDateString(getClinicToday(), getBookingWindowDays(config));
  if (payload.date > lastBookableDate) {
    errors.push(`Les rendez-vous se prennent au plus ${getBookingWindowDays(config)} jours a l avance.`);
  }

  const slots = getConfiguredTimeSlots(config);
  if (slots.length && !slots.includes(payload.time)) {
    errors.push('Merci de choisir un des creneaux proposes.');
  } else if (!isSlotWithinOpeningHours(config, payload.date, payload.time)) {
    const { label } = getDayHours(config, payload.date);
    errors.push(
      label && parseHoursRange(label)
        ? `La clinique recoit sur rendez-vous de ${label} ce jour-la. Merci de choisir un autre horaire.`
        : 'La clinique ne prend pas de rendez-vous ce jour-la. Merci de choisir une autre date.'
    );
  } else if (isDoctorUnavailable(config, payload.doctor, payload.date, payload.time)) {
    errors.push('Ce medecin ne consulte pas a cet horaire. Merci de choisir un autre creneau.');
  }

  return errors;
}

// Calcule les creneaux d'une journee pour le formulaire public.
// Aucune information patient n'est renvoyee: seulement libre / pris / passe / ferme.
function buildAvailability(config, appointments, dateValue, doctor) {
  const today = getClinicToday();
  const windowDays = getBookingWindowDays(config);
  const lastBookableDate = addDaysToDateString(today, windowDays);
  const { label, range } = getDayHours(config, dateValue);
  const checkDoctor = doctor && !isUnassignedDoctor(doctor);
  const outOfWindow = dateValue < today || dateValue > lastBookableDate;

  const slots = getConfiguredTimeSlots(config).map((time) => {
    let reason = '';

    if (outOfWindow) {
      reason = 'out_of_window';
    } else if (!isSlotWithinOpeningHours(config, dateValue, time)) {
      reason = 'closed';
    } else if (isPastSlot(dateValue, time)) {
      reason = 'past';
    } else if (checkDoctor && isDoctorUnavailable(config, doctor, dateValue, time)) {
      reason = 'doctor_off';
    } else if (checkDoctor && isDuplicateSlot(appointments, { doctor, date: dateValue, time })) {
      reason = 'taken';
    }

    return { time, available: !reason, reason };
  });

  return {
    date: dateValue,
    doctor: doctor || '',
    open: Boolean(range) && !outOfWindow,
    hours: label,
    minDate: today,
    maxDate: lastBookableDate,
    slots
  };
}

// Vue publique d'un rendez-vous (page de confirmation du patient):
// ni note interne, ni jeton d'acces.
function toPublicAppointment(appointment) {
  return {
    id: appointment.id,
    status: appointment.status,
    service: appointment.service,
    doctor: appointment.doctor,
    date: appointment.date,
    time: appointment.time,
    patientName: appointment.patientName,
    patientPhone: appointment.patientPhone,
    patientEmail: appointment.patientEmail,
    notes: appointment.notes,
    createdAt: appointment.createdAt,
    updatedAt: appointment.updatedAt
  };
}

function isValidAccessToken(appointment, token) {
  const expected = sanitize(appointment && appointment.accessToken);
  const provided = sanitize(token);
  if (!expected || !provided || expected.length !== provided.length) {
    return false;
  }

  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
}

function generateEntityId(prefix) {
  const timestamp = Date.now();
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${prefix}-${timestamp}-${suffix}`;
}

function generateAppointmentId() {
  return generateEntityId('RDV');
}

function generateFormSubmissionId(kind) {
  if (kind === 'contact') {
    return generateEntityId('MSG');
  }

  if (kind === 'newsletter') {
    return generateEntityId('NEWS');
  }

  return generateEntityId('COMM');
}

function normalizeContactPayload(payload) {
  return {
    name: sanitize(payload.name),
    email: sanitize(payload.email),
    subject: sanitize(payload.subject),
    phone: sanitize(payload.phone),
    message: sanitize(payload.message),
    sourcePage: sanitize(payload.sourcePage) || '/'
  };
}

function validateContactPayload(payload) {
  const errors = [];

  if (!payload.name) {
    errors.push('Le nom est obligatoire.');
  }

  if (!payload.email) {
    errors.push('L adresse email est obligatoire.');
  } else if (!isValidEmail(payload.email)) {
    errors.push('L adresse email est invalide.');
  }

  if (!payload.subject) {
    errors.push('Le sujet est obligatoire.');
  }

  if (!payload.phone) {
    errors.push('Le numero de telephone est obligatoire.');
  }

  if (!payload.message) {
    errors.push('Le message est obligatoire.');
  }

  return errors;
}

function normalizeNewsletterPayload(payload) {
  return {
    email: sanitize(payload.email),
    sourcePage: sanitize(payload.sourcePage) || '/'
  };
}

function validateNewsletterPayload(payload) {
  const errors = [];

  if (!payload.email) {
    errors.push('L adresse email est obligatoire.');
  } else if (!isValidEmail(payload.email)) {
    errors.push('L adresse email est invalide.');
  }

  return errors;
}

function normalizeCommentPayload(payload) {
  return {
    name: sanitize(payload.name),
    email: sanitize(payload.email || payload.mail),
    comment: sanitize(payload.comment),
    sourcePage: sanitize(payload.sourcePage) || '/'
  };
}

function validateCommentPayload(payload) {
  const errors = [];

  if (!payload.name) {
    errors.push('Le nom est obligatoire.');
  }

  if (!payload.email) {
    errors.push('L adresse email est obligatoire.');
  } else if (!isValidEmail(payload.email)) {
    errors.push('L adresse email est invalide.');
  }

  if (!payload.comment) {
    errors.push('Le commentaire est obligatoire.');
  }

  return errors;
}

function appendFormSubmission(kind, payload) {
  ensureDataStore();
  rotateLogIfNeeded(FORM_SUBMISSIONS_LOG);

  const entry = {
    id: generateFormSubmissionId(kind),
    kind,
    createdAt: new Date().toISOString(),
    ...payload
  };

  fs.appendFileSync(FORM_SUBMISSIONS_LOG, `${JSON.stringify(entry)}\n`, 'utf8');
  return entry;
}

function sortAppointments(appointments) {
  return appointments.slice().sort((left, right) => {
    const leftKey = `${left.date || ''}T${left.time || ''}`;
    const rightKey = `${right.date || ''}T${right.time || ''}`;

    if (leftKey === rightKey) {
      return String(right.createdAt || '').localeCompare(String(left.createdAt || ''));
    }

    return leftKey.localeCompare(rightKey);
  });
}

function isDuplicateSlot(appointments, nextAppointment, ignoredId = '') {
  if (isUnassignedDoctor(nextAppointment.doctor)) {
    return false;
  }

  return appointments.some((appointment) => {
    if (appointment.id === ignoredId) {
      return false;
    }

    if (!ACTIVE_STATUSES.includes(appointment.status)) {
      return false;
    }

    return (
      appointment.doctor === nextAppointment.doctor &&
      appointment.date === nextAppointment.date &&
      appointment.time === nextAppointment.time
    );
  });
}

// Evite qu'un meme patient envoie deux fois la meme demande (double clic, retour arriere...).
function isSamePatientDuplicate(appointments, nextAppointment) {
  const phone = toInternationalPhoneDigits(nextAppointment.patientPhone);
  return appointments.some((appointment) =>
    appointment.status !== 'cancelled' &&
    appointment.date === nextAppointment.date &&
    appointment.time === nextAppointment.time &&
    toInternationalPhoneDigits(appointment.patientPhone) === phone
  );
}

function sendJson(response, statusCode, payload) {
  const extraHeaders = arguments[3] || {};

  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...getSecurityHeaders(),
    ...extraHeaders
  });
  response.end(JSON.stringify(payload));
}

// Gestion simple des sessions admin via cookie HttpOnly en memoire.
function parseCookies(request) {
  const header = request.headers.cookie || '';
  const cookies = {};

  header.split(';').forEach((part) => {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex === -1) {
      return;
    }

    const key = part.slice(0, separatorIndex).trim();
    const value = part.slice(separatorIndex + 1).trim();

    if (!key) {
      return;
    }

    cookies[key] = value;
  });

  return cookies;
}

function cleanupExpiredAdminSessions() {
  const now = Date.now();

  ADMIN_SESSIONS.forEach((session, token) => {
    if (!session || session.expiresAt <= now) {
      ADMIN_SESSIONS.delete(token);
    }
  });
}

function createAdminSession(role, actor, userId = null) {
  cleanupExpiredAdminSessions();

  const token = crypto.randomBytes(24).toString('hex');
  ADMIN_SESSIONS.set(token, {
    createdAt: Date.now(),
    expiresAt: Date.now() + ADMIN_SESSION_TTL_MS,
    role: role === 'super_admin' ? 'super_admin' : 'admin',
    actor,
    userId
  });

  return token;
}

function getAdminSessionToken(request) {
  const cookies = parseCookies(request);
  return sanitize(cookies[ADMIN_SESSION_COOKIE]);
}

function hasValidAdminSession(request) {
  cleanupExpiredAdminSessions();

  const token = getAdminSessionToken(request);
  if (!token) {
    return false;
  }

  const session = ADMIN_SESSIONS.get(token);
  if (!session) {
    return false;
  }

  if (session.expiresAt <= Date.now()) {
    ADMIN_SESSIONS.delete(token);
    return false;
  }

  session.expiresAt = Date.now() + ADMIN_SESSION_TTL_MS;
  ADMIN_SESSIONS.set(token, session);
  return true;
}

function buildSessionCookie(token, maxAgeSeconds) {
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];

  if (/^https:/i.test(PUBLIC_BASE_URL)) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

function clearAdminSession(request) {
  const token = getAdminSessionToken(request);
  if (token) {
    ADMIN_SESSIONS.delete(token);
  }
}

function getAdminSessionRole(request) {
  cleanupExpiredAdminSessions();
  const token = getAdminSessionToken(request);
  if (!token) return null;
  const session = ADMIN_SESSIONS.get(token);
  if (!session || session.expiresAt <= Date.now()) return null;
  return session.role || 'admin';
}

function getAdminActor(request) {
  const session = ADMIN_SESSIONS.get(getAdminSessionToken(request));
  return (session && session.actor) || 'Administrateur';
}

// Un compte desactive ou modifie perd immediatement ses connexions ouvertes.
function closeUserSessions(userId) {
  ADMIN_SESSIONS.forEach((session, token) => {
    if (session.userId === userId) {
      ADMIN_SESSIONS.delete(token);
    }
  });
}

function isSamePassword(left, right) {
  const digest = (value) => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(digest(left), digest(right));
}

function requireAdminAuth(request, response) {
  if (hasValidAdminSession(request)) {
    return true;
  }

  sendJson(response, 401, {
    error: 'Authentification admin requise.',
    code: 'ADMIN_AUTH_REQUIRED'
  });
  return false;
}

function requireSuperAdminAuth(request, response) {
  if (!hasValidAdminSession(request)) {
    sendJson(response, 401, {
      error: 'Authentification admin requise.',
      code: 'ADMIN_AUTH_REQUIRED'
    });
    return false;
  }
  if (getAdminSessionRole(request) !== 'super_admin') {
    sendJson(response, 403, {
      error: 'Accès réservé aux super administrateurs.',
      code: 'SUPER_ADMIN_REQUIRED'
    });
    return false;
  }
  return true;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalSize = 0;

    request.on('data', (chunk) => {
      totalSize += chunk.length;

      if (totalSize > 1024 * 1024) {
        reject(new Error('Payload too large'));
        request.destroy();
        return;
      }

      chunks.push(chunk);
    });

    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');

      if (!raw) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(new Error('Invalid JSON body'));
      }
    });

    request.on('error', reject);
  });
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getStatusLabel(status) {
  const labels = {
    pending: 'En attente',
    confirmed: 'Confirmé',
    completed: 'Terminé',
    no_show: 'Absent',
    cancelled: 'Annulé'
  };

  return labels[sanitize(status)] || sanitize(status) || 'Inconnu';
}

function formatAppointmentDateTime(dateValue, timeValue) {
  const date = toDate(dateValue, timeValue);

  if (!date) {
    return sanitize([sanitize(dateValue), sanitize(timeValue)].filter(Boolean).join(' '));
  }

  const formattedDate = date.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric'
  });

  return `${formattedDate} a ${sanitize(timeValue)}`;
}

function buildConfirmationPath(appointment) {
  return `/confirmation.html?appointment=${encodeURIComponent(appointment.id)}&token=${encodeURIComponent(appointment.accessToken || '')}`;
}

function buildAppointmentLink(appointment) {
  if (!PUBLIC_BASE_URL || !appointment.accessToken) {
    return '';
  }

  return `${PUBLIC_BASE_URL.replace(/\/+$/, '')}${buildConfirmationPath(appointment)}`;
}

function getNotificationHeadline(eventName) {
  return eventName === 'appointment.created' ? 'Nouvelle demande de rendez-vous' : 'Mise a jour de rendez-vous';
}

// Construit le message email interne envoye a la clinique ou a Brevo.
function buildEmailNotificationPayload(eventName, appointment) {
  const headline = getNotificationHeadline(eventName);
  const statusLabel = getStatusLabel(appointment.status);
  const appointmentLink = buildAppointmentLink(appointment);
  const subject =
    eventName === 'appointment.created'
      ? `[${CLINIC_NAME}] Nouveau rendez-vous - ${appointment.patientName}`
      : `[${CLINIC_NAME}] Rendez-vous ${appointment.id} - ${statusLabel}`;

  const lines = [
    'Bonjour,',
    '',
    `${headline} recue via le site de ${CLINIC_NAME}.`,
    '',
    `Numero: ${appointment.id}`,
    `Patient: ${appointment.patientName}`,
    `Telephone: ${appointment.patientPhone}`,
    `Email: ${appointment.patientEmail || 'Non renseigne.'}`,
    `Service: ${appointment.service}`,
    `Medecin: ${appointment.doctor}`,
    `Date: ${formatAppointmentDateTime(appointment.date, appointment.time)}`,
    `Statut: ${statusLabel}`,
    `Message patient: ${appointment.notes || 'Aucun message.'}`,
    `Note admin: ${appointment.adminNote || 'Aucune note interne.'}`
  ];

  if (appointmentLink) {
    lines.push(`Lien de suivi: ${appointmentLink}`);
  }

  lines.push('');
  lines.push(`Contact clinique: ${CLINIC_PHONE}`);

  const htmlParts = [
    `<p>Bonjour,</p>`,
    `<p><strong>${escapeHtml(headline)}</strong> recue via le site de ${escapeHtml(CLINIC_NAME)}.</p>`,
    '<ul>',
    `<li><strong>Numero:</strong> ${escapeHtml(appointment.id)}</li>`,
    `<li><strong>Patient:</strong> ${escapeHtml(appointment.patientName)}</li>`,
    `<li><strong>Telephone:</strong> ${escapeHtml(appointment.patientPhone)}</li>`,
    `<li><strong>Email:</strong> ${escapeHtml(appointment.patientEmail || 'Non renseigne.')}</li>`,
    `<li><strong>Service:</strong> ${escapeHtml(appointment.service)}</li>`,
    `<li><strong>Medecin:</strong> ${escapeHtml(appointment.doctor)}</li>`,
    `<li><strong>Date:</strong> ${escapeHtml(formatAppointmentDateTime(appointment.date, appointment.time))}</li>`,
    `<li><strong>Statut:</strong> ${escapeHtml(statusLabel)}</li>`,
    '</ul>',
    `<p><strong>Message patient:</strong><br>${escapeHtml(appointment.notes || 'Aucun message.')}</p>`,
    `<p><strong>Note admin:</strong><br>${escapeHtml(appointment.adminNote || 'Aucune note interne.')}</p>`
  ];

  if (appointmentLink) {
    htmlParts.push(
      `<p><a href="${escapeHtml(appointmentLink)}">Ouvrir la fiche de confirmation</a></p>`
    );
  }

  htmlParts.push(`<p>Contact clinique: ${escapeHtml(CLINIC_PHONE)}</p>`);

  return {
    channel: 'email',
    event: eventName,
    to: CLINIC_NOTIFICATION_EMAIL,
    replyTo: CLINIC_REPLY_EMAIL,
    subject,
    text: lines.join('\n'),
    html: htmlParts.join(''),
    metadata: {
      appointmentId: appointment.id,
      patientPhone: appointment.patientPhone,
      patientEmail: appointment.patientEmail,
      status: appointment.status
    }
  };
}

// Construit le message WhatsApp destine au patient.
// La note interne (adminNote) ne doit jamais y figurer.
function buildWhatsAppNotificationPayload(eventName, appointment) {
  const headline =
    eventName === 'appointment.created'
      ? 'Votre demande de rendez-vous a bien ete enregistree.'
      : 'Votre rendez-vous a ete mis a jour.';
  const statusLabel = getStatusLabel(appointment.status);
  const appointmentLink = buildAppointmentLink(appointment);
  const lines = [
    `Bonjour ${appointment.patientName},`,
    headline,
    '',
    `Clinique: ${CLINIC_NAME}`,
    `Numero: ${appointment.id}`,
    `Service: ${appointment.service}`,
    `Medecin: ${appointment.doctor}`,
    `Date: ${formatAppointmentDateTime(appointment.date, appointment.time)}`,
    `Statut: ${statusLabel}`
  ];

  if (appointmentLink) {
    lines.push(`Suivi: ${appointmentLink}`);
  }

  lines.push(`Assistance: ${CLINIC_PHONE}`);

  return {
    channel: 'whatsapp',
    event: eventName,
    from: CLINIC_WHATSAPP_NUMBER,
    to: `+${toInternationalPhoneDigits(appointment.patientPhone)}`,
    templateName: eventName === 'appointment.created' ? 'appointment_created_fr' : 'appointment_updated_fr',
    templateLanguage: 'fr',
    message: lines.join('\n'),
    variables: {
      clinicName: CLINIC_NAME,
      appointmentId: appointment.id,
      patientName: appointment.patientName,
      service: appointment.service,
      doctor: appointment.doctor,
      dateTime: formatAppointmentDateTime(appointment.date, appointment.time),
      status: statusLabel,
      clinicPhone: CLINIC_PHONE,
      appointmentLink
    }
  };
}

function buildBrevoIdempotencyKey(eventName, appointment) {
  const raw = [
    sanitize(eventName),
    sanitize(appointment.id),
    sanitize(appointment.updatedAt || appointment.createdAt),
    sanitize(appointment.status)
  ].join('|');

  return 'rdv-' + crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

// Envoi direct via Brevo si une cle API est configuree.
async function sendBrevoTransactionalEmail(emailPayload, eventName, appointment) {
  if (!BREVO_API_KEY) {
    throw new Error('BREVO_API_KEY non configure');
  }

  const tags = ['clinique-mamou', sanitize(eventName).replace(/[^a-z0-9]+/gi, '-').toLowerCase()].filter(Boolean);
  const requestBody = {
    sender: {
      name: BREVO_SENDER_NAME,
      email: BREVO_SENDER_EMAIL
    },
    to: [
      {
        email: emailPayload.to
      }
    ],
    replyTo: {
      email: emailPayload.replyTo || CLINIC_REPLY_EMAIL
    },
    subject: emailPayload.subject,
    textContent: emailPayload.text,
    htmlContent: emailPayload.html,
    tags,
    headers: {
      idempotencyKey: buildBrevoIdempotencyKey(eventName, appointment)
    }
  };

  if (BREVO_SANDBOX) {
    requestBody.headers['X-Sib-Sandbox'] = 'drop';
  }

  const response = await fetch(BREVO_API_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json; charset=utf-8',
      'api-key': BREVO_API_KEY
    },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(OUTGOING_TIMEOUT_MS)
  });

  let payload = {};
  const text = await response.text();

  try {
    payload = text ? JSON.parse(text) : {};
  } catch (error) {
    payload = text ? { message: text } : {};
  }

  if (!response.ok) {
    throw new Error(payload.message || `Brevo a renvoye ${response.status}`);
  }

  return {
    messageId: sanitize(payload.messageId),
    provider: 'brevo'
  };
}

function appendNotificationLog(channel, eventName, appointment, extra = {}) {
  ensureDataStore();
  rotateLogIfNeeded(NOTIFICATIONS_LOG);

  const entry = {
    timestamp: new Date().toISOString(),
    channel,
    event: eventName,
    appointmentId: appointment.id,
    patientName: appointment.patientName,
    patientPhone: appointment.patientPhone,
    patientEmail: appointment.patientEmail,
    doctor: appointment.doctor,
    date: appointment.date,
    time: appointment.time,
    ...extra
  };

  fs.appendFileSync(NOTIFICATIONS_LOG, `${JSON.stringify(entry)}\n`, 'utf8');
}

function postWebhook(targetUrl, payload) {
  return new Promise((resolve, reject) => {
    let parsedUrl;

    try {
      parsedUrl = new URL(targetUrl);
    } catch (error) {
      reject(new Error(`URL webhook invalide: ${targetUrl}`));
      return;
    }

    const body = JSON.stringify(payload);
    const client = parsedUrl.protocol === 'http:' ? http : https;

    const request = client.request(
      {
        method: 'POST',
        timeout: OUTGOING_TIMEOUT_MS,
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === 'http:' ? 80 : 443),
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (response) => {
        response.resume();

        if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) {
          resolve();
          return;
        }

        reject(new Error(`Webhook ${targetUrl} a renvoye ${response.statusCode || 500}`));
      }
    );

    request.on('timeout', () => request.destroy(new Error('Delai depasse')));
    request.on('error', reject);
    request.write(body);
    request.end();
  });
}

// Point unique de diffusion des notifications pour garder le comportement coherent
// entre creation, modification et suppression.
async function dispatchNotifications(eventName, appointment) {
  const emailWebhookUrl = DEMO_MODE ? '' : sanitize(process.env.EMAIL_WEBHOOK_URL);
  const whatsappWebhookUrl = DEMO_MODE ? '' : sanitize(process.env.WHATSAPP_WEBHOOK_URL);
  const genericWebhookUrl = DEMO_MODE ? '' : sanitize(process.env.NOTIFICATION_WEBHOOK_URL);
  const emailPayload = buildEmailNotificationPayload(eventName, appointment);
  const whatsappPayload = buildWhatsAppNotificationPayload(eventName, appointment);
  const genericPayload = {
    channel: 'notification',
    event: eventName,
    appointment,
    templates: {
      email: emailPayload,
      whatsapp: whatsappPayload
    }
  };

  const jobs = [];

  appendNotificationLog('audit', eventName, appointment, {
    status: appointment.status,
    emailSubject: emailPayload.subject,
    whatsappTemplate: whatsappPayload.templateName
  });

  if (BREVO_API_KEY) {
    jobs.push(
      sendBrevoTransactionalEmail(emailPayload, eventName, appointment)
        .then((result) =>
          appendNotificationLog('email', eventName, appointment, {
            delivered: true,
            provider: result.provider,
            messageId: result.messageId,
            to: emailPayload.to,
            subject: emailPayload.subject,
            sandbox: BREVO_SANDBOX
          })
        )
        .catch((error) =>
          appendNotificationLog('email', eventName, appointment, {
            delivered: false,
            provider: 'brevo',
            to: emailPayload.to,
            subject: emailPayload.subject,
            sandbox: BREVO_SANDBOX,
            error: error.message
          })
        )
    );
  } else if (emailWebhookUrl) {
    jobs.push(
      postWebhook(emailWebhookUrl, emailPayload)
        .then(() =>
          appendNotificationLog('email', eventName, appointment, {
            delivered: true,
            to: emailPayload.to,
            subject: emailPayload.subject
          })
        )
        .catch((error) =>
          appendNotificationLog('email', eventName, appointment, {
            delivered: false,
            to: emailPayload.to,
            subject: emailPayload.subject,
            error: error.message
          })
        )
    );
  } else {
    appendNotificationLog('email', eventName, appointment, {
      delivered: false,
      info: 'BREVO_API_KEY et EMAIL_WEBHOOK_URL non configures',
      to: emailPayload.to,
      subject: emailPayload.subject,
      preview: emailPayload.text
    });
  }

  if (whatsappWebhookUrl) {
    jobs.push(
      postWebhook(whatsappWebhookUrl, whatsappPayload)
        .then(() => appendNotificationLog('whatsapp', eventName, appointment, { delivered: true }))
        .catch((error) =>
          appendNotificationLog('whatsapp', eventName, appointment, {
            delivered: false,
            to: whatsappPayload.to,
            templateName: whatsappPayload.templateName,
            error: error.message
          })
        )
    );
  } else {
    appendNotificationLog('whatsapp', eventName, appointment, {
      delivered: false,
      info: 'WHATSAPP_WEBHOOK_URL non configure',
      to: whatsappPayload.to,
      templateName: whatsappPayload.templateName,
      preview: whatsappPayload.message
    });
  }

  if (genericWebhookUrl) {
    jobs.push(
      postWebhook(genericWebhookUrl, genericPayload)
        .then(() => appendNotificationLog('notification', eventName, appointment, { delivered: true }))
        .catch((error) =>
          appendNotificationLog('notification', eventName, appointment, { delivered: false, error: error.message })
        )
    );
  } else {
    appendNotificationLog('notification', eventName, appointment, {
      delivered: false,
      info: 'NOTIFICATION_WEBHOOK_URL non configure',
      emailSubject: emailPayload.subject,
      whatsappTemplate: whatsappPayload.templateName
    });
  }

  await Promise.allSettled(jobs);
}

// Les envois se font en arriere-plan: une messagerie lente ne doit pas faire attendre le patient.
function notifyInBackground(eventName, appointment) {
  dispatchNotifications(eventName, appointment).catch((error) => console.error('Notification:', error.message));
}

async function handleContactSubmission(request, response) {
  let body;

  try {
    body = await readBody(request);
  } catch (error) {
    sendJson(response, 400, {
      error: error.message === 'Payload too large' ? 'Charge utile trop volumineuse.' : 'Corps JSON invalide.'
    });
    return;
  }

  const payload = normalizeContactPayload(body);
  const errors = validateContactPayload(payload);

  if (errors.length) {
    sendJson(response, 422, { error: errors[0], details: errors });
    return;
  }

  const submission = appendFormSubmission('contact', payload);
  sendJson(response, 201, {
    received: true,
    submission
  });
}

async function handleNewsletterSubscription(request, response) {
  let body;

  try {
    body = await readBody(request);
  } catch (error) {
    sendJson(response, 400, {
      error: error.message === 'Payload too large' ? 'Charge utile trop volumineuse.' : 'Corps JSON invalide.'
    });
    return;
  }

  const payload = normalizeNewsletterPayload(body);
  const errors = validateNewsletterPayload(payload);

  if (errors.length) {
    sendJson(response, 422, { error: errors[0], details: errors });
    return;
  }

  const submission = appendFormSubmission('newsletter', payload);
  sendJson(response, 201, {
    subscribed: true,
    submission
  });
}

async function handleCommentSubmission(request, response) {
  let body;

  try {
    body = await readBody(request);
  } catch (error) {
    sendJson(response, 400, {
      error: error.message === 'Payload too large' ? 'Charge utile trop volumineuse.' : 'Corps JSON invalide.'
    });
    return;
  }

  const payload = normalizeCommentPayload(body);
  const errors = validateCommentPayload(payload);

  if (errors.length) {
    sendJson(response, 422, { error: errors[0], details: errors });
    return;
  }

  const submission = appendFormSubmission('comment', payload);
  sendJson(response, 201, {
    received: true,
    submission
  });
}

function getAppointmentById(appointments, appointmentId) {
  return appointments.find((appointment) => appointment.id === appointmentId) || null;
}

function createAppointmentRecord(payload, { status = 'pending', adminNote = '' } = {}) {
  return {
    ...payload,
    id: generateAppointmentId(),
    status,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    adminNote,
    accessToken: crypto.randomBytes(18).toString('base64url')
  };
}

// Creation d'un rendez-vous: depuis le site (public) ou par l'accueil (fromReception,
// reserve aux administrateurs connectes). Les memes regles de creneau s'appliquent.
async function handleCreateAppointment(request, response, { fromReception = false } = {}) {
  let body;

  try {
    body = await readBody(request);
  } catch (error) {
    sendJson(response, 400, { error: error.message === 'Payload too large' ? 'Charge utile trop volumineuse.' : 'Corps JSON invalide.' });
    return;
  }

  const payload = normalizeAppointmentPayload(body);
  let status = 'pending';
  let adminNote = '';

  if (fromReception) {
    payload.source = 'accueil';
    status = sanitize(body.status) || 'confirmed';
    adminNote = sanitize(body.adminNote);

    if (!['pending', 'confirmed'].includes(status)) {
      sendJson(response, 422, { error: 'Statut invalide.' });
      return;
    }
  }

  let errors = validateAppointmentPayload(payload, { allowStartedToday: fromReception });

  if (!errors.length) {
    errors = validateBookingRules(payload, getClinicConfig());
  }

  if (errors.length) {
    sendJson(response, 422, { error: errors[0], details: errors });
    return;
  }

  const appointments = readAppointments();

  if (isSamePatientDuplicate(appointments, payload)) {
    sendJson(response, 409, {
      error: fromReception
        ? 'Ce patient a deja un rendez-vous a ce creneau.'
        : 'Vous avez deja une demande de rendez-vous a ce creneau. Inutile de la renvoyer.'
    });
    return;
  }

  if (isDuplicateSlot(appointments, payload)) {
    sendJson(response, 409, {
      error: 'Ce creneau est deja reserve pour ce medecin. Merci de choisir un autre horaire.'
    });
    return;
  }

  const appointment = createAppointmentRecord(payload, { status, adminNote });
  saveAppointment(appointment);
  recordEvent(
    appointment.id,
    fromReception ? getAdminActor(request) : 'Patient',
    fromReception ? "Rendez-vous saisi par l'accueil" : 'Demande faite sur le site'
  );
  notifyInBackground('appointment.created', appointment);

  sendJson(response, 201, {
    appointment: toPublicAppointment(appointment),
    accessToken: appointment.accessToken,
    confirmationUrl: buildConfirmationPath(appointment)
  });
}

// Resume lisible d'une modification pour l'historique. Le texte de la note n'y est pas recopie.
function describeChanges(before, after) {
  const changes = [];
  if (before.status !== after.status) {
    changes.push(`Statut : ${getStatusLabel(before.status)} → ${getStatusLabel(after.status)}`);
  }
  if (before.date !== after.date || before.time !== after.time) {
    changes.push(`Créneau : ${before.date} ${before.time} → ${after.date} ${after.time}`);
  }
  if (before.doctor !== after.doctor) {
    changes.push(`Médecin : ${before.doctor} → ${after.doctor}`);
  }
  if (before.service !== after.service) {
    changes.push(`Service : ${before.service} → ${after.service}`);
  }
  if (before.adminNote !== after.adminNote) {
    changes.push('Note interne modifiée');
  }
  return changes;
}

// Annulation ou deplacement par le patient, depuis sa page de confirmation.
async function handlePatientAction(request, response, appointmentId, action) {
  let body;

  try {
    body = await readBody(request);
  } catch (error) {
    sendJson(response, 400, { error: 'Corps JSON invalide.' });
    return;
  }

  const appointments = readAppointments();
  const current = getAppointmentById(appointments, appointmentId);
  if (!current || !isValidAccessToken(current, body.token)) {
    sendJson(response, 404, { error: 'Rendez-vous introuvable.' });
    return;
  }

  if (!ACTIVE_STATUSES.includes(current.status) || isPastSlot(current.date, current.time)) {
    sendJson(response, 422, { error: 'Ce rendez-vous ne peut plus etre modifie en ligne. Merci d appeler la clinique.' });
    return;
  }

  const next = { ...current, updatedAt: new Date().toISOString() };

  if (action === 'cancel') {
    next.status = 'cancelled';
  } else {
    next.date = sanitize(body.date);
    next.time = sanitize(body.time);
    next.status = 'pending';
    next.reminderAt = '';

    if (next.date === current.date && next.time === current.time) {
      sendJson(response, 422, { error: 'Choisissez un creneau different.' });
      return;
    }

    let errors = validateAppointmentPayload(next);
    if (!errors.length) {
      errors = validateBookingRules(next, getClinicConfig());
    }
    if (errors.length) {
      sendJson(response, 422, { error: errors[0], details: errors });
      return;
    }
    if (isDuplicateSlot(appointments, next, current.id)) {
      sendJson(response, 409, { error: 'Ce creneau vient d etre reserve. Merci de choisir un autre horaire.' });
      return;
    }
  }

  saveAppointment(next);
  recordEvent(
    current.id,
    'Patient',
    action === 'cancel' ? 'Annulation en ligne' : 'Déplacement en ligne',
    describeChanges(current, next).join(' ; ')
  );
  notifyInBackground('appointment.updated', next);
  sendJson(response, 200, { appointment: toPublicAppointment(next) });
}

// Mise a jour admin d'un rendez-vous existant.
async function handleUpdateAppointment(request, response, appointmentId) {
  let body;

  try {
    body = await readBody(request);
  } catch (error) {
    sendJson(response, 400, { error: error.message === 'Payload too large' ? 'Charge utile trop volumineuse.' : 'Corps JSON invalide.' });
    return;
  }

  const appointments = readAppointments();
  const currentAppointment = getAppointmentById(appointments, appointmentId);

  if (!currentAppointment) {
    sendJson(response, 404, { error: 'Rendez-vous introuvable.' });
    return;
  }

  const hasOwn = (key) => Object.prototype.hasOwnProperty.call(body, key);
  const nextStatus = hasOwn('status') ? sanitize(body.status) : currentAppointment.status;
  const nextAdminNote = hasOwn('adminNote') ? sanitize(body.adminNote) : currentAppointment.adminNote;
  const nextDate = hasOwn('date') ? sanitize(body.date) : currentAppointment.date;
  const nextTime = hasOwn('time') ? sanitize(body.time) : currentAppointment.time;
  const nextDoctor = hasOwn('doctor') ? sanitize(body.doctor) : currentAppointment.doctor;
  const nextService = hasOwn('service') ? sanitize(body.service) : currentAppointment.service;

  const nextAppointment = {
    ...currentAppointment,
    status: nextStatus,
    adminNote: nextAdminNote,
    date: nextDate,
    time: nextTime,
    doctor: nextDoctor,
    service: nextService,
    updatedAt: new Date().toISOString()
  };

  if (!APPOINTMENT_STATUSES.includes(nextAppointment.status)) {
    sendJson(response, 422, { error: 'Statut invalide.' });
    return;
  }

  if (!toDate(nextAppointment.date)) {
    sendJson(response, 422, { error: 'La date du rendez-vous est invalide.' });
    return;
  }

  if (!isValidTime(nextAppointment.time)) {
    sendJson(response, 422, { error: 'L heure du rendez-vous est invalide.' });
    return;
  }

  const configuredDoctors = (getClinicConfig().doctors || []).map(sanitize);
  if (
    nextAppointment.doctor !== currentAppointment.doctor &&
    (!nextAppointment.doctor || (configuredDoctors.length && !configuredDoctors.includes(nextAppointment.doctor)))
  ) {
    sendJson(response, 422, { error: 'Ce medecin n est pas dans la liste de la clinique.' });
    return;
  }

  // Un rendez-vous passe doit pouvoir etre marque "termine" ou annote.
  // On ne controle le creneau que s'il change (ou si le dossier est rouvert).
  const timeChanged =
    nextAppointment.date !== currentAppointment.date ||
    nextAppointment.time !== currentAppointment.time ||
    (!ACTIVE_STATUSES.includes(currentAppointment.status) && ACTIVE_STATUSES.includes(nextAppointment.status));
  // Attribuer un medecin a un rendez-vous deja commence reste possible.
  const slotChanged = timeChanged || nextAppointment.doctor !== currentAppointment.doctor;
  const isActive = ACTIVE_STATUSES.includes(nextAppointment.status);

  if (isActive && timeChanged && isPastSlot(nextAppointment.date, nextAppointment.time)) {
    sendJson(response, 422, { error: 'Le creneau choisi est deja passe.' });
    return;
  }

  if (
    isActive && slotChanged &&
    isDoctorUnavailable(getClinicConfig(), nextAppointment.doctor, nextAppointment.date, nextAppointment.time)
  ) {
    sendJson(response, 422, { error: 'Ce medecin ne consulte pas a cet horaire (voir son planning dans Parametres).' });
    return;
  }

  if (isActive && slotChanged && isDuplicateSlot(appointments, nextAppointment, currentAppointment.id)) {
    sendJson(response, 409, {
      error: 'Ce nouveau creneau est deja reserve pour ce medecin.'
    });
    return;
  }

  // Un rendez-vous deplace doit etre rappele a nouveau.
  if (nextAppointment.date !== currentAppointment.date || nextAppointment.time !== currentAppointment.time) {
    nextAppointment.reminderAt = '';
  }

  const changes = describeChanges(currentAppointment, nextAppointment);
  if (changes.length) {
    saveAppointment(nextAppointment);
    recordEvent(currentAppointment.id, getAdminActor(request), 'Modification', changes.join(' ; '));
    notifyInBackground('appointment.updated', nextAppointment);
  }

  sendJson(response, 200, { appointment: nextAppointment });
}

// Suppression reservee aux dossiers clos pour eviter la perte de demandes actives.
async function handleDeleteAppointment(request, response, appointmentId) {
  const appointments = readAppointments();
  const currentAppointment = getAppointmentById(appointments, appointmentId);

  if (!currentAppointment) {
    sendJson(response, 404, { error: 'Rendez-vous introuvable.' });
    return;
  }

  if (ACTIVE_STATUSES.includes(currentAppointment.status)) {
    sendJson(response, 422, {
      error: 'Seuls les rendez-vous termines, absents ou annules peuvent etre supprimes.'
    });
    return;
  }

  APPOINTMENTS_DB_STATEMENTS.deleteOne.run(currentAppointment.id);
  recordEvent(currentAppointment.id, getAdminActor(request), 'Suppression');
  appendNotificationLog('admin', 'appointment.deleted', currentAppointment, {
    deleted: true
  });

  sendJson(response, 200, {
    deleted: true,
    appointmentId: currentAppointment.id
  });
}

function filterAppointments(appointments, searchParams) {
  const status = sanitize(searchParams.get('status'));
  const doctor = sanitize(searchParams.get('doctor'));
  const date = sanitize(searchParams.get('date'));
  const query = stripAccents(searchParams.get('q'));
  const queryDigits = query.replace(/[^\d]/g, '');

  return appointments.filter((appointment) => {
    if (status && appointment.status !== status) {
      return false;
    }

    if (doctor && appointment.doctor !== doctor) {
      return false;
    }

    if (date && appointment.date !== date) {
      return false;
    }

    // Recherche par nom, telephone ou numero de rendez-vous.
    if (query) {
      const inText = stripAccents(`${appointment.patientName} ${appointment.id}`).includes(query);
      const inPhone = queryDigits.length >= 4 && toInternationalPhoneDigits(appointment.patientPhone).includes(queryDigits);
      if (!inText && !inPhone) {
        return false;
      }
    }

    return true;
  });
}

// Compteurs calcules sur tous les rendez-vous, quels que soient les filtres affiches.
function countAppointmentsByStatus(appointments) {
  const counts = { total: appointments.length, pending: 0, confirmed: 0, completed: 0, no_show: 0, cancelled: 0 };
  for (const appointment of appointments) {
    if (counts[appointment.status] !== undefined && appointment.status !== 'total') {
      counts[appointment.status] += 1;
    }
  }
  return counts;
}

// Routeur API principal. Toute nouvelle fonctionnalite serveur
// doit idealement etre declaree ici.
async function handleApi(request, response, requestUrl) {
  const pathname = requestUrl.pathname;

  if (request.method === 'GET' && pathname === '/api/health') {
    sendJson(response, 200, {
      status: 'ok',
      now: new Date().toISOString()
    });
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/config') {
    // Le planning detaille (absences, motifs) reste interne.
    const { doctorSchedules, ...config } = getClinicConfig();
    sendJson(response, 200, {
      config: {
        ...config,
        bookingWindowDays: getBookingWindowDays(config),
        today: getClinicToday()
      }
    });
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/availability') {
    const dateValue = sanitize(requestUrl.searchParams.get('date'));
    const doctor = sanitize(requestUrl.searchParams.get('doctor'));

    if (!isValidDateString(dateValue)) {
      sendJson(response, 422, { error: 'Date invalide (format attendu AAAA-MM-JJ).' });
      return true;
    }

    const config = getClinicConfig();
    const doctors = Array.isArray(config.doctors) ? config.doctors.map(sanitize) : [];
    if (doctor && doctors.length && !doctors.includes(doctor)) {
      sendJson(response, 422, { error: 'Ce medecin n est pas dans la liste de la clinique.' });
      return true;
    }

    sendJson(response, 200, buildAvailability(config, readAppointments(), dateValue, doctor));
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/admin/session') {
    const authenticated = hasValidAdminSession(request);
    sendJson(response, 200, {
      authenticated,
      role: authenticated ? getAdminSessionRole(request) : null,
      name: authenticated ? getAdminActor(request) : null
    });
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/admin/login') {
    let body;

    try {
      body = await readBody(request);
    } catch (error) {
      sendJson(response, 400, {
        error: error.message === 'Payload too large' ? 'Charge utile trop volumineuse.' : 'Corps JSON invalide.'
      });
      return true;
    }

    const username = sanitize(body.username);
    const password = sanitize(body.password).slice(0, 200);
    let account = null;

    if (username && password) {
      ensureDataStore();
      account = ACCOUNTS.authenticate(username, password);
    } else if (password && SUPER_ADMIN_PASSWORD && isSamePassword(password, SUPER_ADMIN_PASSWORD)) {
      account = { role: 'super_admin', displayName: 'Super Administrateur', id: null };
    } else if (password && isSamePassword(password, ADMIN_PASSWORD)) {
      account = { role: 'admin', displayName: 'Administrateur', id: null };
    }

    if (!account) {
      sendJson(response, 401, {
        error: username ? 'Identifiant ou mot de passe invalide.' : 'Mot de passe administrateur invalide.'
      });
      return true;
    }

    // Seuls les echecs comptent dans la limite de tentatives.
    const attempts = _rateLimits.get(`login|${getClientIp(request)}`);
    if (attempts) {
      attempts.count = Math.max(0, attempts.count - 1);
    }

    const role = account.role;
    const token = createAdminSession(role, account.displayName, account.id);
    sendJson(
      response,
      200,
      {
        authenticated: true,
        role,
        name: account.displayName
      },
      {
        'Set-Cookie': buildSessionCookie(token, Math.floor(ADMIN_SESSION_TTL_MS / 1000))
      }
    );
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/admin/logout') {
    clearAdminSession(request);
    sendJson(
      response,
      200,
      {
        authenticated: false
      },
      {
        'Set-Cookie': buildSessionCookie('', 0)
      }
    );
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/admin/appointments') {
    if (!requireAdminAuth(request, response)) {
      return true;
    }

    const all = readAppointments();
    const filtered = sortAppointments(filterAppointments(all, requestUrl.searchParams));
    const page = Math.max(1, Number(requestUrl.searchParams.get('page') || 1));
    const limit = Math.min(100, Math.max(1, Number(requestUrl.searchParams.get('limit') || 50)));
    const total = filtered.length;
    const appointments = filtered.slice((page - 1) * limit, page * limit);
    sendJson(response, 200, {
      appointments,
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
      counts: countAppointmentsByStatus(all),
      doctors: Array.from(new Set(all.map((appointment) => appointment.doctor).filter(Boolean))).sort()
    });
    return true;
  }

  // Rendez-vous saisi par l'accueil (patient au telephone ou sur place).
  if (request.method === 'POST' && pathname === '/api/admin/appointments') {
    if (!requireAdminAuth(request, response)) return true;
    await handleCreateAppointment(request, response, { fromReception: true });
    return true;
  }

  // Agenda: tous les rendez-vous d'une periode courte, sans pagination.
  if (request.method === 'GET' && pathname === '/api/admin/agenda') {
    if (!requireAdminAuth(request, response)) return true;
    const from = sanitize(requestUrl.searchParams.get('from'));
    const to = sanitize(requestUrl.searchParams.get('to')) || from;

    if (!isValidDateString(from) || !isValidDateString(to) || to < from || to > addDaysToDateString(from, 31)) {
      sendJson(response, 422, { error: 'Periode invalide (31 jours maximum).' });
      return true;
    }

    const appointments = sortAppointments(
      readAppointments().filter((appointment) => appointment.date >= from && appointment.date <= to)
    );
    const config = getClinicConfig();
    const unavailable = [];
    for (const doctor of Object.keys(config.doctorSchedules || {})) {
      for (let date = from; date <= to; date = addDaysToDateString(date, 1)) {
        for (let minutes = 0; minutes < 24 * 60; minutes += SLOT_DURATION_MINUTES) {
          const time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
          if (isDoctorUnavailable(config, doctor, date, time)) {
            unavailable.push(`${doctor}|${date}|${time}`);
          }
        }
      }
    }
    sendJson(response, 200, { from, to, today: getClinicToday(), appointments, unavailable });
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/appointments') {
    await handleCreateAppointment(request, response);
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/contact') {
    await handleContactSubmission(request, response);
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/newsletter') {
    await handleNewsletterSubscription(request, response);
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/comments') {
    await handleCommentSubmission(request, response);
    return true;
  }

  const adminDetailMatch = pathname.match(/^\/api\/admin\/appointments\/([^/]+)\/(history|reminder)$/);
  if (adminDetailMatch) {
    if (!requireAdminAuth(request, response)) return true;
    const appointments = readAppointments();
    const appointment = getAppointmentById(appointments, decodeURIComponent(adminDetailMatch[1]));
    if (!appointment) {
      sendJson(response, 404, { error: 'Rendez-vous introuvable.' });
      return true;
    }

    // Historique du rendez-vous et autres rendez-vous du meme numero de telephone.
    if (request.method === 'GET' && adminDetailMatch[2] === 'history') {
      const phone = toInternationalPhoneDigits(appointment.patientPhone);
      sendJson(response, 200, {
        events: APPOINTMENTS_DB_STATEMENTS.selectEvents.all(appointment.id),
        others: appointments
          .filter((other) => other.id !== appointment.id && toInternationalPhoneDigits(other.patientPhone) === phone)
          .reverse()
          .map(({ id, date, time, service, doctor, status, patientName }) => ({ id, date, time, service, doctor, status, patientName }))
      });
      return true;
    }

    // Le site ouvre WhatsApp mais ne sait pas si le message est parti: on note l'ouverture.
    if (request.method === 'POST' && adminDetailMatch[2] === 'reminder') {
      const updated = { ...appointment, reminderAt: new Date().toISOString() };
      saveAppointment(updated);
      recordEvent(appointment.id, getAdminActor(request), 'Rappel WhatsApp ouvert');
      sendJson(response, 200, { appointment: updated });
      return true;
    }
  }

  // Comptes des employes: reserves au super administrateur.
  const userMatch = pathname.match(/^\/api\/admin\/users(?:\/(\d+))?$/);
  if (userMatch) {
    if (!requireSuperAdminAuth(request, response)) return true;
    ensureDataStore();

    if (request.method === 'GET' && !userMatch[1]) {
      sendJson(response, 200, { users: ACCOUNTS.list() });
      return true;
    }

    if ((request.method === 'POST' && !userMatch[1]) || (request.method === 'PATCH' && userMatch[1])) {
      let body;
      try { body = await readBody(request); } catch (error) {
        sendJson(response, 400, { error: 'Corps JSON invalide.' });
        return true;
      }

      try {
        if (request.method === 'POST') {
          const user = ACCOUNTS.create({
            username: sanitize(body.username),
            displayName: sanitize(body.displayName),
            password: sanitize(body.password),
            role: sanitize(body.role) || 'admin'
          });
          sendJson(response, 201, { user });
          return true;
        }

        const userId = Number(userMatch[1]);
        const user = ACCOUNTS.update(userId, {
          active: body.active === undefined ? undefined : Boolean(body.active),
          role: body.role === undefined ? undefined : sanitize(body.role),
          password: body.password === undefined ? undefined : sanitize(body.password)
        });
        if (!user) {
          sendJson(response, 404, { error: 'Compte introuvable.' });
          return true;
        }
        closeUserSessions(userId);
        sendJson(response, 200, { user });
      } catch (error) {
        if (!(error instanceof AccountError)) throw error;
        sendJson(response, 422, { error: error.message });
      }
      return true;
    }
  }

  const patientActionMatch = pathname.match(/^\/api\/appointments\/([^/]+)\/(cancel|reschedule)$/);
  if (patientActionMatch && request.method === 'POST') {
    await handlePatientAction(request, response, decodeURIComponent(patientActionMatch[1]), patientActionMatch[2]);
    return true;
  }

  const adminAppointmentMatch = pathname.match(/^\/api\/admin\/appointments\/([^/]+)$/);
  if (adminAppointmentMatch) {
    if (!requireAdminAuth(request, response)) {
      return true;
    }

    const appointmentId = decodeURIComponent(adminAppointmentMatch[1]);

    if (request.method === 'PATCH') {
      await handleUpdateAppointment(request, response, appointmentId);
      return true;
    }

    if (request.method === 'DELETE') {
      await handleDeleteAppointment(request, response, appointmentId);
      return true;
    }
  }

  const appointmentMatch = pathname.match(/^\/api\/appointments\/([^/]+)$/);
  if (appointmentMatch) {
    const appointmentId = decodeURIComponent(appointmentMatch[1]);

    if (request.method === 'GET') {
      const appointment = getAppointmentById(readAppointments(), appointmentId);

      // Meme reponse si le numero ou le jeton est faux: on ne revele pas qu'un rendez-vous existe.
      if (!appointment || !isValidAccessToken(appointment, requestUrl.searchParams.get('token'))) {
        sendJson(response, 404, { error: 'Rendez-vous introuvable.' });
        return true;
      }

      sendJson(response, 200, { appointment: toPublicAppointment(appointment) });
      return true;
    }
  }

  if (request.method === 'GET' && pathname === '/api/admin/config') {
    if (!requireAdminAuth(request, response)) return true;
    const config = getClinicConfig();
    sendJson(response, 200, {
      config: { ...config, bookingWindowDays: getBookingWindowDays(config), publicBaseUrl: PUBLIC_BASE_URL.replace(/\/+$/, '') }
    });
    return true;
  }

  if (request.method === 'PATCH' && pathname === '/api/admin/config') {
    if (!requireSuperAdminAuth(request, response)) return true;
    let body;
    try { body = await readBody(request); } catch (error) {
      sendJson(response, 400, { error: 'Corps JSON invalide.' });
      return true;
    }
    if (body.services !== undefined && !Array.isArray(body.services)) {
      sendJson(response, 422, { error: 'services doit être un tableau.' });
      return true;
    }
    if (body.doctors !== undefined && !Array.isArray(body.doctors)) {
      sendJson(response, 422, { error: 'doctors doit être un tableau.' });
      return true;
    }
    if (body.timeSlots !== undefined && !Array.isArray(body.timeSlots)) {
      sendJson(response, 422, { error: 'timeSlots doit être un tableau.' });
      return true;
    }
    const badDay = Object.entries(body.hours || {}).find(([, hours]) => !isReadableHours(hours) || /[,;]/.test(hours));
    if (badDay) {
      sendJson(response, 422, { error: `Horaires illisibles pour ${badDay[0]}. Exemple: 07:00 - 20:00, ou Fermé.` });
      return true;
    }
    const current = getClinicConfig();
    const nextDoctors = body.doctors !== undefined ? body.doctors.map(sanitize).filter(Boolean) : current.doctors;
    const planning = normalizeDoctorSchedules(
      body.doctorSchedules !== undefined ? body.doctorSchedules : current.doctorSchedules,
      nextDoctors
    );
    if (planning.errors.length) {
      sendJson(response, 422, { error: planning.errors[0], details: planning.errors });
      return true;
    }
    const next = {
      clinic: Object.assign({}, current.clinic, body.clinic || {}),
      hours: Object.assign({}, current.hours, body.hours || {}),
      services: body.services !== undefined ? body.services.map(sanitize).filter(Boolean) : current.services,
      doctors: nextDoctors,
      doctorSchedules: planning.schedules,
      timeSlots: body.timeSlots !== undefined ? body.timeSlots.map(sanitize).filter(isValidTime) : current.timeSlots,
      bookingWindowDays: body.bookingWindowDays !== undefined
        ? Math.min(365, Math.max(1, Math.floor(Number(body.bookingWindowDays)) || DEFAULT_BOOKING_WINDOW_DAYS))
        : getBookingWindowDays(current)
    };
    saveClinicConfig(next);
    // Rendez-vous a venir qui tombent maintenant sur une absence: a deplacer par l'accueil.
    const conflicts = readAppointments().filter(
      (appointment) =>
        ACTIVE_STATUSES.includes(appointment.status) &&
        !isPastSlot(appointment.date, appointment.time) &&
        isDoctorUnavailable(next, appointment.doctor, appointment.date, appointment.time)
    );
    sendJson(response, 200, {
      saved: true,
      config: next,
      conflicts: conflicts.map(({ id, date, time, doctor, patientName }) => ({ id, date, time, doctor, patientName }))
    });
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/admin/stats') {
    if (!requireAdminAuth(request, response)) return true;
    const from = sanitize(requestUrl.searchParams.get('from'));
    const to = sanitize(requestUrl.searchParams.get('to'));
    if ((from && !isValidDateString(from)) || (to && !isValidDateString(to))) {
      sendJson(response, 422, { error: 'Periode invalide.' });
      return true;
    }
    const everything = readAppointments();
    const all = everything.filter((a) => (!from || a.date >= from) && (!to || a.date <= to));
    const thisMonth = getClinicToday().slice(0, 7);
    const count = (key) => all.reduce((totals, a) => {
      const label = key(a);
      totals[label] = (totals[label] || 0) + 1;
      return totals;
    }, {});
    const { total, ...byStatus } = countAppointmentsByStatus(all);
    const seen = byStatus.completed + byStatus.no_show;
    sendJson(response, 200, {
      total,
      thisMonth: everything.filter((a) => a.date.startsWith(thisMonth)).length,
      byStatus,
      // Part des patients absents parmi les rendez-vous termines ou manques.
      noShowRate: seen ? Math.round((byStatus.no_show / seen) * 100) : null,
      byDoctor: count((a) => a.doctor),
      byService: count((a) => a.service),
      byHour: count((a) => `${a.time.slice(0, 2)}h`),
      byWeekday: count((a) => WEEKDAY_NAMES[toDate(a.date).getUTCDay()]),
      bySource: count((a) => (a.source === 'accueil' ? 'Accueil' : 'Site'))
    });
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/admin/export') {
    if (!requireAdminAuth(request, response)) return true;
    const appointments = sortAppointments(filterAppointments(readAppointments(), requestUrl.searchParams));
    const csv = appointmentsToCsv(appointments);
    const filename = 'rendez-vous-' + new Date().toISOString().slice(0, 10) + '.csv';
    response.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="' + filename + '"',
      'Cache-Control': 'no-store',
      ...getSecurityHeaders()
    });
    response.end(csv);
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/admin/backup') {
    if (!requireAdminAuth(request, response)) return true;
    try {
      const backupPath = createDatabaseBackup('appointments');
      const stat = fs.statSync(backupPath);
      sendJson(response, 200, { backedUp: true, file: path.basename(backupPath), sizeKo: Math.round(stat.size / 1024) });
    } catch (error) {
      sendJson(response, 500, { error: 'Sauvegarde échouée: ' + error.message });
    }
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/admin/logs') {
    if (!requireAdminAuth(request, response)) return true;
    const limit = Math.min(200, Math.max(1, Number(requestUrl.searchParams.get('limit') || 50)));
    const logType = sanitize(requestUrl.searchParams.get('file') || 'notifications');
    const logFile = logType === 'submissions' ? FORM_SUBMISSIONS_LOG : NOTIFICATIONS_LOG;
    try {
      let lines = [];
      if (fs.existsSync(logFile)) {
        const raw = fs.readFileSync(logFile, 'utf8');
        lines = raw.split('\n').filter(Boolean);
      }
      const slice = lines.slice(-limit).reverse();
      const entries = slice.map((line) => { try { return JSON.parse(line); } catch (e) { return { raw: line }; } });
      sendJson(response, 200, { entries, total: lines.length, shown: entries.length });
    } catch (error) {
      sendJson(response, 500, { error: 'Lecture du journal impossible.' });
    }
    return true;
  }

  return false;
}

// Protege le serveur statique contre les chemins sortant du dossier projet.
function safeStaticPath(requestPathname) {
  let relativePath = requestPathname === '/' ? '/index.html' : requestPathname;

  try {
    relativePath = decodeURIComponent(relativePath);
  } catch (error) {
    return null;
  }

  relativePath = relativePath.replace(/^[/\\]+/, '');

  const normalized = path.normalize(relativePath).replace(/^(\.\.[/\\])+/, '');
  const absolutePath = path.join(ROOT_DIR, normalized);

  if (absolutePath !== ROOT_DIR && !absolutePath.startsWith(ROOT_DIR + path.sep)) {
    return null;
  }

  return absolutePath;
}

// Seuls les fichiers du site sont publics. La base des patients (data/), le code serveur,
// les documents internes (.md), la configuration et le dossier .git ne sont jamais servis.
function isPublicStaticPath(absolutePath) {
  const relative = path.relative(ROOT_DIR, absolutePath);
  const segments = relative.split(path.sep).filter(Boolean);

  if (!segments.length || segments.some((segment) => segment.startsWith('.'))) {
    return false;
  }

  if (segments.length === 1) {
    return PUBLIC_ROOT_EXTENSIONS.includes(path.extname(segments[0]).toLowerCase());
  }

  return PUBLIC_DIRECTORIES.includes(segments[0]);
}

// Sert les pages HTML, JS, CSS et images depuis le dossier du projet.
function serveStaticFile(requestUrl, response) {
  const filePath = safeStaticPath(requestUrl.pathname);

  if (!filePath) {
    response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Chemin invalide.');
    return;
  }

  if (!isPublicStaticPath(filePath)) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...getSecurityHeaders() });
    response.end('Fichier introuvable.');
    return;
  }

  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Fichier introuvable.');
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[extension] || 'application/octet-stream';

    if (extension === '.html') {
      fs.readFile(filePath, 'utf8', (readError, content) => {
        if (readError) {
          response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          response.end('Erreur de lecture.');
          return;
        }
        const injected = Buffer.from(injectTemplateVars(content), 'utf8');
        response.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
          'Content-Length': injected.length,
          ...getSecurityHeaders()
        });
        response.end(injected);
      });
      return;
    }

    response.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=3600',
      ...getSecurityHeaders()
    });

    fs.createReadStream(filePath).pipe(response);
  });
}

function createAppServer() {
  return http.createServer(async (request, response) => {
    let requestUrl;

    // Une adresse mal formee ne doit jamais arreter le serveur.
    try {
      requestUrl = new URL(request.url, `http://${request.headers.host || `${HOST}:${PORT}`}`);
    } catch (error) {
      sendJson(response, 400, { error: 'Adresse invalide.' });
      return;
    }

    try {
      if (requestUrl.pathname.startsWith('/api/')) {
        const isLogin = requestUrl.pathname === '/api/admin/login' && request.method === 'POST';
        const isAdminCall = !isLogin && requestUrl.pathname.startsWith('/api/admin/') && hasValidAdminSession(request);
        const max = isLogin ? RATE_LIMIT_LOGIN_MAX : isAdminCall ? RATE_LIMIT_ADMIN_MAX : RATE_LIMIT_MAX;
        if (isRateLimited(request, max, isLogin ? 'login' : isAdminCall ? 'admin' : 'api')) {
          sendJson(response, 429, { error: 'Trop de requêtes. Veuillez patienter une minute.' });
          return;
        }
        const handled = await handleApi(request, response, requestUrl);

        if (!handled) {
          sendJson(response, 404, { error: 'Route API introuvable.' });
        }

        return;
      }

      serveStaticFile(requestUrl, response);
    } catch (error) {
      if (error instanceof URIError) {
        sendJson(response, 400, { error: 'Adresse invalide.' });
        return;
      }
      console.error('Erreur interne:', error);
      if (!response.headersSent) {
        sendJson(response, 500, { error: 'Erreur interne du serveur.' });
      }
    }
  });
}

function reportServerError(error, host = HOST, port = PORT) {
  if (error.code === 'EADDRINUSE') {
    console.error(`Erreur: le port ${port} est deja utilise. Fermez l'autre processus ou changez le port avec PORT=xxxx.`);
  } else {
    console.error('Erreur serveur:', error.message);
  }
}

function startServer(host = HOST, port = PORT) {
  const server = createAppServer();

  server.on('error', (error) => {
    reportServerError(error, host, port);
    process.exit(1);
  });

  server.listen(port, host, () => {
    ensureDataStore();
    runDailyBackup();
    setInterval(runDailyBackup, 60 * 60 * 1000).unref();
    console.log(`Clinique Mamou server running at http://${host}:${port}`);
    if (USES_TEMPORARY_ADMIN_PASSWORD) {
      console.log('');
      console.log('ATTENTION: aucun vrai mot de passe admin n est defini (variable ADMIN_PASSWORD).');
      console.log(`Mot de passe admin temporaire, valable jusqu a l arret du serveur: ${ADMIN_PASSWORD}`);
    }
  });

  return server;
}

module.exports = {
  createAppServer,
  closeDataStore,
  ensureDataStore,
  recordEvent,
  saveAppointment,
  startServer
};

if (require.main === module) {
  startServer();
}
