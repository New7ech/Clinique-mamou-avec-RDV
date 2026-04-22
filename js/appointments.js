(function () {
  'use strict';

  // Script client du parcours public:
  // - collecte le formulaire
  // - envoie l'API
  // - gère la page de confirmation
  // - prépare les liens rapides de contact
  var API_ENDPOINT = '/api/appointments';
  var LAST_APPOINTMENT_KEY = 'cliniqueMamouLastAppointmentId';
  var CLINIC_PHONE_LABEL = '+226 57 57 19 86';
  var CLINIC_WHATSAPP_DIGITS = '22657571986';

  function sanitize(value) {
    return String(value || '').trim();
  }

  function firstValue(formData, names) {
    for (var index = 0; index < names.length; index += 1) {
      var value = sanitize(formData.get(names[index]));
      if (value) {
        return value;
      }
    }

    return '';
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

  function isValidEmail(value) {
    var email = sanitize(value);

    if (!email) {
      return false;
    }

    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  function formatDateTimeLabel(dateValue, timeValue) {
    var date = toDate(dateValue, timeValue);

    if (!date) {
      return sanitize([dateValue, timeValue].filter(Boolean).join(' '));
    }

    return (
      date.toLocaleDateString('fr-FR', {
        day: '2-digit',
        month: 'long',
        year: 'numeric'
      }) +
      ' à ' +
      sanitize(timeValue)
    );
  }

  function buildWhatsAppMessage(appointment, includeId) {
    var lines = [
      'Bonjour,',
      'Je souhaite échanger avec la clinique au sujet de mon rendez-vous.'
    ];

    if (appointment.patientName) {
      lines.push('Patient: ' + appointment.patientName);
    }

    if (appointment.patientEmail) {
      lines.push('Email: ' + appointment.patientEmail);
    }

    if (appointment.service) {
      lines.push('Service: ' + appointment.service);
    }

    if (appointment.doctor) {
      lines.push('Médecin: ' + appointment.doctor);
    }

    if (appointment.date || appointment.time) {
      lines.push('Créneau: ' + formatDateTimeLabel(appointment.date, appointment.time));
    }

    if (includeId && appointment.id) {
      lines.push('Numéro: ' + appointment.id);
    }

    if (appointment.notes) {
      lines.push('Message: ' + appointment.notes);
    }

    lines.push('Merci.');

    return lines.join('\n');
  }

  function buildWhatsAppLink(appointment, includeId) {
    var digits = normalizePhoneDigits(CLINIC_WHATSAPP_DIGITS);
    if (!digits) {
      return '';
    }

    return 'https://wa.me/' + digits + '?text=' + encodeURIComponent(buildWhatsAppMessage(appointment, includeId));
  }

  function buildTelLink() {
    var digits = normalizePhoneDigits(CLINIC_PHONE_LABEL);
    return digits ? 'tel:+' + digits : 'tel:+22657571986';
  }

  function ensureWhatsAppShortcut(form) {
    var wrapper = form.querySelector('.appointment-whatsapp-wrap');

    if (!wrapper) {
      wrapper = document.createElement('div');
      wrapper.className = 'appointment-whatsapp-wrap mt-3';
      wrapper.innerHTML =
        '<a class="btn btn-main-2 btn-round-full" data-whatsapp-shortcut target="_blank" rel="noopener">' +
        'Envoyer via WhatsApp' +
        '</a>' +
        '<p class="mt-2 mb-0 text-muted">Canal gratuit: ouvre WhatsApp avec un message pré-rempli vers la clinique.</p>';
      form.appendChild(wrapper);
    }

    var link = wrapper.querySelector('[data-whatsapp-shortcut]');

    function syncLink() {
      link.href = buildWhatsAppLink(buildAppointmentPayload(form), false);
      link.setAttribute('aria-label', 'Contacter la clinique sur WhatsApp');
    }

    form.addEventListener('input', syncLink);
    form.addEventListener('change', syncLink);
    syncLink();
  }

  function createFeedback(form) {
    var feedback = form.querySelector('.appointment-feedback');

    if (!feedback) {
      feedback = document.createElement('div');
      feedback.className = 'appointment-feedback alert';
      feedback.style.display = 'none';
      feedback.setAttribute('role', 'alert');
      form.insertBefore(feedback, form.firstChild);
    }

    return feedback;
  }

  function showFeedback(form, type, message) {
    var feedback = createFeedback(form);
    feedback.className = 'appointment-feedback alert ' + (type === 'success' ? 'alert-success' : 'alert-danger');
    feedback.textContent = message;
    feedback.style.display = 'block';
  }

  function clearFeedback(form) {
    var feedback = form.querySelector('.appointment-feedback');
    if (!feedback) {
      return;
    }

    feedback.textContent = '';
    feedback.style.display = 'none';
    feedback.className = 'appointment-feedback alert';
  }

  function toDate(dateValue, timeValue) {
    if (!dateValue) {
      return null;
    }

    var composed = dateValue + 'T' + (timeValue || '00:00');
    var parsed = new Date(composed);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function isPastSlot(dateValue, timeValue) {
    var selected = toDate(dateValue, timeValue);

    if (!selected) {
      return false;
    }

    return selected.getTime() < Date.now();
  }

  function normalizeChoice(value, blockedPrefix) {
    var normalized = sanitize(value);

    if (!normalized) {
      return '';
    }

    if (normalized.toLowerCase().indexOf(blockedPrefix) === 0) {
      return '';
    }

    return normalized;
  }

  // Convertit le HTML du formulaire en payload conforme à l'API backend.
  function buildAppointmentPayload(form) {
    var formData = new window.FormData(form);

    return {
      service: normalizeChoice(firstValue(formData, ['service']), 'choisir un service'),
      doctor: normalizeChoice(firstValue(formData, ['doctor']), 'choisir un m'),
      date: firstValue(formData, ['appointment_date', 'date']),
      time: firstValue(formData, ['appointment_time', 'time']),
      patientName: firstValue(formData, ['patient_name', 'name']),
      patientPhone: firstValue(formData, ['patient_phone', 'phone']),
      patientEmail: firstValue(formData, ['patient_email', 'email']),
      notes: firstValue(formData, ['notes', 'message']),
      source: 'website'
    };
  }

  function getApiErrorMessage(error) {
    if (!error) {
      return "Une erreur est survenue pendant l'enregistrement du rendez-vous.";
    }

    if (typeof error === 'string') {
      return error;
    }

    if (error.error) {
      return String(error.error);
    }

    if (error.message) {
      return String(error.message);
    }

    return "Une erreur est survenue pendant l'enregistrement du rendez-vous.";
  }

  async function requestJson(url, options) {
    var response;

    try {
      response = await window.fetch(url, options || {});
    } catch (error) {
      throw new Error(
        window.location.protocol === 'file:'
          ? 'Démarrez le serveur avec "node server.js" puis ouvrez le site via http://127.0.0.1:3000.'
          : 'Impossible de joindre le serveur de rendez-vous.'
      );
    }

    var payload = null;
    var text = '';

    try {
      text = await response.text();
      payload = text ? JSON.parse(text) : {};
    } catch (error) {
      payload = text ? { error: text } : {};
    }

    if (!response.ok) {
      throw payload;
    }

    return payload;
  }

  function storeLastAppointmentId(appointmentId) {
    try {
      window.localStorage.setItem(LAST_APPOINTMENT_KEY, appointmentId);
    } catch (error) {
      // Ignore storage failures.
    }
  }

  function readLastAppointmentId() {
    try {
      return sanitize(window.localStorage.getItem(LAST_APPOINTMENT_KEY));
    } catch (error) {
      return '';
    }
  }

  function formatDate(dateValue) {
    var date = toDate(dateValue);

    if (!date) {
      return escapeHtml(dateValue);
    }

    return escapeHtml(
      date.toLocaleDateString('fr-FR', {
        day: '2-digit',
        month: 'long',
        year: 'numeric'
      })
    );
  }

  function formatTime(timeValue) {
    return escapeHtml(timeValue || '');
  }

  function setSubmitState(form, disabled) {
    var submitButton = form.querySelector('button[type="submit"], input[type="submit"]');

    if (!submitButton) {
      return;
    }

    if (disabled) {
      submitButton.setAttribute('disabled', 'disabled');
      submitButton.setAttribute('data-original-label', submitButton.innerHTML || submitButton.value || '');

      if (submitButton.tagName === 'BUTTON') {
        submitButton.innerHTML = 'Enregistrement...';
      } else {
        submitButton.value = 'Enregistrement...';
      }

      return;
    }

    submitButton.removeAttribute('disabled');

    var originalLabel = submitButton.getAttribute('data-original-label');
    if (!originalLabel) {
      return;
    }

    if (submitButton.tagName === 'BUTTON') {
      submitButton.innerHTML = originalLabel;
    } else {
      submitButton.value = originalLabel;
    }
  }

  // Charge les services et médecins depuis /api/config et peuple les selects du formulaire.
  async function loadFormConfig(form) {
    try {
      var result = await requestJson('/api/config', { method: 'GET', headers: { Accept: 'application/json' } });
      var config = result && result.config;
      if (!config) return;

      var serviceSelect = form.querySelector('[name="service"]');
      var doctorSelect = form.querySelector('[name="doctor"]');

      if (serviceSelect && Array.isArray(config.services) && config.services.length) {
        serviceSelect.innerHTML = '<option>Choisir un service</option>' +
          config.services.map(function (s) { return '<option>' + escapeHtml(s) + '</option>'; }).join('');
      }

      if (doctorSelect && Array.isArray(config.doctors) && config.doctors.length) {
        doctorSelect.innerHTML = '<option>Choisir un médecin</option>' +
          config.doctors.map(function (d) { return '<option>' + escapeHtml(d) + '</option>'; }).join('');
      }

      if (config.clinic && config.clinic.whatsapp) {
        CLINIC_WHATSAPP_DIGITS = sanitize(config.clinic.whatsapp).replace(/[^\d]/g, '');
      }
      if (config.clinic && config.clinic.phone) {
        CLINIC_PHONE_LABEL = sanitize(config.clinic.phone);
      }
    } catch (error) {
      // Si l'API est inaccessible, les options statiques du HTML restent en place.
    }
  }

  // Branche tout le comportement dynamique sur un formulaire de rendez-vous.
  function attachAppointmentForm(form) {
    if (!form || form.getAttribute('data-appointment-ready') === 'true') {
      return;
    }

    form.setAttribute('data-appointment-ready', 'true');

    var dateField = form.querySelector('input[name="appointment_date"], input[name="date"]');
    if (dateField) {
      dateField.min = new Date().toISOString().split('T')[0];
    }

    loadFormConfig(form);
    ensureWhatsAppShortcut(form);

    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      clearFeedback(form);

      var appointment = buildAppointmentPayload(form);

      if (!appointment.service || !appointment.doctor) {
        showFeedback(form, 'error', 'Veuillez choisir un service et un médecin.');
        return;
      }

      if (!appointment.date || !appointment.time) {
        showFeedback(form, 'error', 'Veuillez choisir une date et une heure de rendez-vous.');
        return;
      }

      if (!appointment.patientName || !appointment.patientPhone) {
        showFeedback(form, 'error', 'Veuillez renseigner votre nom complet et votre numéro de téléphone.');
        return;
      }

      if (appointment.patientEmail && !isValidEmail(appointment.patientEmail)) {
        showFeedback(form, 'error', 'Veuillez renseigner une adresse email valide.');
        return;
      }

      if (isPastSlot(appointment.date, appointment.time)) {
        showFeedback(form, 'error', 'Le créneau choisi est déjà passé. Merci de sélectionner une date ou une heure future.');
        return;
      }

      setSubmitState(form, true);

      try {
        var result = await requestJson(API_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8'
          },
          body: JSON.stringify(appointment)
        });

        if (!result || !result.appointment || !result.appointment.id) {
          throw new Error('Réponse serveur invalide.');
        }

        storeLastAppointmentId(result.appointment.id);
        window.location.href = 'confirmation.html?appointment=' + encodeURIComponent(result.appointment.id);
      } catch (error) {
        showFeedback(form, 'error', getApiErrorMessage(error));
        setSubmitState(form, false);
      }
    });
  }

  function getRequestedAppointmentId() {
    var params = new window.URLSearchParams(window.location.search);
    var id = sanitize(params.get('appointment'));

    if (id) {
      return id;
    }

    return readLastAppointmentId();
  }

  async function fetchAppointmentById(appointmentId) {
    if (!appointmentId) {
      return null;
    }

    try {
      var result = await requestJson(API_ENDPOINT + '/' + encodeURIComponent(appointmentId), {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        }
      });

      return result && result.appointment ? result.appointment : null;
    } catch (error) {
      if (error && error.error) {
        return null;
      }

      throw error;
    }
  }

  // Charge et affiche le récapitulatif dynamique sur confirmation.html.
  async function renderConfirmation() {
    var confirmationContent = document.querySelector('.confirmation-content');
    if (!confirmationContent) {
      return;
    }

    var detailsContainer = document.getElementById('appointment-confirmation-details');
    if (!detailsContainer) {
      detailsContainer = document.createElement('div');
      detailsContainer.id = 'appointment-confirmation-details';
      detailsContainer.className = 'mt-4';
      confirmationContent.appendChild(detailsContainer);
    }

    var title =
      document.getElementById('appointment-confirmation-title') || confirmationContent.querySelector('h2');
    var message =
      document.getElementById('appointment-confirmation-message') || confirmationContent.querySelector('p');

    var appointmentId = getRequestedAppointmentId();

    if (!appointmentId) {
      if (title) {
        title.textContent = 'Aucun rendez-vous trouvé';
      }

      if (message) {
        message.textContent = "Aucun numéro de rendez-vous n'a été fourni.";
      }

      detailsContainer.innerHTML =
        '<div class="alert alert-warning mb-4" role="alert">' +
        'Merci de remplir le formulaire de rendez-vous avant de consulter cette page.' +
        '</div>' +
        '<a href="appoinment.html" class="btn btn-main btn-round-full">Prendre rendez-vous</a>';
      return;
    }

    try {
      var appointment = await fetchAppointmentById(appointmentId);

      if (!appointment) {
        if (title) {
          title.textContent = 'Rendez-vous introuvable';
        }

        if (message) {
          message.textContent = 'Le serveur ne retrouve pas ce rendez-vous.';
        }

        detailsContainer.innerHTML =
          '<div class="alert alert-warning mb-4" role="alert">' +
          "Le rendez-vous demandé n'existe pas ou a été supprimé." +
          '</div>' +
          '<a href="appoinment.html" class="btn btn-main btn-round-full">Prendre rendez-vous</a>';
        return;
      }

      if (title) {
        title.textContent = 'Votre rendez-vous est enregistré';
      }

      if (message) {
        message.textContent =
          "Votre demande est envoyée au serveur. Notre équipe peut maintenant la confirmer depuis l'espace d'administration.";
      }

      detailsContainer.innerHTML =
        '<div class="row text-left mt-4">' +
        '<div class="col-lg-6 mb-3">' +
        '<div class="p-4 gray-bg h-100">' +
        '<h4 class="mb-3">Détails du rendez-vous</h4>' +
        '<p class="mb-2"><strong>Numéro :</strong> ' +
        escapeHtml(appointment.id) +
        '</p>' +
        '<p class="mb-2"><strong>Service :</strong> ' +
        escapeHtml(appointment.service) +
        '</p>' +
        '<p class="mb-2"><strong>Médecin :</strong> ' +
        escapeHtml(appointment.doctor) +
        '</p>' +
        '<p class="mb-0"><strong>Date :</strong> ' +
        formatDate(appointment.date) +
        ' à ' +
        formatTime(appointment.time) +
        '</p>' +
        '</div>' +
        '</div>' +
        '<div class="col-lg-6 mb-3">' +
        '<div class="p-4 gray-bg h-100">' +
        '<h4 class="mb-3">Coordonnées du patient</h4>' +
        '<p class="mb-2"><strong>Nom :</strong> ' +
        escapeHtml(appointment.patientName) +
        '</p>' +
        '<p class="mb-2"><strong>Téléphone :</strong> ' +
        escapeHtml(appointment.patientPhone) +
        '</p>' +
        '<p class="mb-2"><strong>Email :</strong> ' +
        escapeHtml(appointment.patientEmail || 'Non renseigné') +
        '</p>' +
        '<p class="mb-2"><strong>Statut :</strong> ' +
        escapeHtml(appointment.status) +
        '</p>' +
        '<p class="mb-0"><strong>Message :</strong> ' +
        escapeHtml(appointment.notes || 'Aucun message laissé.') +
        '</p>' +
        '</div>' +
        '</div>' +
        '</div>' +
        '<div class="mt-4">' +
        '<a href="' +
        escapeHtml(buildTelLink()) +
        '" class="btn btn-main btn-round-full mr-2">Appeler la clinique</a>' +
        '<a href="' +
        escapeHtml(buildWhatsAppLink(appointment, true)) +
        '" target="_blank" rel="noopener" class="btn btn-main-2 btn-round-full mr-2">WhatsApp la clinique</a>' +
        '<a href="appoinment.html" class="btn btn-main-2 btn-round-full">Prendre un autre rendez-vous</a>' +
        '</div>';
    } catch (error) {
      if (title) {
        title.textContent = 'Serveur indisponible';
      }

      if (message) {
        message.textContent = getApiErrorMessage(error);
      }

      detailsContainer.innerHTML =
        '<div class="alert alert-danger mb-4" role="alert">' +
        'Le serveur de rendez-vous ne répond pas. Démarrez "node server.js" puis rechargez cette page.' +
        '</div>';
    }
  }

  // Initialisation unique des formulaires et de la page de confirmation.
  document.addEventListener('DOMContentLoaded', function () {
    var forms = document.querySelectorAll('[data-appointment-form]');

    for (var index = 0; index < forms.length; index += 1) {
      attachAppointmentForm(forms[index]);
    }

    renderConfirmation();
  });
})();
