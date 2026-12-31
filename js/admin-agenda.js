// Agenda de l'administration (vues jour et semaine) et fiche de rendez-vous:
// saisie par l'accueil et modification. S'appuie sur window.ClinicAdmin.
(function () {
  'use strict';

  var admin = window.ClinicAdmin;
  var byId = admin.byId;
  var escapeHtml = admin.escapeHtml;
  var sanitize = admin.sanitize;
  var SLOT_MINUTES = 30;
  var DAY_NAMES = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];

  var agenda = { view: 'day', date: '', doctor: '', appointments: [], unavailable: {}, request: 0, loaded: false };
  // Rendez-vous ouvert dans la fiche; null = création.
  var editing = null;
  var timesRequest = 0;

  // ── Dates (heure du Burkina Faso = UTC) ──────────────────────────────────────

  function today() { return new Date().toISOString().slice(0, 10); }

  function parseDate(value) { return new Date(value + 'T00:00:00Z'); }

  function addDays(value, days) {
    var date = parseDate(value);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function mondayOf(value) { return addDays(value, -((parseDate(value).getUTCDay() + 6) % 7)); }

  function formatDay(value, options) {
    return parseDate(value).toLocaleDateString('fr-FR', Object.assign({ timeZone: 'UTC' }, options));
  }

  function toMinutes(time) {
    var parts = String(time).split(':');
    return Number(parts[0]) * 60 + Number(parts[1] || 0);
  }

  function toTime(minutes) {
    return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
  }

  function floorSlot(minutes) { return Math.floor(minutes / SLOT_MINUTES) * SLOT_MINUTES; }

  // "07:00 - 20:00" ou "7h - 20h"; null si le jour est fermé.
  function openingRange(dateValue) {
    var hours = (admin.state.publicConfig && admin.state.publicConfig.hours) || {};
    var text = sanitize(hours[DAY_NAMES[parseDate(dateValue).getUTCDay()]]);
    var times = /ferm/i.test(text) ? [] : text.match(/\d{1,2}\s*[:hH]\s*(?:\d{2})?/g) || [];
    if (times.length < 2) return null;
    var range = times.slice(0, 2).map(function (t) { return toMinutes(t.replace(/\s/g, '').replace(/[hH]/, ':')); });
    return range[1] > range[0] ? { open: range[0], close: range[1] } : null;
  }

  // ── Grille ───────────────────────────────────────────────────────────────────

  function configuredDoctors() { return (admin.state.publicConfig && admin.state.publicConfig.doctors) || []; }

  function visibleAppointments() {
    var showCancelled = byId('agenda-show-cancelled').checked;
    return agenda.appointments.filter(function (a) {
      return (showCancelled || a.status !== 'cancelled') && (!agenda.doctor || a.doctor === agenda.doctor);
    });
  }

  function period() {
    if (agenda.view === 'day') return { from: agenda.date, to: agenda.date };
    var monday = mondayOf(agenda.date);
    return { from: monday, to: addDays(monday, 6) };
  }

  // Jour: une colonne par médecin. Semaine: une colonne par jour.
  function buildColumns(appointments) {
    if (agenda.view === 'week') {
      var monday = period().from;
      return [0, 1, 2, 3, 4, 5, 6].map(function (offset) {
        var date = addDays(monday, offset);
        return { date: date, doctor: agenda.doctor, label: formatDay(date, { weekday: 'short', day: 'numeric', month: 'short' }), today: date === today() };
      });
    }
    var doctors = agenda.doctor ? [agenda.doctor] : configuredDoctors().slice();
    appointments.forEach(function (a) { if (doctors.indexOf(a.doctor) === -1) doctors.push(a.doctor); });
    return doctors.map(function (doctor) {
      return { date: agenda.date, doctor: doctor, label: admin.isUnassignedDoctor(doctor) ? 'À attribuer' : doctor.replace(/\s*\([^)]*\)\s*$/, '') };
    });
  }

  function renderEvent(appointment) {
    var detail = agenda.view === 'week' && !agenda.doctor
      ? (admin.isUnassignedDoctor(appointment.doctor) ? 'À attribuer' : appointment.doctor.replace(/\s*\([^)]*\)\s*$/, ''))
      : appointment.service;
    return '<button type="button" class="agenda-event ev-' + escapeHtml(appointment.status) + '" data-open-id="' + escapeHtml(appointment.id) + '"' +
      ' title="' + escapeHtml(admin.statusLabel(appointment.status) + ' · ' + appointment.service) + '">' +
      '<strong>' + escapeHtml(appointment.time + ' ' + appointment.patientName) + '</strong>' + escapeHtml(detail) +
      '<span class="sr-only"> ' + escapeHtml(admin.statusLabel(appointment.status)) + '</span></button>';
  }

  function render() {
    var appointments = visibleAppointments();
    var columns = buildColumns(appointments);
    var range = period();
    var ranges = {};
    var min = Infinity;
    var max = -Infinity;

    columns.forEach(function (column) {
      var open = ranges[column.date] = openingRange(column.date);
      if (open) { min = Math.min(min, floorSlot(open.open)); max = Math.max(max, open.close); }
    });
    // Un rendez-vous hors horaires doit rester visible.
    appointments.forEach(function (a) {
      var slot = floorSlot(toMinutes(a.time));
      min = Math.min(min, slot);
      max = Math.max(max, slot + SLOT_MINUTES);
    });

    byId('agenda-title').textContent = agenda.view === 'day'
      ? formatDay(agenda.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      : 'Semaine du ' + formatDay(range.from, { day: 'numeric', month: 'long' }) + ' au ' + formatDay(range.to, { day: 'numeric', month: 'long', year: 'numeric' });
    byId('agenda-date').value = agenda.date;
    document.querySelectorAll('[data-agenda-view]').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-agenda-view') === agenda.view));
    });

    var container = byId('agenda-scroll');
    if (min === Infinity) {
      container.innerHTML = '<p class="admin-muted text-center py-5 mb-0">La clinique est fermée ce jour-là.</p>';
      return;
    }

    var now = new Date();
    var nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
    var showsToday = range.from <= today() && today() <= range.to;
    var maxDate = addDays(today(), Number(admin.state.publicConfig.bookingWindowDays) || 90);
    var html = '<table class="agenda-grid" style="min-width:' + (64 + columns.length * 135) + 'px"><thead><tr><th class="agenda-time" scope="col">Heure</th>' +
      columns.map(function (c) { return '<th scope="col"' + (c.today ? ' class="is-today"' : '') + '>' + escapeHtml(c.label) + '</th>'; }).join('') + '</tr></thead><tbody>';

    for (var slot = min; slot < max; slot += SLOT_MINUTES) {
      var isNow = showsToday && nowMinutes >= slot && nowMinutes < slot + SLOT_MINUTES;
      html += '<tr' + (isNow ? ' class="is-now"' : '') + '><th class="agenda-time" scope="row">' + toTime(slot) + '</th>';
      columns.forEach(function (column) {
        var open = ranges[column.date];
        var isOff = Boolean(agenda.unavailable[column.doctor + '|' + column.date + '|' + toTime(slot)]);
        var isOpen = open && !isOff && slot >= open.open && slot + SLOT_MINUTES <= open.close;
        var events = appointments.filter(function (a) {
          return a.date === column.date && floorSlot(toMinutes(a.time)) === slot && (agenda.view === 'week' || a.doctor === column.doctor);
        });
        // Une colonne partagée par plusieurs médecins accepte toujours un rendez-vous de plus.
        var shared = !column.doctor || admin.isUnassignedDoctor(column.doctor);
        var busy = events.some(function (a) { return a.status === 'pending' || a.status === 'confirmed'; });
        var bookable = isOpen && (shared || !busy) && column.date <= maxDate &&
          (column.date > today() || (column.date === today() && slot + SLOT_MINUTES > nowMinutes));
        html += '<td' + (isOpen ? '' : ' class="is-closed" title="' + (isOff ? 'Ce médecin ne consulte pas' : 'Clinique fermée') + '"') + '>' + events.map(renderEvent).join('') +
          (bookable
            ? '<button type="button" class="agenda-free" data-free-date="' + column.date + '" data-free-time="' + toTime(slot) + '" data-free-doctor="' + escapeHtml(column.doctor || '') +
              '" aria-label="Ajouter un rendez-vous, ' + escapeHtml(column.label) + ' à ' + toTime(slot) + '">+ Ajouter</button>'
            : '') + '</td>';
      });
      html += '</tr>';
    }
    container.innerHTML = html + '</tbody></table>';
  }

  function scrollToNow() {
    var container = byId('agenda-scroll');
    var row = container.querySelector('tr.is-now');
    if (row) container.scrollTop = Math.max(0, row.offsetTop - 120);
  }

  function renderDoctorSelect() {
    var select = byId('agenda-doctor');
    select.innerHTML = '<option value="">Tous les médecins</option>' + configuredDoctors().map(function (d) {
      return '<option value="' + escapeHtml(d) + '">' + escapeHtml(d) + '</option>';
    }).join('');
    select.value = agenda.doctor;
    if (select.value !== agenda.doctor) { agenda.doctor = ''; select.value = ''; }
  }

  async function loadAgenda() {
    if (!admin.state.authenticated) return;
    var request = ++agenda.request;
    var range = period();
    var feedback = byId('agenda-feedback');
    try {
      if (!admin.state.publicConfig) await admin.loadPublicConfig();
      var result = await admin.requestJson('/api/admin/agenda?from=' + range.from + '&to=' + range.to, { headers: { Accept: 'application/json' } });
      if (request !== agenda.request) return;
      feedback.style.display = 'none';
      agenda.appointments = result.appointments || [];
      agenda.unavailable = {};
      (result.unavailable || []).forEach(function (key) { agenda.unavailable[key] = true; });
      renderDoctorSelect();
      render();
    } catch (error) {
      if (request !== agenda.request || admin.handleSessionError(error)) return;
      feedback.textContent = error.message || 'Impossible de charger l\'agenda.';
      feedback.style.display = 'block';
      byId('agenda-scroll').innerHTML = '';
    }
  }

  function goTo(date) {
    if (!date) return;
    agenda.date = date;
    loadAgenda();
  }

  // ── Fiche de rendez-vous ─────────────────────────────────────────────────────

  function modalFeedback(type, message) {
    var box = byId('appointment-modal-feedback');
    box.className = 'alert ' + (type === 'success' ? 'alert-success' : 'alert-danger');
    box.textContent = message || '';
    box.style.display = message ? 'block' : 'none';
  }

  // Propose les heures libres du médecin; garde l'heure actuelle du dossier ouvert.
  async function refreshTimes(preferred) {
    var select = byId('modal-time');
    var date = byId('modal-date').value;
    var doctor = byId('modal-doctor').value;
    var request = ++timesRequest;
    var wanted = preferred || select.value;
    if (!date) { select.innerHTML = '<option value="">Choisissez une date</option>'; return; }

    var slots = [];
    try {
      var result = await admin.requestJson('/api/availability?date=' + encodeURIComponent(date) + '&doctor=' + encodeURIComponent(doctor), {});
      slots = result.slots || [];
    } catch (error) {
      if (request === timesRequest) modalFeedback('error', error.message);
    }
    if (request !== timesRequest) return;

    var now = new Date();
    var nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
    var times = slots.filter(function (slot) {
      // L'accueil peut encore saisir le créneau en cours pour un patient sur place.
      var current = !editing && slot.reason === 'past' && date === today() && toMinutes(slot.time) + SLOT_MINUTES > nowMinutes;
      return slot.available || current;
    }).map(function (slot) { return slot.time; });
    if (editing && date === editing.date && times.indexOf(editing.time) === -1) times.push(editing.time);
    times.sort();
    select.innerHTML = '<option value="">' + (times.length ? 'Choisir une heure' : 'Aucun créneau libre') + '</option>' +
      times.map(function (t) { return '<option>' + escapeHtml(t) + '</option>'; }).join('');
    select.value = times.indexOf(wanted) !== -1 ? wanted : '';
  }

  function syncContact() {
    byId('modal-contact').style.display = editing ? 'block' : 'none';
    if (!editing) return;
    byId('modal-wa-kind').innerHTML = admin.whatsAppKindOptions(editing);
    byId('modal-wa-link').href = admin.buildPatientWhatsAppLink(editing, byId('modal-wa-kind').value);
    byId('modal-tel-link').href = 'tel:' + sanitize(editing.patientPhone).replace(/[^\d+]/g, '');
  }

  // Historique du dossier et autres rendez-vous du même numéro.
  async function loadHistory() {
    var box = byId('modal-history');
    box.innerHTML = '';
    if (!editing) return;
    var id = editing.id;
    try {
      var result = await admin.requestJson('/api/admin/appointments/' + encodeURIComponent(id) + '/history', {});
      if (!editing || editing.id !== id) return;
      var absences = result.others.filter(function (o) { return o.status === 'no_show'; }).length;
      box.innerHTML =
        (result.others.length
          ? '<details class="mb-2"><summary>Autres rendez-vous de ce numéro (' + result.others.length + ')' +
            (absences ? ' <span class="badge badge-danger">' + absences + ' absence' + (absences > 1 ? 's' : '') + '</span>' : '') + '</summary><ul class="mt-2 mb-0 pl-3">' +
            result.others.slice(0, 20).map(function (o) {
              return '<li>' + escapeHtml(formatDay(o.date, { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' à ' + o.time + ' · ' + o.patientName + ' · ' + o.service + ' · ' + admin.statusLabel(o.status)) + '</li>';
            }).join('') + '</ul></details>'
          : '') +
        '<details><summary>Historique (' + result.events.length + ')</summary><ul class="mt-2 mb-0 pl-3">' +
        (result.events.map(function (e) {
          return '<li><strong>' + escapeHtml(formatDay(e.at.slice(0, 10), { day: '2-digit', month: '2-digit' }) + ' ' + e.at.slice(11, 16)) + '</strong> · ' +
            escapeHtml(e.actor + ' · ' + e.action + (e.detail ? ' : ' + e.detail : '')) + '</li>';
        }).join('') || '<li>Aucun événement enregistré.</li>') + '</ul></details>';
    } catch (error) {
      if (!admin.handleSessionError(error)) box.textContent = 'Historique indisponible.';
    }
  }

  function openModal(appointment, defaults) {
    editing = appointment || null;
    var values = appointment || defaults || {};
    var statuses = editing ? ['pending', 'confirmed', 'completed', 'no_show', 'cancelled'] : ['confirmed', 'pending'];
    var config = admin.state.publicConfig || {};
    var unassigned = configuredDoctors().filter(admin.isUnassignedDoctor)[0];

    modalFeedback('', '');
    byId('appointment-modal-title').textContent = editing ? editing.patientName : 'Nouveau rendez-vous';
    byId('modal-patient-summary').innerHTML = editing
      ? '<strong>' + escapeHtml(editing.service) + '</strong> · ' + escapeHtml(editing.patientPhone) + (editing.patientEmail ? ' · ' + escapeHtml(editing.patientEmail) : '') +
        '<div class="admin-muted">' + escapeHtml(editing.id) + (editing.source === 'accueil' ? ' · saisi par l\'accueil' : ' · pris sur le site') + '</div>' +
        (editing.notes ? '<div class="mt-2">Message du patient : ' + escapeHtml(editing.notes) + '</div>' : '')
      : '<span class="admin-muted">Pour un patient au téléphone ou présent à l\'accueil.</span>';
    document.querySelectorAll('[data-create-only]').forEach(function (el) { el.style.display = editing ? 'none' : ''; });
    byId('modal-name').value = '';
    byId('modal-phone').value = '';
    byId('modal-service').innerHTML = '<option value="">Choisir un service</option>' + (config.services || []).map(function (s) { return '<option>' + escapeHtml(s) + '</option>'; }).join('');
    byId('modal-doctor').innerHTML = admin.doctorOptions(values.doctor || unassigned || '');
    byId('modal-date').value = values.date || today();
    byId('modal-date').min = editing ? '' : today();
    byId('modal-status').innerHTML = statuses.map(function (s) { return '<option value="' + s + '">' + admin.statusLabel(s) + '</option>'; }).join('');
    byId('modal-status').value = values.status || 'confirmed';
    byId('modal-note').value = values.adminNote || '';
    byId('modal-submit').textContent = editing ? 'Enregistrer' : 'Créer le rendez-vous';
    byId('modal-time').innerHTML = '';
    refreshTimes(values.time);
    syncContact();
    loadHistory();
    window.$('#appointment-modal').modal('show');
  }

  function readModal() {
    return {
      doctor: byId('modal-doctor').value,
      date: byId('modal-date').value,
      time: byId('modal-time').value,
      status: byId('modal-status').value,
      adminNote: sanitize(byId('modal-note').value)
    };
  }

  function modalIsDirty() {
    var values = readModal();
    return Object.keys(values).some(function (key) { return values[key] !== sanitize(editing[key]); });
  }

  async function submitModal(event) {
    event.preventDefault();
    var payload = readModal();
    if (!editing) {
      payload.patientName = sanitize(byId('modal-name').value);
      payload.patientPhone = sanitize(byId('modal-phone').value);
      payload.service = byId('modal-service').value;
      if (!payload.patientName || !payload.patientPhone || !payload.service) {
        modalFeedback('error', 'Renseignez le nom, le téléphone et le service.');
        return;
      }
    }
    if (!payload.date || !payload.time) { modalFeedback('error', 'Choisissez une date et une heure.'); return; }

    var button = byId('modal-submit');
    button.disabled = true;
    try {
      var message = 'Modifications enregistrées.';
      if (editing) {
        editing = await admin.updateAppointment(editing, payload);
      } else {
        var result = await admin.requestJson('/api/admin/appointments', {
          method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(payload)
        });
        // La fiche reste ouverte pour envoyer la confirmation au patient.
        openModal(Object.assign({}, result.appointment, { adminNote: payload.adminNote, source: 'accueil' }));
        message = 'Rendez-vous créé. Vous pouvez envoyer le message au patient.';
      }
      syncContact();
      loadHistory();
      modalFeedback('success', message);
      document.dispatchEvent(new CustomEvent('clinic:appointments'));
      await Promise.all([admin.loadAppointments(), agenda.loaded ? loadAgenda() : null]);
    } catch (error) {
      if (admin.handleSessionError(error)) { window.$('#appointment-modal').modal('hide'); return; }
      modalFeedback('error', error.message || 'L\'enregistrement a échoué.');
    } finally {
      button.disabled = false;
    }
  }

  // ── Événements ───────────────────────────────────────────────────────────────

  document.addEventListener('DOMContentLoaded', function () {
    agenda.date = today();

    window.$('#tab-agenda-link').on('shown.bs.tab', async function () {
      var first = !agenda.loaded;
      agenda.loaded = true;
      await loadAgenda();
      if (first) scrollToNow();
    });
    byId('agenda-prev').addEventListener('click', function () { goTo(addDays(agenda.date, agenda.view === 'day' ? -1 : -7)); });
    byId('agenda-next').addEventListener('click', function () { goTo(addDays(agenda.date, agenda.view === 'day' ? 1 : 7)); });
    byId('agenda-today').addEventListener('click', function () { goTo(today()); });
    byId('agenda-date').addEventListener('change', function (event) { goTo(event.target.value); });
    byId('agenda-doctor').addEventListener('change', function (event) { agenda.doctor = event.target.value; render(); });
    byId('agenda-show-cancelled').addEventListener('change', render);
    document.querySelectorAll('[data-agenda-view]').forEach(function (button) {
      button.addEventListener('click', function () { agenda.view = button.getAttribute('data-agenda-view'); loadAgenda(); });
    });

    byId('agenda-scroll').addEventListener('click', function (event) {
      var open = event.target.closest('[data-open-id]');
      if (open) {
        openModal(agenda.appointments.find(function (a) { return a.id === open.getAttribute('data-open-id'); }));
        return;
      }
      var free = event.target.closest('[data-free-date]');
      if (free) openModal(null, { date: free.getAttribute('data-free-date'), time: free.getAttribute('data-free-time'), doctor: free.getAttribute('data-free-doctor') });
    });

    document.querySelectorAll('[data-new-appointment]').forEach(function (button) {
      button.addEventListener('click', function () {
        var inAgenda = byId('tab-agenda').classList.contains('active');
        openModal(null, { date: inAgenda && agenda.date >= today() ? agenda.date : today(), doctor: inAgenda ? agenda.doctor : '' });
      });
    });

    byId('modal-date').addEventListener('change', function () { refreshTimes(); });
    byId('modal-doctor').addEventListener('change', function () { refreshTimes(); });
    byId('modal-wa-kind').addEventListener('change', function (event) {
      byId('modal-wa-link').href = admin.buildPatientWhatsAppLink(editing, event.target.value);
    });
    byId('modal-wa-link').addEventListener('click', function (event) {
      if (!modalIsDirty()) return;
      event.preventDefault();
      modalFeedback('error', 'Enregistrez d\'abord vos modifications, puis envoyez le message WhatsApp.');
    });
    byId('appointment-modal-form').addEventListener('submit', submitModal);
  });

  window.ClinicAgenda = { openModal: openModal, today: today, addDays: addDays, formatDay: formatDay };
})();
