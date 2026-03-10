import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import net from 'node:net';
import { after, before, test } from 'node:test';

const rootDir = process.cwd();
const tempDir = path.join(rootDir, 'data', `test-run-${process.pid}-${Date.now()}`);
const appointmentsDbPath = path.join(tempDir, 'appointments.db');
const notificationsLogPath = path.join(tempDir, 'notifications.log');
const formSubmissionsLogPath = path.join(tempDir, 'form-submissions.log');

let serverProcess = null;
let baseUrl = '';
let serverExitError = null;
let closeDataStore = function () {};
const require = createRequire(import.meta.url);

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();

    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve(port);
      });
    });

    server.on('error', reject);
  });
}

async function waitForServer() {
  const startedAt = Date.now();
  let lastError = null;

  while (Date.now() - startedAt < 10000) {
    if (serverExitError) {
      throw serverExitError;
    }

    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) {
        return;
      }
    } catch (error) {
      lastError = error;
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  throw lastError || new Error('Le serveur de test n a pas demarre.');
}

async function request(pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const text = await response.text();
  let payload = null;

  try {
    payload = text ? JSON.parse(text) : null;
  } catch (error) {
    payload = text;
  }

  return {
    response,
    payload
  };
}

function getCookie(response) {
  const header = response.headers.get('set-cookie') || '';
  return header.split(';')[0];
}

function readJsonLines(filePath) {
  if (!fs.existsSync(filePath)) {
    return [];
  }

  return fs
    .readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

before(async () => {
  fs.mkdirSync(tempDir, { recursive: true });

  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;

  process.env.PORT = String(port);
  process.env.HOST = '127.0.0.1';
  process.env.ADMIN_PASSWORD = 'change-me';
  process.env.APPOINTMENTS_DB_PATH = appointmentsDbPath;
  process.env.NOTIFICATIONS_LOG_PATH = notificationsLogPath;
  process.env.FORM_SUBMISSIONS_LOG_PATH = formSubmissionsLogPath;
  process.env.PUBLIC_BASE_URL = baseUrl;

  const serverModule = require(path.join(rootDir, 'server.js'));
  const { createAppServer, ensureDataStore } = serverModule;
  closeDataStore = serverModule.closeDataStore || closeDataStore;
  ensureDataStore();

  serverProcess = createAppServer();
  serverProcess.on('error', (error) => {
    serverExitError = error;
  });
  await new Promise((resolve, reject) => {
    const handleError = (error) => {
      serverProcess.off('listening', handleListening);
      reject(error);
    };
    const handleListening = () => {
      serverProcess.off('error', handleError);
      resolve();
    };

    serverProcess.once('error', handleError);
    serverProcess.once('listening', handleListening);
    serverProcess.listen(port, '127.0.0.1');
  });

  await waitForServer();
});

after(async () => {
  if (serverProcess) {
    await new Promise((resolve) => {
      serverProcess.close(() => resolve());
    });
  }

  closeDataStore();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('sert toutes les pages HTML publiques', async () => {
  const htmlFiles = fs.readdirSync(rootDir).filter((file) => file.endsWith('.html'));

  for (const file of htmlFiles) {
    const { response, payload } = await request(`/${file}`);
    assert.equal(response.status, 200, `${file} doit repondre en 200`);
    assert.match(response.headers.get('content-type') || '', /text\/html/i);
    assert.equal(typeof payload, 'string');
    assert.match(payload, /<!DOCTYPE html>/i);
  }
});

test('les parcours rendez-vous et admin fonctionnent bout en bout', async () => {
  const invalidAppointment = await request('/api/appointments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      service: 'Consultations médicales générales et spécialisées',
      doctor: 'Dr Test',
      date: '2030-12-01',
      time: '25:61',
      patientName: 'Patient Test',
      patientPhone: '+22670000000',
      patientEmail: 'patient@example.com',
      notes: 'Créneau invalide',
      source: 'test'
    })
  });

  assert.equal(invalidAppointment.response.status, 422);

  const create = await request('/api/appointments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      service: 'Consultations médicales générales et spécialisées',
      doctor: 'Dr Test',
      date: '2030-12-01',
      time: '10:30',
      patientName: 'Patient Test',
      patientPhone: '+22670000000',
      patientEmail: 'patient@example.com',
      notes: 'Test automatique',
      source: 'test'
    })
  });

  assert.equal(create.response.status, 201);
  assert.match(create.payload.appointment.id, /^RDV-/);

  const appointmentId = create.payload.appointment.id;

  const duplicate = await request('/api/appointments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      service: 'Consultations médicales générales et spécialisées',
      doctor: 'Dr Test',
      date: '2030-12-01',
      time: '10:30',
      patientName: 'Autre Patient',
      patientPhone: '+22671111111',
      patientEmail: 'autre@example.com',
      notes: 'Doublon',
      source: 'test'
    })
  });

  assert.equal(duplicate.response.status, 409);

  const fetched = await request(`/api/appointments/${encodeURIComponent(appointmentId)}`);
  assert.equal(fetched.response.status, 200);
  assert.equal(fetched.payload.appointment.patientName, 'Patient Test');

  const sessionBefore = await request('/api/admin/session');
  assert.equal(sessionBefore.payload.authenticated, false);

  const login = await request('/api/admin/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      password: 'change-me'
    })
  });

  assert.equal(login.response.status, 200);
  assert.equal(login.payload.authenticated, true);

  const cookie = getCookie(login.response);
  assert.ok(cookie.includes('clinique_mamou_admin_session='));

  const adminHeaders = {
    Accept: 'application/json',
    Cookie: cookie
  };

  const list = await request('/api/admin/appointments', {
    headers: adminHeaders
  });
  assert.equal(list.response.status, 200);
  assert.equal(list.payload.appointments.length, 1);

  const patchWithNote = await request(`/api/admin/appointments/${encodeURIComponent(appointmentId)}`, {
    method: 'PATCH',
    headers: {
      ...adminHeaders,
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      status: 'confirmed',
      adminNote: 'Valide',
      date: '2030-12-01',
      time: '11:00'
    })
  });

  assert.equal(patchWithNote.response.status, 200);
  assert.equal(patchWithNote.payload.appointment.adminNote, 'Valide');

  const patchClearNote = await request(`/api/admin/appointments/${encodeURIComponent(appointmentId)}`, {
    method: 'PATCH',
    headers: {
      ...adminHeaders,
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      adminNote: '',
      date: '2030-12-01',
      time: '11:00'
    })
  });

  assert.equal(patchClearNote.response.status, 200);
  assert.equal(patchClearNote.payload.appointment.adminNote, '');

  const deleteWhileConfirmed = await request(`/api/admin/appointments/${encodeURIComponent(appointmentId)}`, {
    method: 'DELETE',
    headers: adminHeaders
  });
  assert.equal(deleteWhileConfirmed.response.status, 422);

  const patchInvalidTime = await request(`/api/admin/appointments/${encodeURIComponent(appointmentId)}`, {
    method: 'PATCH',
    headers: {
      ...adminHeaders,
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      time: '99:99'
    })
  });

  assert.equal(patchInvalidTime.response.status, 422);

  const complete = await request(`/api/admin/appointments/${encodeURIComponent(appointmentId)}`, {
    method: 'PATCH',
    headers: {
      ...adminHeaders,
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      status: 'completed',
      date: '2030-12-01',
      time: '11:00'
    })
  });

  assert.equal(complete.response.status, 200);
  assert.equal(complete.payload.appointment.status, 'completed');

  const deleted = await request(`/api/admin/appointments/${encodeURIComponent(appointmentId)}`, {
    method: 'DELETE',
    headers: adminHeaders
  });

  assert.equal(deleted.response.status, 200);
  assert.equal(deleted.payload.deleted, true);

  const missingAfterDelete = await request(`/api/appointments/${encodeURIComponent(appointmentId)}`);
  assert.equal(missingAfterDelete.response.status, 404);
});

