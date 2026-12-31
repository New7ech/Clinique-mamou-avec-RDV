(function () {
  'use strict';

  var API_APPOINTMENTS = '/api/admin/appointments';
  var API_SESSION = '/api/admin/session';
  var API_LOGIN = '/api/admin/login';
  var API_LOGOUT = '/api/admin/logout';
  var API_CONFIG = '/api/admin/config';
  var API_BACKUP = '/api/admin/backup';
  var API_LOGS = '/api/admin/logs';
  var API_STATS = '/api/admin/stats';

  var state = {
    appointments: [],
    total: 0,
    page: 1,
    pages: 1,
    limit: 50,
    filters: { status: 'all', doctor: '', date: '' },
    authenticated: false,
    role: null,
    clinicConfig: null,
    publicConfig: null,
    counts: null,
    doctors: [],
    moved: {}
  };

  function byId(id) { return document.getElementById(id); }

  function sanitize(value) { return String(value || '').trim(); }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // Numéro au format international: un numéro local à 8 chiffres reçoit l'indicatif 226.
  function toInternationalPhoneDigits(value) {
    var digits = sanitize(value).replace(/[^\d]/g, '').replace(/^00/, '');
    return digits.length === 8 ? '226' + digits : digits;
  }

  var WHATSAPP_KINDS = {
    contact: 'Demander de rappeler',
    confirmed: 'Confirmer',
    moved: 'Prévenir du déplacement',
    cancelled: 'Prévenir de l\'annulation',
    reminder: 'Rappeler le rendez-vous'
  };

  // Message proposé d'office selon la situation du rendez-vous.
  function defaultWhatsAppKind(appointment) {
    if (appointment.status === 'cancelled') return 'cancelled';
    if (appointment.status !== 'confirmed') return 'contact';
    return state.moved[appointment.id] ? 'moved' : 'confirmed';
  }

  function clinicValue(key, fallback) {
    var clinic = (state.publicConfig && state.publicConfig.clinic) || {};
    return sanitize(clinic[key]) || fallback;
  }

  // La note interne n'est jamais reprise dans ces messages.
  function buildPatientWhatsAppMessage(appointment, kind) {
    var clinic = clinicValue('name', 'la clinique');
    var phone = clinicValue('phone', '');
    var slot = formatPlainDateTime(appointment.date, appointment.time);
    var intro = {
      contact: clinic + ' souhaite vous joindre au sujet de votre demande de rendez-vous. Merci de nous rappeler dès que possible.',
      confirmed: 'Votre rendez-vous à ' + clinic + ' est confirmé.',
      moved: 'Votre rendez-vous à ' + clinic + ' a été déplacé. Voici le nouveau créneau.',
      cancelled: 'Votre rendez-vous à ' + clinic + ' est annulé. Contactez-nous pour choisir une autre date.',
      reminder: 'Nous vous rappelons votre rendez-vous à ' + clinic + '.'
    }[kind];
    var lines = ['Bonjour ' + sanitize(appointment.patientName) + ',', intro, ''];
    lines.push((kind === 'cancelled' ? 'Créneau annulé : ' : 'Date : ') + slot);
    if (!isUnassignedDoctor(appointment.doctor)) lines.push('Médecin : ' + appointment.doctor.replace(/\s*\([^)]*\)\s*$/, ''));
    lines.push('Service : ' + sanitize(appointment.service));
    if (kind !== 'cancelled' && kind !== 'contact' && clinicValue('address', '')) lines.push('Adresse : ' + clinicValue('address', ''));
    lines.push('Numéro : ' + sanitize(appointment.id));
    if (kind === 'confirmed' || kind === 'moved' || kind === 'reminder') {
      lines.push('', 'En cas d\'empêchement, merci de nous prévenir' + (phone ? ' au ' + phone : '') + '.');
    } else if (phone) {
      lines.push('', 'Téléphone : ' + phone);
    }
    return lines.join('\n');
  }

  function buildPatientWhatsAppLink(appointment, kind) {
    var digits = toInternationalPhoneDigits(appointment && appointment.patientPhone);
    if (!digits) return '';
    return 'https://wa.me/' + digits + '?text=' + encodeURIComponent(buildPatientWhatsAppMessage(appointment, kind || defaultWhatsAppKind(appointment)));
  }

  function whatsAppKindOptions(appointment) {
    var selected = defaultWhatsAppKind(appointment);
    return Object.keys(WHATSAPP_KINDS).map(function (kind) {
      return '<option value="' + kind + '"' + (kind === selected ? ' selected' : '') + '>' + escapeHtml(WHATSAPP_KINDS[kind]) + '</option>';
    }).join('');
  }

  function isUnassignedDoctor(doctor) {
    return !sanitize(doctor) || /^autre|non sp[ée]cifi[ée]/i.test(sanitize(doctor));
  }

  // Médecins de la configuration, plus celui du dossier s'il a quitté la liste.
  function doctorOptions(current) {
    var doctors = ((state.publicConfig && state.publicConfig.doctors) || []).slice();
    if (current && doctors.indexOf(current) === -1) doctors.unshift(current);
    return doctors.map(function (d) {
      return '<option value="' + escapeHtml(d) + '"' + (d === current ? ' selected' : '') + '>' + escapeHtml(d) + '</option>';
    }).join('');
  }

  function buildPatientMailLink(appointment) {
    var email = sanitize(appointment && appointment.patientEmail);
    if (!email) return '';
    var subject = 'Rendez-vous ' + sanitize(appointment.id) + ' - Clinique Médicale Mamou';
    var body = [
      'Bonjour ' + (sanitize(appointment.patientName) || ''),
      '',
      'La clinique souhaite vous joindre au sujet de votre rendez-vous.',
      'Numéro: ' + sanitize(appointment.id),
      'Créneau: ' + formatDateTime(appointment.date, appointment.time)
    ].join('\n');
    return 'mailto:' + email + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  }

  function canDeleteAppointment(status) {
    return status === 'completed' || status === 'cancelled';
  }

  // ── Feedback messages ────────────────────────────────────────────────────────

  function showFeedback(type, message) {
    var box = byId('admin-feedback');
    if (!box) return;
    box.className = 'alert ' + (type === 'success' ? 'alert-success' : 'alert-danger');
    box.textContent = message;
    box.style.display = 'block';
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function clearFeedback() {
    var box = byId('admin-feedback');
    if (!box) return;
    box.textContent = '';
    box.style.display = 'none';
    box.className = 'alert';
  }

  function showAuthFeedback(type, message) {
    var box = byId('admin-auth-feedback');
    if (!box) return;
    box.className = 'alert ' + (type === 'success' ? 'alert-success' : 'alert-danger');
    box.textContent = message;
    box.style.display = 'block';
  }

  function clearAuthFeedback() {
    var box = byId('admin-auth-feedback');
    if (!box) return;
    box.textContent = '';
    box.style.display = 'none';
    box.className = 'alert';
  }

  function showPanelFeedback(panelId, type, message) {
    var box = byId(panelId + '-feedback');
    if (!box) return;
    box.className = 'alert ' + (type === 'success' ? 'alert-success' : 'alert-danger');
    box.textContent = message;
    box.style.display = 'block';
  }

  function clearPanelFeedback(panelId) {
    var box = byId(panelId + '-feedback');
    if (!box) return;
    box.textContent = '';
    box.style.display = 'none';
    box.className = 'alert';
  }

  // ── Auth state ───────────────────────────────────────────────────────────────

  function setAuthState(authenticated, role) {
    state.authenticated = authenticated;
    state.role = authenticated ? (role || 'admin') : null;

    var authCard = byId('admin-auth-card');
    var dashboard = byId('admin-dashboard');
    var logoutButton = byId('admin-logout');
    var passwordField = byId('admin-password');
    var roleBadge = byId('admin-role-badge');
    var settingsTabLi = byId('tab-settings-li');
    var settingsPanel = byId('tab-settings');

    if (authCard) authCard.style.display = authenticated ? 'none' : 'block';
    if (dashboard) dashboard.style.display = authenticated ? 'block' : 'none';
    if (logoutButton) logoutButton.style.display = authenticated ? 'inline-flex' : 'none';

    // Role badge
    if (roleBadge) {
      if (authenticated) {
        var isSuperAdmin = state.role === 'super_admin';
        roleBadge.textContent = isSuperAdmin ? 'Super Admin' : 'Administrateur';
        roleBadge.className = 'badge ' + (isSuperAdmin ? 'badge-warning' : 'badge-info') + ' ml-2';
        roleBadge.style.display = 'inline-block';
      } else {
        roleBadge.style.display = 'none';
      }
    }

    // Masquer l'onglet Paramètres pour les admins simples
    if (settingsTabLi) {
      settingsTabLi.style.display = (authenticated && state.role === 'super_admin') ? '' : 'none';
    }
    // Afficher un message de restriction dans le panneau Paramètres si accès direct
    if (settingsPanel) {
      var restricted = byId('settings-restricted-msg');
      if (authenticated && state.role !== 'super_admin') {
        if (!restricted) {
          var msg = document.createElement('div');
          msg.id = 'settings-restricted-msg';
          msg.className = 'alert alert-warning mt-3';
          msg.innerHTML = '<i class="icofont-lock mr-2"></i><strong>Accès refusé.</strong> Seuls les super administrateurs peuvent modifier les paramètres du site.';
          settingsPanel.insertBefore(msg, settingsPanel.firstChild);
        }
      } else if (restricted) {
        restricted.remove();
      }
    }

    if (!authenticated) {
      state.appointments = [];
      state.role = null;
      if (passwordField) passwordField.value = '';
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────

  function statusLabel(status) {
    var labels = { pending: 'En attente', confirmed: 'Confirmé', completed: 'Terminé', cancelled: 'Annulé' };
    return labels[status] || status || 'Inconnu';
  }

  function formatDateTime(dateValue, timeValue) {
    if (!dateValue) return 'Créneau non défini';
    var date = new Date(dateValue + 'T' + (timeValue || '00:00'));
    if (Number.isNaN(date.getTime())) return escapeHtml(dateValue + ' ' + (timeValue || ''));
    return escapeHtml(date.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' })) +
      ' à ' + escapeHtml(timeValue || '');
  }

  // Même format, en texte brut et avec le jour, pour les messages envoyés au patient.
  function formatPlainDateTime(dateValue, timeValue) {
    var date = new Date(dateValue + 'T00:00:00Z');
    if (Number.isNaN(date.getTime())) return sanitize(dateValue + ' ' + (timeValue || ''));
    return date.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) +
      ' à ' + sanitize(timeValue);
  }

  // ── API ──────────────────────────────────────────────────────────────────────

  async function requestJson(url, options) {
    var response;
    var requestOptions = Object.assign({ credentials: 'same-origin' }, options || {});
    try {
      response = await window.fetch(url, requestOptions);
    } catch (error) {
      throw new Error(
        window.location.protocol === 'file:'
          ? 'Démarrez le serveur avec "node server.js" puis ouvrez via http://127.0.0.1:3000/admin-rendezvous.html.'
          : 'Impossible de joindre le serveur.'
      );
    }
    var payload = {};
    var text = await response.text();
    try { payload = text ? JSON.parse(text) : {}; }
    catch (error) { payload = text ? { error: text } : {}; }
    if (!response.ok) {
      var requestError = new Error(payload.error || 'Erreur serveur.');
      requestError.status = response.status;
      requestError.code = payload.code || '';
      throw requestError;
    }
    return payload;
  }

  // ── Appointments tab ─────────────────────────────────────────────────────────

  // Compteurs de toute la clinique: ils ne dépendent ni des filtres ni de la page.
  function updateStats() {
    var counts = state.counts || {};
    ['total', 'pending', 'confirmed', 'completed', 'cancelled'].forEach(function (key) {
      byId('stat-' + key).textContent = String(counts[key] || 0);
    });
  }

  function resetDashboardNumbers() {
    ['stat-total', 'stat-pending', 'stat-confirmed', 'stat-completed', 'stat-cancelled'].forEach(function (id) {
      var el = byId(id); if (el) el.textContent = '0';
    });
    byId('appointments-count').textContent = '0 rendez-vous';
    byId('appointments-table-body').innerHTML =
      '<tr><td colspan="5" class="text-center admin-muted">Connectez-vous pour charger les rendez-vous.</td></tr>';
    var pb = byId('pagination-bar');
    if (pb) pb.style.display = 'none';
  }

  function updateDoctorFilter() {
    var select = byId('doctor-filter');
    var currentValue = state.filters.doctor;
    var doctors = {};
    ((state.publicConfig && state.publicConfig.doctors) || []).concat(state.doctors).forEach(function (doc) {
      if (sanitize(doc)) doctors[sanitize(doc)] = true;
    });
    var options = ['<option value="">Tous les médecins</option>'];
    Object.keys(doctors).sort().forEach(function (d) {
      options.push('<option value="' + escapeHtml(d) + '"' + (d === currentValue ? ' selected' : '') + '>' + escapeHtml(d) + '</option>');
    });
    select.innerHTML = options.join('');
    select.value = currentValue;
    state.filters.doctor = sanitize(select.value);
  }

  function renderPagination() {
    var bar = byId('pagination-bar');
    if (!bar) return;
    if (state.pages <= 1) { bar.style.display = 'none'; return; }
    bar.style.display = 'flex';
    var info = byId('page-info');
    if (info) info.textContent = 'Page ' + state.page + ' / ' + state.pages + ' (' + state.total + ' au total)';
    var prev = byId('page-prev');
    var next = byId('page-next');
    if (prev) prev.disabled = state.page <= 1;
    if (next) next.disabled = state.page >= state.pages;
  }

  function renderTable() {
    var body = byId('appointments-table-body');
    byId('appointments-count').textContent = state.total + ' rendez-vous';

    if (!state.appointments.length) {
      body.innerHTML = '<tr><td colspan="5" class="text-center admin-muted">Aucun rendez-vous pour ce filtre.</td></tr>';
      return;
    }

    var rows = state.appointments.map(function (appointment) {
      var mailLink = buildPatientMailLink(appointment);
      var whatsappLink = buildPatientWhatsAppLink(appointment);
      var deletable = canDeleteAppointment(appointment.status);
      var id = escapeHtml(appointment.id);

      return '<tr data-appointment-id="' + id + '">' +
        '<td><strong>' + id + '</strong><br><span class="admin-muted">' + escapeHtml(appointment.service) + '</span>' +
        '<div class="form-group mt-2 mb-0"><label class="admin-muted mb-1">Médecin' + (isUnassignedDoctor(appointment.doctor) ? ' <span class="badge badge-warning">À attribuer</span>' : '') + '</label>' +
        '<select class="form-control form-control-sm" data-field="doctor">' + doctorOptions(appointment.doctor) + '</select></div>' +
        (appointment.source === 'accueil' ? '<div class="admin-muted mt-1">Saisi par l\'accueil</div>' : '') + '</td>' +
        '<td><strong>' + escapeHtml(appointment.patientName) + '</strong><br>' +
        '<a href="tel:' + escapeHtml(appointment.patientPhone) + '">' + escapeHtml(appointment.patientPhone) + '</a><br>' +
        (appointment.patientEmail
          ? '<a href="' + escapeHtml(mailLink) + '">' + escapeHtml(appointment.patientEmail) + '</a><br>'
          : '<span class="admin-muted">Email non renseigné</span><br>') +
        '<span class="admin-muted">' + escapeHtml(appointment.notes || 'Aucun message') + '</span></td>' +
        '<td>' +
        '<div class="form-group mb-2"><label class="admin-muted mb-1">Date</label>' +
        '<input type="date" class="form-control form-control-sm" data-field="date" value="' + escapeHtml(appointment.date || '') + '"></div>' +
        '<div class="form-group mb-0"><label class="admin-muted mb-1">Heure</label>' +
        '<input type="time" class="form-control form-control-sm" data-field="time" value="' + escapeHtml(appointment.time || '') + '"></div>' +
        '<div class="admin-muted mt-2">Actuel: ' + formatDateTime(appointment.date, appointment.time) + '</div></td>' +
        '<td>' +
        '<div class="form-group mb-2"><label class="admin-muted mb-1">Statut</label>' +
        '<select class="form-control form-control-sm" data-field="status">' +
        ['pending', 'confirmed', 'completed', 'cancelled'].map(function (s) {
          return '<option value="' + s + '"' + (appointment.status === s ? ' selected' : '') + '>' + statusLabel(s) + '</option>';
        }).join('') + '</select></div>' +
        '<div class="form-group mb-0"><label class="admin-muted mb-1">Note interne</label>' +
        '<textarea class="form-control form-control-sm" data-field="adminNote">' + escapeHtml(appointment.adminNote || '') + '</textarea></div>' +
        '<div class="admin-muted mt-2">Statut: ' + escapeHtml(statusLabel(appointment.status)) + '</div></td>' +
        '<td>' +
        '<button class="btn btn-sm btn-main btn-round-full mb-2" type="button" data-save-id="' + id + '">Enregistrer</button><br>' +
        '<a class="btn btn-sm btn-outline-secondary mt-1" href="tel:' + escapeHtml(appointment.patientPhone) + '">Appeler</a> ' +
        (whatsappLink
          ? '<label class="admin-muted d-block mt-2 mb-1">Message WhatsApp</label>' +
            '<select class="form-control form-control-sm" data-wa-kind>' + whatsAppKindOptions(appointment) + '</select>' +
            '<a class="btn btn-sm btn-outline-success mt-1" data-wa-link target="_blank" rel="noopener" href="' + escapeHtml(whatsappLink) + '">WhatsApp</a>'
          : '<button class="btn btn-sm btn-outline-success mt-1" type="button" disabled>WhatsApp</button>') + ' ' +
        (mailLink
          ? '<a class="btn btn-sm btn-outline-primary mt-1" href="' + escapeHtml(mailLink) + '">Email</a>'
          : '<button class="btn btn-sm btn-outline-primary mt-1" type="button" disabled>Email</button>') +
        '<br><button class="btn btn-sm btn-outline-danger mt-2" type="button" data-delete-id="' + id + '"' + (deletable ? '' : ' disabled') + '>Supprimer</button>' +
        '<div class="admin-muted mt-1" style="font-size:.8rem;">' + (deletable ? 'Suppression autorisée.' : 'Statut Terminé ou Annulé requis.') + '</div>' +
        '</td></tr>';
    });

    body.innerHTML = rows.join('');
    renderPagination();
  }

  // Médecins, services, horaires et coordonnées de la clinique.
  async function loadPublicConfig() {
    var result = await requestJson('/api/config', { method: 'GET', headers: { Accept: 'application/json' } });
    state.publicConfig = (result && result.config) || {};
    return state.publicConfig;
  }

  function handleSessionError(error) {
    if (error.status !== 401) return false;
    setAuthState(false);
    resetDashboardNumbers();
    showAuthFeedback('danger', 'Session expirée. Reconnectez-vous.');
    return true;
  }

  // Enregistre une modification et retient si le créneau a changé (message "déplacement").
  async function updateAppointment(appointment, payload) {
    var result = await requestJson(API_APPOINTMENTS + '/' + encodeURIComponent(appointment.id), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload)
    });
    if (payload.date !== appointment.date || payload.time !== appointment.time) state.moved[appointment.id] = true;
    return result.appointment;
  }

  function rowIsDirty(row, appointment) {
    return ['doctor', 'date', 'time', 'status', 'adminNote'].some(function (field) {
      return sanitize(row.querySelector('[data-field="' + field + '"]').value) !== sanitize(appointment[field]);
    });
  }

  async function loadAppointments() {
    if (!state.authenticated) return;
    clearFeedback();
    var params = new URLSearchParams();
    if (state.filters.status !== 'all') params.set('status', state.filters.status);
    if (state.filters.doctor) params.set('doctor', state.filters.doctor);
    if (state.filters.date) params.set('date', state.filters.date);
    params.set('page', String(state.page));
    params.set('limit', String(state.limit));

    try {
      if (!state.publicConfig) await loadPublicConfig();
      var result = await requestJson(API_APPOINTMENTS + '?' + params.toString(), { method: 'GET', headers: { Accept: 'application/json' } });
      state.appointments = Array.isArray(result.appointments) ? result.appointments : [];
      state.total = Number(result.total || state.appointments.length);
      state.page = Number(result.page || 1);
      state.pages = Number(result.pages || 1);
      state.counts = result.counts || null;
      state.doctors = Array.isArray(result.doctors) ? result.doctors : [];
      updateStats();
      updateDoctorFilter();
      renderTable();
    } catch (error) {
      if (error.status === 401) { setAuthState(false); resetDashboardNumbers(); showAuthFeedback('danger', 'Session expirée. Reconnectez-vous.'); return; }
      showFeedback('error', error.message || 'Impossible de charger les rendez-vous.');
      byId('appointments-table-body').innerHTML = '<tr><td colspan="5" class="text-center text-danger">Chargement impossible.</td></tr>';
    }
  }

  async function saveAppointment(appointmentId) {
    if (!state.authenticated) return;
    var row = document.querySelector('[data-appointment-id="' + appointmentId + '"]');
    if (!row) return;
    clearFeedback();
    var payload = {
      doctor: sanitize(row.querySelector('[data-field="doctor"]').value),
      status: sanitize(row.querySelector('[data-field="status"]').value),
      date: sanitize(row.querySelector('[data-field="date"]').value),
      time: sanitize(row.querySelector('[data-field="time"]').value),
      adminNote: sanitize(row.querySelector('[data-field="adminNote"]').value)
    };
    try {
      var current = state.appointments.find(function (a) { return a.id === appointmentId; });
      await updateAppointment(current, payload);
      await loadAppointments();
      showFeedback('success', 'Rendez-vous ' + appointmentId + ' mis à jour.');
    } catch (error) {
      if (error.status === 401) { setAuthState(false); resetDashboardNumbers(); showAuthFeedback('danger', 'Session expirée. Reconnectez-vous.'); return; }
      showFeedback('error', error.message || 'La mise à jour a échoué.');
    }
  }

  async function deleteAppointment(appointmentId) {
    if (!state.authenticated) return;
    if (!window.confirm('Supprimer définitivement le rendez-vous ' + appointmentId + ' ?')) return;
    clearFeedback();
    try {
      await requestJson(API_APPOINTMENTS + '/' + encodeURIComponent(appointmentId), { method: 'DELETE', headers: { Accept: 'application/json' } });
      await loadAppointments();
      showFeedback('success', 'Rendez-vous ' + appointmentId + ' supprimé.');
    } catch (error) {
      if (error.status === 401) { setAuthState(false); resetDashboardNumbers(); showAuthFeedback('danger', 'Session expirée. Reconnectez-vous.'); return; }
      showFeedback('error', error.message || 'La suppression a échoué.');
    }
  }

  // ── Auth ─────────────────────────────────────────────────────────────────────

  async function checkSession() {
    clearAuthFeedback();
    try {
      var result = await requestJson(API_SESSION, { method: 'GET', headers: { Accept: 'application/json' } });
      setAuthState(Boolean(result.authenticated), result.role);
      if (state.authenticated) await loadAppointments();
      else resetDashboardNumbers();
    } catch (error) {
      setAuthState(false);
      resetDashboardNumbers();
      showAuthFeedback('danger', error.message || 'Impossible de vérifier la session.');
    }
  }

  async function loginAdmin(password) {
    clearFeedback(); clearAuthFeedback();
    try {
      var result = await requestJson(API_LOGIN, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ password: password }) });
      setAuthState(true, result.role);
      var roleLabel = state.role === 'super_admin' ? 'Super Administrateur' : 'Administrateur';
      showFeedback('success', 'Connexion établie. Connecté en tant que : ' + roleLabel + '.');
      await loadAppointments();
    } catch (error) {
      setAuthState(false);
      resetDashboardNumbers();
      showAuthFeedback('danger', error.message || 'Connexion impossible.');
    }
  }

  async function logoutAdmin() {
    clearFeedback(); clearAuthFeedback();
    try {
      await requestJson(API_LOGOUT, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: '{}' });
    } catch (error) { /* ignore */ }
    setAuthState(false);
    resetDashboardNumbers();
    showAuthFeedback('success', 'Vous êtes déconnecté.');
  }

  // ── Settings tab ─────────────────────────────────────────────────────────────

  function renderListEditor(containerId, items) {
    var container = byId(containerId);
    if (!container) return;
    container.innerHTML = '';
    var list = Array.isArray(items) ? items : [];
    list.forEach(function (item) {
      var div = document.createElement('div');
      div.className = 'list-editor-item';
      div.innerHTML =
        '<input type="text" class="form-control form-control-sm" value="' + escapeHtml(item) + '">' +
        '<button class="btn btn-sm btn-outline-danger" type="button" data-remove-item>' +
        '<i class="icofont-trash"></i></button>';
      div.querySelector('[data-remove-item]').addEventListener('click', function () { div.remove(); });
      container.appendChild(div);
    });
  }

  function addListItem(containerId) {
    var container = byId(containerId);
    if (!container) return;
    var div = document.createElement('div');
    div.className = 'list-editor-item';
    div.innerHTML =
      '<input type="text" class="form-control form-control-sm" placeholder="Nouvelle entrée...">' +
      '<button class="btn btn-sm btn-outline-danger" type="button" data-remove-item>' +
      '<i class="icofont-trash"></i></button>';
    div.querySelector('[data-remove-item]').addEventListener('click', function () { div.remove(); });
    container.appendChild(div);
    var input = div.querySelector('input');
    if (input) input.focus();
  }

  function getListItems(containerId) {
    var container = byId(containerId);
    if (!container) return [];
    return Array.from(container.querySelectorAll('input')).map(function (input) { return sanitize(input.value); }).filter(Boolean);
  }

  function renderHoursEditor(hours) {
    var container = byId('hours-editor');
    if (!container) return;
    var days = hours ? Object.keys(hours) : ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
    container.innerHTML = '';
    days.forEach(function (day) {
      var col = document.createElement('div');
      col.className = 'col-lg-6 mb-3';
      col.innerHTML =
        '<div class="form-group mb-0">' +
        '<label class="font-weight-bold">' + escapeHtml(day) + '</label>' +
        '<input type="text" class="form-control" data-hours-day="' + escapeHtml(day) + '" value="' + escapeHtml((hours && hours[day]) || '') + '" placeholder="07:00 - 20:00 ou Fermé">' +
        '</div>';
      container.appendChild(col);
    });
  }

  function getHoursFromEditor() {
    var inputs = document.querySelectorAll('[data-hours-day]');
    var hours = {};
    inputs.forEach(function (input) { hours[input.getAttribute('data-hours-day')] = sanitize(input.value); });
    return hours;
  }

  function populateSettingsForm(config) {
    state.clinicConfig = config;
    var c = config.clinic || {};
    function setVal(id, v) { var el = byId(id); if (el) el.value = v || ''; }
    setVal('cfg-clinic-name', c.name);
    setVal('cfg-clinic-tagline', c.tagline);
    setVal('cfg-clinic-phone', c.phone);
    setVal('cfg-clinic-phone-alt', c.phoneAlt);
    setVal('cfg-clinic-email', c.email);
    setVal('cfg-clinic-whatsapp', c.whatsapp);
    setVal('cfg-clinic-address', c.address);
    setVal('cfg-clinic-city', (c.city || '') + (c.country ? ', ' + c.country : ''));
    renderHoursEditor(config.hours);
    renderListEditor('doctors-editor', config.doctors);
    renderListEditor('services-editor', config.services);
  }

  async function loadSettings() {
    if (!state.authenticated) return;
    try {
      var result = await requestJson(API_CONFIG, { method: 'GET', headers: { Accept: 'application/json' } });
      if (result && result.config) populateSettingsForm(result.config);
    } catch (error) {
      showPanelFeedback('settings', 'error', 'Impossible de charger la configuration: ' + error.message);
    }
  }

  async function saveSettings() {
    if (!state.authenticated) return;
    if (state.role !== 'super_admin') {
      showPanelFeedback('settings', 'error', 'Accès refusé. Seuls les super administrateurs peuvent modifier les paramètres.');
      return;
    }
    clearPanelFeedback('settings');
    var cityCountry = sanitize(byId('cfg-clinic-city') ? byId('cfg-clinic-city').value : '');
    var cityParts = cityCountry.split(',');
    var city = sanitize(cityParts[0]);
    var country = sanitize(cityParts.slice(1).join(','));

    var payload = {
      clinic: {
        name: sanitize(byId('cfg-clinic-name') ? byId('cfg-clinic-name').value : ''),
        tagline: sanitize(byId('cfg-clinic-tagline') ? byId('cfg-clinic-tagline').value : ''),
        phone: sanitize(byId('cfg-clinic-phone') ? byId('cfg-clinic-phone').value : ''),
        phoneAlt: sanitize(byId('cfg-clinic-phone-alt') ? byId('cfg-clinic-phone-alt').value : ''),
        email: sanitize(byId('cfg-clinic-email') ? byId('cfg-clinic-email').value : ''),
        whatsapp: sanitize(byId('cfg-clinic-whatsapp') ? byId('cfg-clinic-whatsapp').value : ''),
        address: sanitize(byId('cfg-clinic-address') ? byId('cfg-clinic-address').value : ''),
        city: city,
        country: country
      },
      hours: getHoursFromEditor(),
      doctors: getListItems('doctors-editor'),
      services: getListItems('services-editor')
    };

    if (!payload.clinic.name) { showPanelFeedback('settings', 'error', 'Le nom de la clinique est obligatoire.'); return; }
    if (!payload.doctors.length) { showPanelFeedback('settings', 'error', 'La liste des médecins ne peut pas être vide.'); return; }
    if (!payload.services.length) { showPanelFeedback('settings', 'error', 'La liste des services ne peut pas être vide.'); return; }

    var btn = byId('save-settings-btn');
    if (btn) { btn.disabled = true; btn.innerHTML = 'Enregistrement... <i class="icofont-spinner-alt-2 ml-2"></i>'; }

    try {
      var result = await requestJson(API_CONFIG, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload)
      });
      if (result && result.config) populateSettingsForm(result.config);
      await loadPublicConfig();
      await loadAppointments();
      showPanelFeedback('settings', 'success', 'Paramètres enregistrés avec succès. Les changements sont effectifs immédiatement.');
    } catch (error) {
      showPanelFeedback('settings', 'error', error.message || 'La sauvegarde a échoué.');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = 'Enregistrer les paramètres <i class="icofont-check ml-2"></i>'; }
    }
  }

  // ── Maintenance tab ───────────────────────────────────────────────────────────

  async function backupDb() {
    if (!state.authenticated) return;
    clearPanelFeedback('maintenance');
    var btn = byId('backup-db-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Sauvegarde en cours...'; }
    try {
      var result = await requestJson(API_BACKUP, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: '{}' });
      showPanelFeedback('maintenance', 'success', 'Sauvegarde créée: ' + (result.file || '') + ' (' + (result.sizeKo || 0) + ' Ko)');
    } catch (error) {
      showPanelFeedback('maintenance', 'error', 'Erreur de sauvegarde: ' + error.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = 'Lancer la sauvegarde <i class="icofont-database ml-1"></i>'; }
    }
  }

  async function loadStats() {
    if (!state.authenticated) return;
    var panel = byId('stats-panel');
    var content = byId('stats-content');
    if (!panel || !content) return;
    panel.style.display = 'block';
    content.innerHTML = '<p class="admin-muted text-center">Chargement...</p>';
    try {
      var r = await requestJson(API_STATS, { method: 'GET', headers: { Accept: 'application/json' } });
      var byStatus = r.byStatus || {};
      var byDoctor = r.byDoctor || {};
      var byService = r.byService || {};

      var doctorRows = Object.keys(byDoctor).sort(function (a, b) { return byDoctor[b] - byDoctor[a]; }).map(function (d) {
        return '<tr><td>' + escapeHtml(d) + '</td><td class="text-right"><strong>' + byDoctor[d] + '</strong></td></tr>';
      }).join('');
      var serviceRows = Object.keys(byService).sort(function (a, b) { return byService[b] - byService[a]; }).map(function (s) {
        return '<tr><td>' + escapeHtml(s) + '</td><td class="text-right"><strong>' + byService[s] + '</strong></td></tr>';
      }).join('');

      content.innerHTML =
        '<div class="row mb-4">' +
        '<div class="col-md-3 col-6 mb-3"><div class="border rounded p-3 text-center"><p class="admin-muted mb-1">Total</p><h3>' + r.total + '</h3></div></div>' +
        '<div class="col-md-3 col-6 mb-3"><div class="border rounded p-3 text-center"><p class="admin-muted mb-1">Ce mois</p><h3>' + r.thisMonth + '</h3></div></div>' +
        '<div class="col-md-3 col-6 mb-3"><div class="border rounded p-3 text-center"><p class="admin-muted mb-1">En attente</p><h3 class="text-warning">' + (byStatus.pending || 0) + '</h3></div></div>' +
        '<div class="col-md-3 col-6 mb-3"><div class="border rounded p-3 text-center"><p class="admin-muted mb-1">Confirmés</p><h3 class="text-success">' + (byStatus.confirmed || 0) + '</h3></div></div>' +
        '</div>' +
        '<div class="row">' +
        '<div class="col-lg-6 mb-3"><h6 class="font-weight-bold">Par médecin</h6><table class="table table-sm table-bordered"><tbody>' + (doctorRows || '<tr><td colspan="2" class="text-center admin-muted">Aucune donnée</td></tr>') + '</tbody></table></div>' +
        '<div class="col-lg-6 mb-3"><h6 class="font-weight-bold">Par service</h6><table class="table table-sm table-bordered"><tbody>' + (serviceRows || '<tr><td colspan="2" class="text-center admin-muted">Aucune donnée</td></tr>') + '</tbody></table></div>' +
        '</div>';
    } catch (error) {
      content.innerHTML = '<p class="text-danger">Erreur: ' + escapeHtml(error.message) + '</p>';
    }
  }

  async function loadLogs() {
    if (!state.authenticated) return;
    clearPanelFeedback('maintenance');
    var container = byId('logs-content');
    if (!container) return;
    container.innerHTML = '<p class="admin-muted text-center">Chargement...</p>';
    var logFile = byId('log-file-select') ? sanitize(byId('log-file-select').value) : 'notifications';
    var limit = byId('log-limit-select') ? sanitize(byId('log-limit-select').value) : '50';
    try {
      var result = await requestJson(API_LOGS + '?file=' + encodeURIComponent(logFile) + '&limit=' + encodeURIComponent(limit), { method: 'GET', headers: { Accept: 'application/json' } });
      var entries = Array.isArray(result.entries) ? result.entries : [];
      if (!entries.length) {
        container.innerHTML = '<p class="admin-muted text-center">Aucune entrée dans ce journal.</p>';
        return;
      }
      var html = '<p class="admin-muted mb-3">Affichage des ' + entries.length + ' dernières entrées (total: ' + (result.total || 0) + ').</p>';
      html += entries.map(function (entry) {
        var time = escapeHtml(entry.timestamp ? entry.timestamp.replace('T', ' ').slice(0, 19) : '—');
        var channel = escapeHtml(entry.channel || '?');
        var event = escapeHtml(entry.event || entry.kind || '?');
        var patient = entry.patientName ? escapeHtml(entry.patientName) : '';
        var delivered = entry.delivered;
        var isOk = delivered === true || (entry.status && entry.status !== 'error');
        var statusClass = (delivered === false) ? 'log-err' : (delivered === true ? 'log-ok' : '');
        var extra = entry.error ? '<span class="log-err ml-2">' + escapeHtml(entry.error) + '</span>' : '';
        if (entry.raw) return '<div class="log-entry"><span class="log-time">—</span> <code>' + escapeHtml(entry.raw.slice(0, 120)) + '</code></div>';
        return '<div class="log-entry">' +
          '<span class="log-time">' + time + '</span>' +
          ' <strong class="' + statusClass + '">[' + channel + ']</strong>' +
          ' <em>' + event + '</em>' +
          (patient ? ' · ' + patient : '') +
          extra + '</div>';
      }).join('');
      container.innerHTML = html;
    } catch (error) {
      container.innerHTML = '<p class="text-danger">Erreur: ' + escapeHtml(error.message) + '</p>';
    }
  }

  // ── Event binding ─────────────────────────────────────────────────────────────

  function findRowAppointment(row) {
    var id = row.getAttribute('data-appointment-id');
    return state.appointments.find(function (a) { return a.id === id; });
  }

  function attachEvents() {
    // Login
    byId('admin-login-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var password = sanitize(byId('admin-password').value);
      if (!password) { showAuthFeedback('danger', 'Le mot de passe est obligatoire.'); return; }
      loginAdmin(password);
    });

    // Logout
    byId('admin-logout').addEventListener('click', logoutAdmin);

    // Filters — appointments tab
    byId('status-filter').addEventListener('change', function (e) { state.filters.status = sanitize(e.target.value) || 'all'; state.page = 1; loadAppointments(); });
    byId('doctor-filter').addEventListener('change', function (e) { state.filters.doctor = sanitize(e.target.value); state.page = 1; loadAppointments(); });
    byId('date-filter').addEventListener('change', function (e) { state.filters.date = sanitize(e.target.value); state.page = 1; loadAppointments(); });
    byId('refresh-admin').addEventListener('click', loadAppointments);

    // Pagination
    byId('page-prev').addEventListener('click', function () { if (state.page > 1) { state.page--; loadAppointments(); } });
    byId('page-next').addEventListener('click', function () { if (state.page < state.pages) { state.page++; loadAppointments(); } });
    byId('page-size').addEventListener('change', function (e) { state.limit = Number(e.target.value) || 50; state.page = 1; loadAppointments(); });

    // Table actions (save / delete)
    byId('appointments-table-body').addEventListener('click', function (event) {
      var btn = event.target.closest('[data-save-id]');
      if (btn) { saveAppointment(btn.getAttribute('data-save-id')); return; }
      btn = event.target.closest('[data-delete-id]');
      if (btn) { deleteAppointment(btn.getAttribute('data-delete-id')); return; }

      // Le message reprend le dossier enregistré: on évite d'envoyer un ancien créneau.
      var link = event.target.closest('[data-wa-link]');
      if (link) {
        var row = link.closest('[data-appointment-id]');
        var appointment = findRowAppointment(row);
        if (appointment && rowIsDirty(row, appointment)) {
          event.preventDefault();
          showFeedback('error', 'Enregistrez d\'abord vos modifications, puis envoyez le message WhatsApp.');
        }
      }
    });
    byId('appointments-table-body').addEventListener('change', function (event) {
      if (!event.target.matches('[data-wa-kind]')) return;
      var row = event.target.closest('[data-appointment-id]');
      row.querySelector('[data-wa-link]').href = buildPatientWhatsAppLink(findRowAppointment(row), event.target.value);
    });

    // Settings tab — load on first open
    var settingsLoaded = false;
    document.getElementById('tab-settings-link').addEventListener('shown.bs.tab', function () {
      if (!settingsLoaded) { settingsLoaded = true; loadSettings(); }
    });
    // Bootstrap 4 uses jQuery event
    if (window.$) {
      window.$('#tab-settings-link').on('shown.bs.tab', function () {
        if (!settingsLoaded) { settingsLoaded = true; loadSettings(); }
      });
    }

    // Settings — list editors
    byId('add-doctor-btn').addEventListener('click', function () { addListItem('doctors-editor'); });
    byId('add-service-btn').addEventListener('click', function () { addListItem('services-editor'); });
    byId('save-settings-btn').addEventListener('click', saveSettings);

    // Maintenance tab
    byId('backup-db-btn').addEventListener('click', backupDb);
    byId('load-stats-btn').addEventListener('click', loadStats);
    byId('load-logs-btn').addEventListener('click', loadLogs);
  }

  // Fonctions partagées avec l'agenda (js/admin-agenda.js).
  window.ClinicAdmin = {
    state: state,
    byId: byId,
    sanitize: sanitize,
    escapeHtml: escapeHtml,
    requestJson: requestJson,
    statusLabel: statusLabel,
    formatPlainDateTime: formatPlainDateTime,
    isUnassignedDoctor: isUnassignedDoctor,
    doctorOptions: doctorOptions,
    whatsAppKindOptions: whatsAppKindOptions,
    buildPatientWhatsAppLink: buildPatientWhatsAppLink,
    loadPublicConfig: loadPublicConfig,
    loadAppointments: loadAppointments,
    updateAppointment: updateAppointment,
    handleSessionError: handleSessionError,
    showFeedback: showFeedback
  };

  // ── Init ─────────────────────────────────────────────────────────────────────

  document.addEventListener('DOMContentLoaded', function () {
    attachEvents();
    setAuthState(false);
    resetDashboardNumbers();
    checkSession();
  });

})();
