(function () {
  'use strict';

  // Script client de l'espace admin:
  // - authentification
  // - chargement des rendez-vous
  // - mises à jour
  // - actions de contact
  // - suppression des dossiers clos
  var API_ENDPOINT = '/api/admin/appointments';
  var SESSION_ENDPOINT = '/api/admin/session';
  var LOGIN_ENDPOINT = '/api/admin/login';
  var LOGOUT_ENDPOINT = '/api/admin/logout';
  var state = {
    appointments: [],
    filters: {
      status: 'all',
      doctor: ''
    },
    authenticated: false
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function sanitize(value) {
    return String(value || '').trim();
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizePhoneDigits(value) {
    return sanitize(value).replace(/[^\d]/g, '');
  }

  function buildPatientWhatsAppMessage(appointment) {
    var lines = [
      'Bonjour ' + (sanitize(appointment.patientName) || ''),
      'La clinique souhaite vous joindre au sujet de votre rendez-vous.'
    ];

    if (appointment.id) {
      lines.push('Numéro: ' + appointment.id);
    }

    if (appointment.date || appointment.time) {
      lines.push('Créneau: ' + formatDateTime(appointment.date, appointment.time));
    }

    lines.push('Merci de nous recontacter dès que possible.');

    return lines.join('\n');
  }

  function buildPatientWhatsAppLink(appointment) {
    var digits = normalizePhoneDigits(appointment && appointment.patientPhone);

    if (!digits) {
      return '';
    }

    return 'https://wa.me/' + digits + '?text=' + encodeURIComponent(buildPatientWhatsAppMessage(appointment));
  }

  function buildPatientMailLink(appointment) {
    var email = sanitize(appointment && appointment.patientEmail);

    if (!email) {
      return '';
    }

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

  // État visuel des messages de retour à l'écran.
  function showFeedback(type, message) {
    var box = byId('admin-feedback');

    if (!box) {
      return;
    }

    box.className = 'alert ' + (type === 'success' ? 'alert-success' : 'alert-danger');
    box.textContent = message;
    box.style.display = 'block';
  }

  function clearFeedback() {
    var box = byId('admin-feedback');

    if (!box) {
      return;
    }

    box.textContent = '';
    box.style.display = 'none';
    box.className = 'alert';
  }

  function showAuthFeedback(type, message) {
    var box = byId('admin-auth-feedback');

    if (!box) {
      return;
    }

    box.className = 'alert ' + (type === 'success' ? 'alert-success' : 'alert-danger');
    box.textContent = message;
    box.style.display = 'block';
  }

  function clearAuthFeedback() {
    var box = byId('admin-auth-feedback');

    if (!box) {
      return;
    }

    box.textContent = '';
    box.style.display = 'none';
    box.className = 'alert';
  }

  function setAuthState(authenticated) {
    state.authenticated = authenticated;

    var authCard = byId('admin-auth-card');
    var dashboard = byId('admin-dashboard');
    var logoutButton = byId('admin-logout');
    var passwordField = byId('admin-password');

    if (authCard) {
      authCard.style.display = authenticated ? 'none' : 'block';
    }

    if (dashboard) {
      dashboard.style.display = authenticated ? 'block' : 'none';
    }

    if (logoutButton) {
      logoutButton.style.display = authenticated ? 'inline-flex' : 'none';
    }

    if (!authenticated) {
      state.appointments = [];
      if (passwordField) {
        passwordField.value = '';
      }
    }
  }

  function statusLabel(status) {
    var labels = {
      pending: 'En attente',
      confirmed: 'Confirmé',
      completed: 'Terminé',
      cancelled: 'Annulé'
    };

    return labels[status] || status || 'Inconnu';
  }

  function formatDateTime(dateValue, timeValue) {
    if (!dateValue) {
      return 'Créneau non défini';
    }

    var date = new Date(dateValue + 'T' + (timeValue || '00:00'));

    if (Number.isNaN(date.getTime())) {
      return escapeHtml(dateValue + ' ' + (timeValue || ''));
    }

    return (
      escapeHtml(
        date.toLocaleDateString('fr-FR', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric'
        })
      ) +
      ' à ' +
      escapeHtml(timeValue || '')
    );
  }

  async function requestJson(url, options) {
    var response;
    var requestOptions = Object.assign(
      {
        credentials: 'same-origin'
      },
      options || {}
    );

    try {
      response = await window.fetch(url, requestOptions);
    } catch (error) {
      throw new Error(
        window.location.protocol === 'file:'
          ? 'Démarrez le serveur avec "node server.js" puis ouvrez cette page via http://127.0.0.1:3000/admin-rendezvous.html.'
          : 'Impossible de joindre le serveur.'
      );
    }

    var payload = {};
    var text = await response.text();

    try {
      payload = text ? JSON.parse(text) : {};
    } catch (error) {
      payload = text ? { error: text } : {};
    }

    if (!response.ok) {
      var requestError = new Error(payload.error || 'Erreur serveur.');
      requestError.status = response.status;
      requestError.code = payload.code || '';
      throw requestError;
    }

    return payload;
  }

  function updateStats() {
    var counts = {
      total: state.appointments.length,
      pending: 0,
      confirmed: 0,
      completed: 0,
      cancelled: 0
    };

    for (var index = 0; index < state.appointments.length; index += 1) {
      var appointment = state.appointments[index];
      if (counts[appointment.status] !== undefined) {
        counts[appointment.status] += 1;
      }
    }

    byId('stat-total').textContent = String(counts.total);
    byId('stat-pending').textContent = String(counts.pending);
    byId('stat-confirmed').textContent = String(counts.confirmed);
    byId('stat-completed').textContent = String(counts.completed);
    byId('stat-cancelled').textContent = String(counts.cancelled);
  }

  function resetDashboardNumbers() {
    byId('stat-total').textContent = '0';
    byId('stat-pending').textContent = '0';
    byId('stat-confirmed').textContent = '0';
    byId('stat-completed').textContent = '0';
    byId('stat-cancelled').textContent = '0';
    byId('appointments-count').textContent = '0 rendez-vous';
    byId('appointments-table-body').innerHTML =
      '<tr><td colspan="5" class="text-center admin-muted">Connectez-vous pour charger les rendez-vous.</td></tr>';
  }

  function updateDoctorFilter() {
    var select = byId('doctor-filter');
    var currentValue = state.filters.doctor;
    var doctors = {};

    for (var index = 0; index < state.appointments.length; index += 1) {
      var doctor = sanitize(state.appointments[index].doctor);
      if (doctor) {
        doctors[doctor] = true;
      }
    }

    var options = ['<option value="">Tous les médecins</option>'];
    Object.keys(doctors)
      .sort()
      .forEach(function (doctor) {
        options.push('<option value="' + escapeHtml(doctor) + '">' + escapeHtml(doctor) + '</option>');
      });

    select.innerHTML = options.join('');
    select.value = currentValue;
    state.filters.doctor = sanitize(select.value);
  }

  // Reconstruit tout le tableau à partir de l'état local filtré.
  function renderTable() {
    var body = byId('appointments-table-body');
    var filtered = state.appointments.filter(function (appointment) {
      if (state.filters.status !== 'all' && appointment.status !== state.filters.status) {
        return false;
      }

      if (state.filters.doctor && appointment.doctor !== state.filters.doctor) {
        return false;
      }

      return true;
    });

    byId('appointments-count').textContent = filtered.length + ' rendez-vous';

    if (!filtered.length) {
      body.innerHTML =
        '<tr><td colspan="5" class="text-center admin-muted">Aucun rendez-vous pour ce filtre.</td></tr>';
      return;
    }

    var rows = filtered.map(function (appointment) {
      var mailLink = buildPatientMailLink(appointment);
      var whatsappLink = buildPatientWhatsAppLink(appointment);
      var deletable = canDeleteAppointment(appointment.status);

      return (
        '<tr data-appointment-id="' +
        escapeHtml(appointment.id) +
        '">' +
        '<td>' +
        '<strong>' +
        escapeHtml(appointment.id) +
        '</strong><br>' +
        '<span class="admin-muted">' +
        escapeHtml(appointment.service) +
        '</span><br>' +
        '<span class="admin-muted">' +
        escapeHtml(appointment.doctor) +
        '</span>' +
        '</td>' +
        '<td>' +
        '<strong>' +
        escapeHtml(appointment.patientName) +
        '</strong><br>' +
        '<a href="tel:' +
        escapeHtml(appointment.patientPhone) +
        '">' +
        escapeHtml(appointment.patientPhone) +
        '</a><br>' +
        (appointment.patientEmail
          ? '<a href="' + escapeHtml(mailLink) + '">' + escapeHtml(appointment.patientEmail) + '</a><br>'
          : '<span class="admin-muted">Email non renseigné</span><br>') +
        '<span class="admin-muted">' +
        escapeHtml(appointment.notes || 'Aucun message') +
        '</span>' +
        '</td>' +
        '<td>' +
        '<div class="form-group mb-2">' +
        '<label class="admin-muted mb-1">Date</label>' +
        '<input type="date" class="form-control form-control-sm" data-field="date" value="' +
        escapeHtml(appointment.date || '') +
        '">' +
        '</div>' +
        '<div class="form-group mb-0">' +
        '<label class="admin-muted mb-1">Heure</label>' +
        '<input type="time" class="form-control form-control-sm" data-field="time" value="' +
        escapeHtml(appointment.time || '') +
        '">' +
        '</div>' +
        '<div class="admin-muted mt-2">Actuel: ' +
        formatDateTime(appointment.date, appointment.time) +
        '</div>' +
        '</td>' +
        '<td>' +
        '<div class="form-group mb-2">' +
        '<label class="admin-muted mb-1">Statut</label>' +
        '<select class="form-control form-control-sm" data-field="status">' +
        '<option value="pending"' +
        (appointment.status === 'pending' ? ' selected' : '') +
        '>En attente</option>' +
        '<option value="confirmed"' +
        (appointment.status === 'confirmed' ? ' selected' : '') +
        '>Confirmé</option>' +
        '<option value="completed"' +
        (appointment.status === 'completed' ? ' selected' : '') +
        '>Terminé</option>' +
        '<option value="cancelled"' +
        (appointment.status === 'cancelled' ? ' selected' : '') +
        '>Annulé</option>' +
        '</select>' +
        '</div>' +
        '<div class="form-group mb-0">' +
        '<label class="admin-muted mb-1">Note interne</label>' +
        '<textarea class="form-control form-control-sm" data-field="adminNote">' +
        escapeHtml(appointment.adminNote || '') +
        '</textarea>' +
        '</div>' +
        '<div class="admin-muted mt-2">Statut actuel: ' +
        escapeHtml(statusLabel(appointment.status)) +
        '</div>' +
        '</td>' +
        '<td>' +
        '<button class="btn btn-sm btn-main btn-round-full mb-2" type="button" data-save-id="' +
        escapeHtml(appointment.id) +
        '">Enregistrer</button><br>' +
        '<a class="btn btn-sm btn-outline-secondary" href="tel:' +
        escapeHtml(appointment.patientPhone) +
        '">Appeler</a> ' +
        (whatsappLink
          ? '<a class="btn btn-sm btn-outline-success mt-2" target="_blank" rel="noopener" href="' +
            escapeHtml(whatsappLink) +
            '">WhatsApp</a>'
          : '<button class="btn btn-sm btn-outline-success mt-2" type="button" disabled>WhatsApp</button>') +
        ' ' +
        (mailLink
          ? '<a class="btn btn-sm btn-outline-primary mt-2" href="' +
            escapeHtml(mailLink) +
            '">Email</a>'
          : '<button class="btn btn-sm btn-outline-primary mt-2" type="button" disabled>Email</button>') +
        '<br>' +
        '<button class="btn btn-sm btn-outline-danger mt-2" type="button" data-delete-id="' +
        escapeHtml(appointment.id) +
        '"' +
        (deletable ? '' : ' disabled') +
        '>Supprimer</button>' +
        '<div class="admin-muted mt-2">' +
        (deletable ? 'Suppression définitive autorisée.' : 'Enregistrez d\'abord un statut Terminé ou Annulé.') +
        '</div>' +
        '</td>' +
        '</tr>'
      );
    });

    body.innerHTML = rows.join('');
  }

  // Recharge la liste depuis l'API admin protégée.
  async function loadAppointments() {
    if (!state.authenticated) {
      return;
    }

    clearFeedback();

    try {
      var result = await requestJson(API_ENDPOINT, {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        }
      });

      state.appointments = Array.isArray(result.appointments) ? result.appointments : [];
      updateStats();
      updateDoctorFilter();
      renderTable();
    } catch (error) {
      if (error.status === 401) {
        setAuthState(false);
        resetDashboardNumbers();
        showAuthFeedback('danger', 'Votre session admin a expiré. Reconnectez-vous.');
        return;
      }

      showFeedback('error', error.message || 'Impossible de charger les rendez-vous.');
      byId('appointments-table-body').innerHTML =
        '<tr><td colspan="5" class="text-center text-danger">Chargement impossible.</td></tr>';
    }
  }

  async function saveAppointment(appointmentId) {
    if (!state.authenticated) {
      return;
    }

    var row = document.querySelector('[data-appointment-id="' + appointmentId + '"]');
    if (!row) {
      return;
    }

    clearFeedback();

    var payload = {
      status: sanitize(row.querySelector('[data-field="status"]').value),
      date: sanitize(row.querySelector('[data-field="date"]').value),
      time: sanitize(row.querySelector('[data-field="time"]').value),
      adminNote: sanitize(row.querySelector('[data-field="adminNote"]').value)
    };

    try {
      await requestJson(API_ENDPOINT + '/' + encodeURIComponent(appointmentId), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: JSON.stringify(payload)
      });

      await loadAppointments();
      showFeedback('success', 'Le rendez-vous ' + appointmentId + ' a été mis à jour.');
    } catch (error) {
      if (error.status === 401) {
        setAuthState(false);
        resetDashboardNumbers();
        showAuthFeedback('danger', 'Votre session admin a expiré. Reconnectez-vous.');
        return;
      }

      showFeedback('error', error.message || 'La mise à jour a échoué.');
    }
  }

  // Suppression définitive d'un dossier déjà terminé ou annulé.
  async function deleteAppointment(appointmentId) {
    if (!state.authenticated) {
      return;
    }

    if (!window.confirm('Supprimer définitivement le rendez-vous ' + appointmentId + ' ?')) {
      return;
    }

    clearFeedback();

    try {
      await requestJson(API_ENDPOINT + '/' + encodeURIComponent(appointmentId), {
        method: 'DELETE',
        headers: {
          Accept: 'application/json'
        }
      });

      await loadAppointments();
      showFeedback('success', 'Le rendez-vous ' + appointmentId + ' a été supprimé.');
    } catch (error) {
      if (error.status === 401) {
        setAuthState(false);
        resetDashboardNumbers();
        showAuthFeedback('danger', 'Votre session admin a expiré. Reconnectez-vous.');
        return;
      }

      showFeedback('error', error.message || 'La suppression a échoué.');
    }
  }

  async function checkSession() {
    clearAuthFeedback();

    try {
      var result = await requestJson(SESSION_ENDPOINT, {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        }
      });

      setAuthState(Boolean(result.authenticated));

      if (state.authenticated) {
        await loadAppointments();
      } else {
        resetDashboardNumbers();
      }
    } catch (error) {
      setAuthState(false);
      resetDashboardNumbers();
      showAuthFeedback('danger', error.message || 'Impossible de vérifier la session.');
    }
  }

  async function loginAdmin(password) {
    clearFeedback();
    clearAuthFeedback();

    try {
      await requestJson(LOGIN_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: JSON.stringify({
          password: password
        })
      });

      setAuthState(true);
      showFeedback('success', 'Connexion admin établie.');
      await loadAppointments();
    } catch (error) {
      setAuthState(false);
      resetDashboardNumbers();
      showAuthFeedback('danger', error.message || 'Connexion impossible.');
    }
  }

  async function logoutAdmin() {
    clearFeedback();
    clearAuthFeedback();

    try {
      await requestJson(LOGOUT_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: '{}'
      });
    } catch (error) {
      // Even if the server refuses, clear the local state.
    }

    setAuthState(false);
    resetDashboardNumbers();
    showAuthFeedback('success', "Vous êtes déconnecté de l'espace admin.");
  }

  // Branche tous les événements de la page admin.
  function attachEvents() {
    byId('admin-login-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var password = sanitize(byId('admin-password').value);

      if (!password) {
        showAuthFeedback('danger', 'Le mot de passe admin est obligatoire.');
        return;
      }

      loginAdmin(password);
    });

    byId('admin-logout').addEventListener('click', function () {
      logoutAdmin();
    });

    byId('status-filter').addEventListener('change', function (event) {
      state.filters.status = sanitize(event.target.value) || 'all';
      renderTable();
    });

    byId('doctor-filter').addEventListener('change', function (event) {
      state.filters.doctor = sanitize(event.target.value);
      renderTable();
    });

    byId('refresh-admin').addEventListener('click', function () {
      loadAppointments();
    });

    byId('appointments-table-body').addEventListener('click', function (event) {
      var button = event.target.closest('[data-save-id]');

      if (button) {
        saveAppointment(button.getAttribute('data-save-id'));
        return;
      }

      button = event.target.closest('[data-delete-id]');

      if (!button) {
        return;
      }

      deleteAppointment(button.getAttribute('data-delete-id'));
    });
  }

  // Initialisation de la page admin.
  document.addEventListener('DOMContentLoaded', function () {
    attachEvents();
    setAuthState(false);
    resetDashboardNumbers();
    checkSession();
  });
})();
