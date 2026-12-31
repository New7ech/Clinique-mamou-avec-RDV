import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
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

const DOCTOR_A = 'Dr KOALA Pegdewendé Arsène (Gérant)';
const DOCTOR_B = 'Dr TRAORE Karim (Gérant adjoint)';
const DOCTOR_ANY = 'Autre / Non spécifié';
const SERVICE = 'Consultations médicales générales et spécialisées';

// Date (UTC, comme au Burkina) a N jours d'aujourd'hui, ajustee au jour de semaine voulu (0 = dimanche).
function futureDate(minDays, weekday = null) {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + minDays);
  if (weekday !== null) {
    while (date.getUTCDay() !== weekday) {
      date.setUTCDate(date.getUTCDate() + 1);
    }
  }
  return date.toISOString().slice(0, 10);
}

function jsonPost(pathname, body, extraHeaders = {}) {
  return request(pathname, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders
    },
    body: JSON.stringify(body)
  });
}

function appointmentBody(overrides = {}) {
  return {
    service: SERVICE,
    doctor: DOCTOR_A,
    date: futureDate(7, 1),
    time: '10:30',
    patientName: 'Patient Fictif',
    patientPhone: '+226 70 00 00 00',
    patientEmail: 'patient@example.com',
    notes: 'Test automatique (donnees fictives)',
    source: 'test',
    ...overrides
  };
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
  process.env.ADMIN_PASSWORD = 'mot-de-passe-de-test';
  process.env.SUPER_ADMIN_PASSWORD = 'super-mot-de-passe-de-test';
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
    body: JSON.stringify(appointmentBody({ time: '25:61', notes: 'Créneau invalide' }))
  });

  assert.equal(invalidAppointment.response.status, 422);

  const create = await request('/api/appointments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify(appointmentBody({ patientName: 'Patient Test' }))
  });

  assert.equal(create.response.status, 201);
  assert.match(create.payload.appointment.id, /^RDV-/);
  assert.ok(create.payload.accessToken, 'un code d acces doit etre renvoye au patient');
  assert.equal(create.payload.appointment.accessToken, undefined);
  assert.match(create.payload.confirmationUrl, /confirmation\.html\?appointment=.+&token=.+/);

  const appointmentId = create.payload.appointment.id;
  const accessToken = create.payload.accessToken;
  const bookedDate = create.payload.appointment.date;

  const duplicate = await request('/api/appointments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify(appointmentBody({
      patientName: 'Autre Patient',
      patientPhone: '+22671111111',
      patientEmail: 'autre@example.com',
      notes: 'Doublon'
    }))
  });

  assert.equal(duplicate.response.status, 409);

  const withoutToken = await request(`/api/appointments/${encodeURIComponent(appointmentId)}`);
  assert.equal(withoutToken.response.status, 404, 'sans code, le rendez-vous ne doit pas etre lisible');

  const wrongToken = await request(`/api/appointments/${encodeURIComponent(appointmentId)}?token=faux`);
  assert.equal(wrongToken.response.status, 404);

  const fetched = await request(`/api/appointments/${encodeURIComponent(appointmentId)}?token=${encodeURIComponent(accessToken)}`);
  assert.equal(fetched.response.status, 200);
  assert.equal(fetched.payload.appointment.patientName, 'Patient Test');
  assert.equal(fetched.payload.appointment.adminNote, undefined);
  assert.equal(fetched.payload.appointment.accessToken, undefined);

  const sessionBefore = await request('/api/admin/session');
  assert.equal(sessionBefore.payload.authenticated, false);

  const login = await request('/api/admin/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      password: 'mot-de-passe-de-test'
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
      date: bookedDate,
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
      date: bookedDate,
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
      date: bookedDate,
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

  const missingAfterDelete = await request(`/api/appointments/${encodeURIComponent(appointmentId)}?token=${encodeURIComponent(accessToken)}`);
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

test('les fichiers internes ne sont jamais servis par le site', async () => {
  fs.writeFileSync(path.join(rootDir, 'data', 'secret-test.db'), 'donnees patients fictives');

  try {
    const blocked = [
      '/data/secret-test.db',
      '/server.js',
      '/package.json',
      '/clinic-config.json',
      '/.git/config',
      '/.env.example',
      '/tests/project.test.mjs',
      '/maintenance/backup.js',
      '/lib/accounts.js',
      '/demo.js',
      '/BACKEND_SETUP.md',
      '/STATUTS%20CLINIQUE%20MAMOU%20(2).md',
      '/%2e%2e/etc/passwd',
      '/css/../server.js'
    ];

    for (const pathname of blocked) {
      const { response } = await request(pathname);
      assert.ok([400, 404].includes(response.status), `${pathname} ne doit pas etre servi (recu ${response.status})`);
    }

    for (const pathname of ['/', '/index.html', '/css/style.css', '/js/appointments.js']) {
      const { response } = await request(pathname);
      assert.equal(response.status, 200, `${pathname} doit rester accessible`);
    }
  } finally {
    fs.rmSync(path.join(rootDir, 'data', 'secret-test.db'), { force: true });
  }
});

test('la sante du serveur ne revele aucun rendez-vous', async () => {
  await jsonPost('/api/appointments', appointmentBody({ time: '15:00', patientPhone: '+22670101010' }));
  const { response, payload } = await request('/api/health');
  assert.equal(response.status, 200);
  assert.equal(payload.lastAppointmentId, undefined);
  assert.doesNotMatch(JSON.stringify(payload), /RDV-/);
});

test('les creneaux proposes respectent les horaires et les reservations', async () => {
  const sunday = futureDate(3, 0);
  const sundaySlots = await request(`/api/availability?date=${sunday}&doctor=${encodeURIComponent(DOCTOR_B)}`);
  assert.equal(sundaySlots.response.status, 200);
  assert.equal(sundaySlots.payload.open, true);
  assert.equal(sundaySlots.payload.hours, '08:00 - 14:00');
  const sundayFree = sundaySlots.payload.slots.filter((slot) => slot.available).map((slot) => slot.time);
  assert.equal(sundayFree[0], '08:00');
  assert.equal(sundayFree[sundayFree.length - 1], '13:30');
  assert.doesNotMatch(JSON.stringify(sundaySlots.payload), /patient/i, 'aucune donnee patient');

  const tuesday = futureDate(3, 2);
  const booked = await jsonPost('/api/appointments', appointmentBody({ doctor: DOCTOR_B, date: tuesday, time: '09:00', patientPhone: '+22670202020' }));
  assert.equal(booked.response.status, 201);

  const tuesdaySlots = await request(`/api/availability?date=${tuesday}&doctor=${encodeURIComponent(DOCTOR_B)}`);
  const nine = tuesdaySlots.payload.slots.find((slot) => slot.time === '09:00');
  assert.equal(nine.available, false);
  assert.equal(nine.reason, 'taken');

  const otherDoctor = await request(`/api/availability?date=${tuesday}&doctor=${encodeURIComponent(DOCTOR_A)}`);
  assert.equal(otherDoctor.payload.slots.find((slot) => slot.time === '09:00').available, true);

  const tooFar = await request(`/api/availability?date=${futureDate(400)}`);
  assert.equal(tooFar.payload.open, false);
  assert.ok(tooFar.payload.slots.every((slot) => !slot.available));

  const past = await request('/api/availability?date=2020-01-06');
  assert.ok(past.payload.slots.every((slot) => !slot.available));

  const badDate = await request('/api/availability?date=demain');
  assert.equal(badDate.response.status, 422);
});

test('le formulaire public refuse les demandes hors regles de la clinique', async () => {
  const friday = futureDate(3, 5);
  const sunday = futureDate(3, 0);

  const cases = [
    [{ date: friday, time: '18:30' }, /recoit sur rendez-vous de 07:00 - 18:00/],
    [{ date: sunday, time: '14:00' }, /08:00 - 14:00/],
    [{ time: '10:15' }, /creneaux proposes/],
    [{ date: futureDate(200) }, /jours a l avance/],
    [{ date: '2030-02-31' }, /date du rendez-vous est invalide/],
    [{ doctor: 'Dr Inconnu' }, /medecin n est pas dans la liste/],
    [{ service: 'Chirurgie esthetique' }, /service n est pas propose/],
    [{ patientPhone: '1234' }, /au moins 8 chiffres/],
    [{ notes: 'x'.repeat(1001) }, /trop long/]
  ];

  for (const [overrides, expected] of cases) {
    const { response, payload } = await jsonPost('/api/appointments', appointmentBody({ patientPhone: '+22670303030', ...overrides }));
    assert.equal(response.status, 422, `${JSON.stringify(overrides).slice(0, 60)} doit etre refuse`);
    assert.match(payload.error, expected);
  }
});

test('un patient sans medecin precis ne bloque pas le creneau et ne peut pas doubler sa demande', async () => {
  const date = futureDate(10, 3);
  const first = await jsonPost('/api/appointments', appointmentBody({ doctor: DOCTOR_ANY, date, time: '08:00', patientPhone: '+22670404040' }));
  assert.equal(first.response.status, 201);

  const second = await jsonPost('/api/appointments', appointmentBody({ doctor: DOCTOR_ANY, date, time: '08:00', patientPhone: '+22670505050' }));
  assert.equal(second.response.status, 201, 'deux patients sans medecin precis au meme horaire');

  const again = await jsonPost('/api/appointments', appointmentBody({ doctor: DOCTOR_A, date, time: '08:00', patientPhone: '+226 70 40 40 40' }));
  assert.equal(again.response.status, 409, 'meme patient, meme creneau');
});

test('un rendez-vous passe peut etre marque termine', async () => {
  const login = await jsonPost('/api/admin/login', { password: 'mot-de-passe-de-test' });
  assert.equal(login.response.status, 200);
  const cookie = getCookie(login.response);

  const date = futureDate(5, 4);
  const created = await jsonPost('/api/appointments', appointmentBody({ date, time: '16:00', patientPhone: '+22670606060' }));
  assert.equal(created.response.status, 201);
  const id = created.payload.appointment.id;

  // On simule un rendez-vous d'hier en ecrivant directement la date passee en base de test.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(appointmentsDbPath);
  db.prepare('UPDATE appointments SET date = ? WHERE id = ?').run(futureDate(-1), id);
  db.close();

  const done = await request(`/api/admin/appointments/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Cookie: cookie },
    body: JSON.stringify({ status: 'completed', date: futureDate(-1), time: '16:00', adminNote: 'Venu' })
  });
  assert.equal(done.response.status, 200);
  assert.equal(done.payload.appointment.status, 'completed');

  const moveToPast = await request(`/api/admin/appointments/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Cookie: cookie },
    body: JSON.stringify({ status: 'confirmed', date: futureDate(-2), time: '16:00' })
  });
  assert.equal(moveToPast.response.status, 422, 'on ne deplace pas un rendez-vous actif dans le passe');
});