test('les formulaires publics secondaires sont relies a des endpoints actifs', async () => {
  const contact = await request('/api/contact', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      name: 'Mme Contact',
      email: 'contact@example.com',
      subject: 'Demande de renseignement',
      phone: '+22672222222',
      message: 'Merci de me rappeler.',
      sourcePage: '/contact.html'
    })
  });

  assert.equal(contact.response.status, 201);
  assert.equal(contact.payload.received, true);

  const newsletter = await request('/api/newsletter', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      email: 'newsletter@example.com',
      sourcePage: '/index.html'
    })
  });

  assert.equal(newsletter.response.status, 201);
  assert.equal(newsletter.payload.subscribed, true);

  const comment = await request('/api/comments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      name: 'Lecteur',
      mail: 'lecteur@example.com',
      comment: 'Article utile.',
      sourcePage: '/blog-single.html'
    })
  });

  assert.equal(comment.response.status, 201);
  assert.equal(comment.payload.received, true);

  const invalidNewsletter = await request('/api/newsletter', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      email: 'adresse-invalide',
      sourcePage: '/index.html'
    })
  });

  assert.equal(invalidNewsletter.response.status, 422);

  const submissions = readJsonLines(formSubmissionsLogPath);
  assert.equal(submissions.length, 3);
  assert.deepEqual(
    submissions.map((entry) => entry.kind).sort(),
    ['comment', 'contact', 'newsletter']
  );
});
