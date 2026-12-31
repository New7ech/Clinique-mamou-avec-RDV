// Administration: rappels, planning des médecins, comptes des employés et statistiques.
// S'appuie sur window.ClinicAdmin et window.ClinicAgenda.
(function () {
  'use strict';

  var admin = window.ClinicAdmin;
  var calendar = window.ClinicAgenda;
  var byId = admin.byId;
  var escapeHtml = admin.escapeHtml;
  var sanitize = admin.sanitize;
  var JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

  // ── Rappels ──────────────────────────────────────────────────────────────────

  var reminders = [];
  var remindersRequest = 0;

  function renderReminders() {
    var opened = reminders.filter(function (a) { return a.reminderAt; }).length;
    byId('reminders-count').textContent = reminders.length ? opened + ' rappel(s) ouvert(s) sur ' + reminders.length : '';
    byId('reminders-list').innerHTML = reminders.map(function (a) {
      var id = escapeHtml(a.id);
      var link = admin.buildPatientWhatsAppLink(a, 'reminder');
      return '<div class="reminder-row"><div><strong>' + escapeHtml(a.time + ' · ' + a.patientName) + '</strong><br><span class="admin-muted">' +
        escapeHtml(a.patientPhone + ' · ' + a.service + ' · ' + (admin.isUnassignedDoctor(a.doctor) ? 'médecin à attribuer' : a.doctor)) + '</span>' +
        (a.reminderAt ? '<br><span class="log-ok">✓ Message ouvert le ' + escapeHtml(calendar.formatDay(a.reminderAt.slice(0, 10), { day: '2-digit', month: '2-digit' }) + ' à ' + a.reminderAt.slice(11, 16)) + '</span>' : '') + '</div><div>' +
        (a.status === 'pending'
          ? '<span class="badge badge-warning mr-2">Pas encore confirmé</span><button type="button" class="agenda-btn" data-reminder-open="' + id + '">Ouvrir la fiche</button>'
          : link
            ? '<a class="agenda-btn d-inline-flex align-items-center' + (a.reminderAt ? '' : ' primary') + '" target="_blank" rel="noopener" data-reminder-send="' + id + '" href="' + escapeHtml(link) + '">' + (a.reminderAt ? 'Renvoyer' : 'Envoyer le rappel') + '</a>'
            : '<span class="admin-muted">Numéro inutilisable</span>') + '</div></div>';
    }).join('') || '<p class="admin-muted text-center py-4 mb-0">Aucun rendez-vous à rappeler ce jour-là.</p>';
  }

  async function loadReminders() {
    var date = byId('reminders-date').value;
    if (!admin.state.authenticated || !date) return;
    var request = ++remindersRequest;
    try {
      if (!admin.state.publicConfig) await admin.loadPublicConfig();
      var result = await admin.requestJson('/api/admin/agenda?from=' + date, {});
      if (request !== remindersRequest) return;
      reminders = result.appointments.filter(function (a) { return a.status === 'pending' || a.status === 'confirmed'; });
      renderReminders();
    } catch (error) {
      if (request !== remindersRequest || admin.handleSessionError(error)) return;
      byId('reminders-list').innerHTML = '<div class="alert alert-danger">' + escapeHtml(error.message) + '</div>';
    }
  }

  async function markReminder(id) {
    try {
      var result = await admin.requestJson('/api/admin/appointments/' + encodeURIComponent(id) + '/reminder', { method: 'POST' });
      reminders = reminders.map(function (a) { return a.id === id ? result.appointment : a; });
      renderReminders();
    } catch (error) {
      if (!admin.handleSessionError(error)) admin.showFeedback('error', error.message);
    }
  }

  // ── Planning des médecins ────────────────────────────────────────────────────

  var DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];

  function absenceRow(absence) {
    return '<div class="absence-row" data-absence>' +
      '<input type="date" class="form-control" data-from aria-label="Premier jour d\'absence" value="' + escapeHtml(absence.from || '') + '">' +
      '<input type="date" class="form-control" data-to aria-label="Dernier jour d\'absence" value="' + escapeHtml(absence.to || '') + '">' +
      '<input type="text" class="form-control" data-reason aria-label="Motif" placeholder="Motif (interne)" maxlength="100" value="' + escapeHtml(absence.reason || '') + '">' +
      '<button type="button" class="agenda-btn" data-remove-absence>Retirer</button></div>';
  }

  function renderSchedules(config) {
    var schedules = config.doctorSchedules || {};
    byId('schedules-editor').innerHTML = (config.doctors || []).filter(function (d) { return !admin.isUnassignedDoctor(d); }).map(function (doctor) {
      var schedule = schedules[doctor] || { days: {}, absences: [] };
      var custom = schedules[doctor] ? 'planning particulier' : 'horaires de la clinique';
      return '<details data-schedule="' + escapeHtml(doctor) + '"><summary>' + escapeHtml(doctor) + ' <span class="admin-muted font-weight-normal">· ' + custom + '</span></summary>' +
        '<div class="row mt-3">' + DAYS.map(function (day) {
          return '<div class="col-lg-6 form-group"><label>' + day + '<input type="text" class="form-control" data-day="' + day + '" value="' + escapeHtml((schedule.days || {})[day] || '') +
            '" placeholder="' + escapeHtml('Clinique : ' + ((config.hours || {})[day] || 'fermé')) + '"></label></div>';
        }).join('') + '</div><strong class="d-block mb-2">Congés et absences</strong><div data-absences>' +
        (schedule.absences || []).map(absenceRow).join('') + '</div><button type="button" class="agenda-btn" data-add-absence>+ Ajouter une absence</button></details>';
    }).join('');
  }

  function readSchedules() {
    var schedules = {};
    document.querySelectorAll('[data-schedule]').forEach(function (block) {
      var days = {};
      block.querySelectorAll('[data-day]').forEach(function (input) {
        if (sanitize(input.value)) days[input.getAttribute('data-day')] = sanitize(input.value);
      });
      var absences = Array.from(block.querySelectorAll('[data-absence]')).map(function (row) {
        return { from: row.querySelector('[data-from]').value, to: row.querySelector('[data-to]').value, reason: sanitize(row.querySelector('[data-reason]').value) };
      }).filter(function (a) { return a.from || a.to || a.reason; });
      schedules[block.getAttribute('data-schedule')] = { days: days, absences: absences };
    });
    return schedules;
  }

  // ── Comptes des employés ─────────────────────────────────────────────────────

  async function loadUsers() {
    if (admin.state.role !== 'super_admin') return;
    try {
      var result = await admin.requestJson('/api/admin/users', {});
      byId('users-list').innerHTML = result.users.length
        ? '<table class="table mb-0"><thead><tr><th>Nom</th><th>Identifiant</th><th>Rôle</th><th>État</th><th>Actions</th></tr></thead><tbody>' + result.users.map(function (u) {
          return '<tr data-user="' + u.id + '"><td>' + escapeHtml(u.displayName) + '</td><td>' + escapeHtml(u.username) + '</td><td>' + (u.role === 'super_admin' ? 'Super Admin' : 'Accueil') + '</td><td>' +
            (u.active ? 'Actif' : 'Désactivé') + '</td><td><div class="d-flex flex-wrap" style="gap:8px;"><button type="button" class="agenda-btn" data-user-toggle="' + (u.active ? '0' : '1') + '">' + (u.active ? 'Désactiver' : 'Réactiver') + '</button>' +
            '<input type="password" class="form-control" style="width:190px;height:40px;" placeholder="Nouveau mot de passe" aria-label="Nouveau mot de passe pour ' + escapeHtml(u.displayName) + '" autocomplete="new-password">' +
            '<button type="button" class="agenda-btn" data-user-password>Changer</button></div></td></tr>';
        }).join('') + '</tbody></table>'
        : '<p class="admin-muted mb-0">Aucun compte pour le moment. Le mot de passe général reste utilisable.</p>';
    } catch (error) {
      if (!admin.handleSessionError(error)) admin.showPanelFeedback('users', 'error', error.message);
    }
  }

  async function saveUser(path, method, body, message) {
    try {
      await admin.requestJson('/api/admin/users' + path, { method: method, headers: JSON_HEADERS, body: JSON.stringify(body) });
      admin.showPanelFeedback('users', 'success', message);
      await loadUsers();
      return true;
    } catch (error) {
      if (!admin.handleSessionError(error)) admin.showPanelFeedback('users', 'error', error.message);
      return false;
    }
  }

  // ── Statistiques ─────────────────────────────────────────────────────────────

  function bars(title, values, keys) {
    var names = keys || Object.keys(values).sort(function (a, b) { return values[b] - values[a]; });
    names = names.filter(function (name) { return values[name]; });
    var max = Math.max.apply(null, names.map(function (name) { return values[name]; }).concat(1));
    return '<div class="col-lg-6 mb-4"><h6 class="font-weight-bold mb-3">' + title + '</h6>' + (names.map(function (name) {
      return '<div class="stat-bar"><span>' + escapeHtml(name.charAt(0).toUpperCase() + name.slice(1)) + '</span><span><i style="width:' + (values[name] / max) * 100 + '%"></i></span><b>' + values[name] + '</b></div>';
    }).join('') || '<p class="admin-muted">Aucune donnée</p>') + '</div>';
  }

  function tile(label, value) {
    return '<div class="col-md-3 col-6 mb-3"><div class="border rounded p-3 text-center h-100"><p class="admin-muted mb-1">' + label + '</p><h3 class="mb-0">' + value + '</h3></div></div>';
  }

  async function loadStats() {
    var period = byId('stats-period').value;
    var today = calendar.today();
    var query = '';
    if (period === 'month') {
      var next = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
      query = '?from=' + today.slice(0, 7) + '-01&to=' + next;
    } else if (period !== 'all') {
      query = '?from=' + calendar.addDays(today, -Number(period)) + '&to=' + today;
    }
    byId('stats-panel').style.display = 'block';
    try {
      var r = await admin.requestJson('/api/admin/stats' + query, {});
      byId('stats-content').innerHTML = '<div class="row mb-3">' + tile('Rendez-vous', r.total) + tile('Terminés', r.byStatus.completed) +
        tile('Taux d\'absence', r.noShowRate === null ? '–' : r.noShowRate + ' %') + tile('Annulés', r.byStatus.cancelled) + '</div><div class="row">' +
        bars('Par médecin', r.byDoctor) + bars('Par service', r.byService) + bars('Heures les plus demandées', r.byHour, Object.keys(r.byHour).sort()) +
        bars('Par jour', r.byWeekday, DAYS.map(function (d) { return d.toLowerCase(); })) + bars('Origine', r.bySource) + '</div>';
    } catch (error) {
      if (!admin.handleSessionError(error)) byId('stats-content').innerHTML = '<p class="text-danger">' + escapeHtml(error.message) + '</p>';
    }
  }

  // ── Événements ───────────────────────────────────────────────────────────────

  document.addEventListener('DOMContentLoaded', function () {
    byId('reminders-date').value = calendar.addDays(calendar.today(), 1);
    byId('reminders-date').addEventListener('change', loadReminders);
    window.$('#tab-reminders-link').on('shown.bs.tab', loadReminders);
    document.addEventListener('clinic:appointments', loadReminders);
    byId('reminders-list').addEventListener('click', function (event) {
      var send = event.target.closest('[data-reminder-send]');
      if (send) { markReminder(send.getAttribute('data-reminder-send')); return; }
      var open = event.target.closest('[data-reminder-open]');
      if (open) calendar.openModal(reminders.find(function (a) { return a.id === open.getAttribute('data-reminder-open'); }));
    });

    document.addEventListener('clinic:settings', function (event) { renderSchedules(event.detail); });
    byId('schedules-editor').addEventListener('click', function (event) {
      if (event.target.closest('[data-add-absence]')) {
        event.target.closest('[data-schedule]').querySelector('[data-absences]').insertAdjacentHTML('beforeend', absenceRow({}));
      } else if (event.target.closest('[data-remove-absence]')) {
        event.target.closest('[data-absence]').remove();
      }
    });

    window.$('#tab-settings-link').on('shown.bs.tab', loadUsers);
    byId('user-form').addEventListener('submit', async function (event) {
      event.preventDefault();
      var saved = await saveUser('', 'POST', {
        displayName: sanitize(byId('user-name').value), username: sanitize(byId('user-login').value),
        password: byId('user-password').value, role: byId('user-role').value
      }, 'Compte créé.');
      if (saved) event.target.reset();
    });
    byId('users-list').addEventListener('click', function (event) {
      var row = event.target.closest('[data-user]');
      if (!row) return;
      var path = '/' + row.getAttribute('data-user');
      var toggle = event.target.closest('[data-user-toggle]');
      if (toggle) {
        var active = toggle.getAttribute('data-user-toggle') === '1';
        saveUser(path, 'PATCH', { active: active }, active ? 'Compte réactivé.' : 'Compte désactivé et déconnecté.');
      } else if (event.target.closest('[data-user-password]')) {
        saveUser(path, 'PATCH', { password: row.querySelector('input').value }, 'Mot de passe changé.');
      }
    });

    byId('load-stats-btn').addEventListener('click', loadStats);
    byId('stats-period').addEventListener('change', loadStats);
  });

  window.ClinicExtras = { readSchedules: readSchedules };
})();