async function loginAsSuperAdmin() {
  return loginAsAdmin('super-mot-de-passe-de-test');
}

async function loginAsAdmin(password = 'mot-de-passe-de-test') {
  const login = await jsonPost('/api/admin/login', { password });
  assert.equal(login.response.status, 200);
  return { Cookie: getCookie(login.response), 'Content-Type': 'application/json; charset=utf-8' };
}

test('une adresse mal formee ne coupe pas le serveur', async () => {
  const reply = await new Promise((resolve, reject) => {
    const socket = net.connect(Number(new URL(baseUrl).port), '127.0.0.1', () => {
      socket.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    });
    let data = '';
    socket.on('data', (chunk) => { data += chunk; });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
  assert.match(reply, /^HTTP\/1\.1 400/);
  assert.equal((await request('/api/health')).response.status, 200);
});

test('l accueil saisit un rendez-vous, l attribue et le retrouve dans l agenda', async () => {
  const date = futureDate(20, 2);
  const body = appointmentBody({ doctor: DOCTOR_ANY, date, time: '09:30', patientPhone: '70 77 77 77', adminNote: 'NOTE-SECRETE' });

  const anonymous = await jsonPost('/api/admin/appointments', body);
  assert.equal(anonymous.response.status, 401);
  assert.equal((await request(`/api/admin/agenda?from=${date}`)).response.status, 401);

  const headers = await loginAsAdmin();
  const created = await jsonPost('/api/admin/appointments', body, headers);
  assert.equal(created.response.status, 201);
  assert.equal(created.payload.appointment.status, 'confirmed');
  const id = created.payload.appointment.id;

  const sameWithPrefix = await jsonPost('/api/appointments', appointmentBody({ date, time: '09:30', patientPhone: '+226 70 77 77 77' }));
  assert.equal(sameWithPrefix.response.status, 409, 'meme numero avec ou sans 226');

  const patch = (payload) => request(`/api/admin/appointments/${id}`, { method: 'PATCH', headers, body: JSON.stringify(payload) });
  assert.equal((await patch({ doctor: 'Dr Inconnu' })).response.status, 422);

  await jsonPost('/api/appointments', appointmentBody({ doctor: DOCTOR_A, date, time: '09:30', patientPhone: '70888888' }));
  assert.equal((await patch({ doctor: DOCTOR_A })).response.status, 409, 'medecin deja pris');
  const assigned = await patch({ doctor: DOCTOR_B });
  assert.equal(assigned.response.status, 200);
  assert.equal(assigned.payload.appointment.doctor, DOCTOR_B);

  const agenda = await request(`/api/admin/agenda?from=${date}&to=${date}`, { headers });
  assert.equal(agenda.payload.appointments.length, 2);
  assert.equal((await request('/api/admin/agenda?from=2026-01-01&to=2026-12-31', { headers })).response.status, 422);

  const whatsapp = readJsonLines(notificationsLogPath).filter((entry) => entry.channel === 'whatsapp' && entry.appointmentId === id);
  assert.ok(whatsapp.length >= 2);
  assert.doesNotMatch(JSON.stringify(whatsapp), /NOTE-SECRETE/);
  assert.equal(whatsapp[0].to, '+22670777777');
});

test('les compteurs ne dependent pas du filtre', async () => {
  const headers = await loginAsAdmin();
  const all = await request('/api/admin/appointments', { headers });
  const filtered = await request('/api/admin/appointments?status=cancelled', { headers });
  assert.equal(filtered.payload.total, 0);
  assert.deepEqual(filtered.payload.counts, all.payload.counts);
  assert.equal(all.payload.counts.total, all.payload.total);
});

test('le mot de passe d exemple est refuse et remplace par un mot de passe temporaire', async () => {
  const port = await getFreePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: rootDir,
    env: { ...process.env, PORT: String(port), ADMIN_PASSWORD: 'change-me', APPOINTMENTS_DB_PATH: path.join(tempDir, 'mdp.db') }
  });
  try {
    const output = await new Promise((resolve, reject) => {
      let text = '';
      child.stdout.on('data', (chunk) => { text += chunk; if (/temporaire.*: \w+/.test(text)) resolve(text); });
      child.on('exit', () => reject(new Error('serveur arrete')));
    });
    const temporary = /temporaire.*: (\w+)/.exec(output)[1];
    const login = (password) => fetch(`http://127.0.0.1:${port}/api/admin/login`, { method: 'POST', body: JSON.stringify({ password }) });
    assert.equal((await login('change-me')).status, 401);
    assert.equal((await login(temporary)).status, 200);
  } finally {
    const closed = new Promise((resolve) => child.once('close', resolve));
    child.kill();
    await closed;
  }
});

test('planning: un medecin absent n est ni propose ni reservable, et les conflits sont signales', async () => {
  const headers = await loginAsSuperAdmin();
  const date = futureDate(30, 3);
  const booked = await jsonPost('/api/appointments', appointmentBody({ doctor: DOCTOR_B, date, time: '15:00', patientPhone: '70123123' }));
  assert.equal(booked.response.status, 201);

  const save = (doctorSchedules) => request('/api/admin/config', { method: 'PATCH', headers, body: JSON.stringify({ doctorSchedules }) });
  assert.equal((await save({ [DOCTOR_B]: { days: { Mercredi: 'le matin' } } })).response.status, 422);

  const saved = await save({ [DOCTOR_B]: { days: { Mercredi: '08:00 - 10:00, 11:00 - 12:00' }, absences: [{ from: futureDate(37, 4), to: '', reason: 'MOTIF-PRIVE' }] } });
  assert.equal(saved.response.status, 200);
  assert.deepEqual(saved.payload.conflicts.map((item) => item.id), [booked.payload.appointment.id]);
  assert.equal(fs.existsSync(path.join(tempDir, 'clinic-config.json')), true, 'reglages a cote de la base');

  const slots = (await request(`/api/availability?date=${date}&doctor=${encodeURIComponent(DOCTOR_B)}`)).payload.slots;
  assert.deepEqual(slots.filter((slot) => slot.available).map((slot) => slot.time), ['08:00', '08:30', '09:00', '09:30', '11:00', '11:30']);
  const absent = (await request(`/api/availability?date=${futureDate(37, 4)}&doctor=${encodeURIComponent(DOCTOR_B)}`)).payload.slots;
  assert.ok(absent.every((slot) => !slot.available));
  assert.equal((await jsonPost('/api/appointments', appointmentBody({ doctor: DOCTOR_B, date, time: '14:00' }))).response.status, 422);
  assert.doesNotMatch(JSON.stringify((await request('/api/config')).payload), /MOTIF-PRIVE|doctorSchedules/);

  // Terminer un rendez-vous tombe pendant une absence reste possible.
  const done = await request(`/api/admin/appointments/${booked.payload.appointment.id}`, { method: 'PATCH', headers, body: JSON.stringify({ status: 'no_show' }) });
  assert.equal(done.response.status, 200);
  await save({});
});

test('le patient deplace puis annule avec son code, et l historique garde la trace', async () => {
  const date = futureDate(40, 1);
  const created = await jsonPost('/api/appointments', appointmentBody({ date, time: '08:00', patientPhone: '70456456' }));
  const { id } = created.payload.appointment;
  const token = created.payload.accessToken;
  await jsonPost('/api/appointments', appointmentBody({ date, time: '08:30', patientPhone: '70456457' }));

  assert.equal((await jsonPost(`/api/appointments/${id}/cancel`, { token: 'faux' })).response.status, 404);
  assert.equal((await jsonPost(`/api/appointments/${id}/reschedule`, { token, date, time: '08:30' })).response.status, 409);
  assert.equal((await jsonPost(`/api/appointments/${id}/reschedule`, { token, date, time: '23:00' })).response.status, 422);

  const headers = await loginAsAdmin();
  await request(`/api/admin/appointments/${id}`, { method: 'PATCH', headers, body: JSON.stringify({ status: 'confirmed' }) });
  await jsonPost(`/api/admin/appointments/${id}/reminder`, {}, headers);
  const moved = await jsonPost(`/api/appointments/${id}/reschedule`, { token, date, time: '09:30' });
  assert.equal(moved.payload.appointment.status, 'pending');
  const found = await request('/api/admin/appointments?q=70456456', { headers });
  assert.equal(found.payload.appointments[0].reminderAt, '');

  assert.equal((await jsonPost(`/api/appointments/${id}/cancel`, { token })).payload.appointment.status, 'cancelled');
  assert.equal((await jsonPost(`/api/appointments/${id}/cancel`, { token })).response.status, 422);

  const history = await request(`/api/admin/appointments/${id}/history`, { headers });
  assert.deepEqual(history.payload.events.map((event) => event.actor), ['Patient', 'Patient', 'Administrateur', 'Administrateur', 'Patient']);
  assert.equal((await request(`/api/admin/appointments/${id}/history`)).response.status, 401);
});

test('comptes: creation, droits, desactivation immediate, mot de passe jamais en clair', async () => {
  const superHeaders = await loginAsSuperAdmin();
  const account = { username: 'awa.accueil', displayName: 'Awa Accueil', password: 'secret-accueil', role: 'admin' };
  assert.equal((await jsonPost('/api/admin/users', account, await loginAsAdmin())).response.status, 403);
  assert.equal((await jsonPost('/api/admin/users', { ...account, password: 'court' }, superHeaders)).response.status, 422);
  const created = await jsonPost('/api/admin/users', account, superHeaders);
  assert.equal(created.response.status, 201);
  assert.equal((await jsonPost('/api/admin/users', account, superHeaders)).response.status, 422);

  assert.equal((await jsonPost('/api/admin/login', { username: 'awa.accueil', password: 'mauvais-mot' })).response.status, 401);
  const login = await jsonPost('/api/admin/login', { username: 'Awa.Accueil', password: 'secret-accueil' });
  assert.equal(login.payload.name, 'Awa Accueil');
  const headers = { Cookie: getCookie(login.response), 'Content-Type': 'application/json; charset=utf-8' };
  assert.equal((await request('/api/admin/users', { headers })).response.status, 403);

  const list = await request('/api/admin/users', { headers: superHeaders });
  assert.doesNotMatch(JSON.stringify(list.payload), /secret-accueil|passwordHash/);
  await request(`/api/admin/users/${created.payload.user.id}`, { method: 'PATCH', headers: superHeaders, body: JSON.stringify({ active: false }) });
  assert.equal((await request('/api/admin/appointments', { headers })).response.status, 401);
  assert.equal((await jsonPost('/api/admin/login', { username: 'awa.accueil', password: 'secret-accueil' })).response.status, 401);
});

test('l export neutralise les formules et les statistiques calculent les absences', async () => {
  const headers = await loginAsAdmin();
  await jsonPost('/api/appointments', appointmentBody({ date: futureDate(45, 2), time: '08:00', patientName: '=HYPERLINK("x")', patientPhone: '70999111' }));
  const csv = (await request('/api/admin/export', { headers })).payload;
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"ID";"Statut"/);
  const stats = (await request('/api/admin/stats', { headers })).payload;
  const { completed, no_show: noShow } = stats.byStatus;
  assert.equal(stats.noShowRate, Math.round((noShow / (completed + noShow)) * 100));
});
