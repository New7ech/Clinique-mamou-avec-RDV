(function () {
  'use strict';

  // Script client du parcours public:
  // - collecte le formulaire
  // - envoie l'API
  // - gère la page de confirmation
  // - prépare les liens rapides de contact
  var API_ENDPOINT = '/api/appointments';
  var AVAILABILITY_ENDPOINT = '/api/availability';
  var LAST_APPOINTMENT_KEY = 'cliniqueMamouLastAppointment';
  var STATUS_LABELS = {
    pending: 'En attente de confirmation par la clinique',
    confirmed: 'Confirmé',
    completed: 'Terminé',
    no_show: 'Absent',
    cancelled: 'Annulé'
  };
  var REASON_LABELS = {
    taken: 'déjà pris',
    past: 'passé',
    closed: 'fermé',
    out_of_window: 'indisponible'
  };
  var CLINIC_PHONE_LABEL = '+226 65 40 46 28';
  var CLINIC_WHATSAPP_DIGITS = '22665404628';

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
        weekday: 'long',
        day: '2-digit',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC'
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
    return digits ? 'tel:+' + digits : 'tel:+22665404628';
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

    // Heure du Burkina Faso = UTC+0 toute l'année.
    var composed = dateValue + 'T' + (timeValue || '00:00') + ':00Z';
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

  // Garde le numéro et le code d'accès du dernier rendez-vous sur cet appareil,
  // pour que le patient puisse revoir sa confirmation.
  function storeLastAppointment(appointmentId, token) {
    try {
      window.localStorage.setItem(LAST_APPOINTMENT_KEY, JSON.stringify({ id: appointmentId, token: token || '' }));
    } catch (error) {
      // Ignore storage failures.
    }
  }

  function readLastAppointment() {
    try {
      var stored = JSON.parse(window.localStorage.getItem(LAST_APPOINTMENT_KEY) || 'null');
      if (stored && stored.id) {
        return { id: sanitize(stored.id), token: sanitize(stored.token) };
      }
    } catch (error) {
      // Ignore storage failures.
    }

    return { id: '', token: '' };
  }

  function formatDate(dateValue) {
    var date = toDate(dateValue);

    if (!date) {
      return escapeHtml(dateValue);
    }

    return escapeHtml(
      date.toLocaleDateString('fr-FR', {
        weekday: 'long',
        day: '2-digit',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC'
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

      var dateField = getDateField(form);
      if (dateField && config.today) {
        dateField.min = config.today;
        if (config.bookingWindowDays) {
          var max = new Date(config.today + 'T00:00:00Z');
          max.setUTCDate(max.getUTCDate() + Number(config.bookingWindowDays));
          dateField.max = max.toISOString().slice(0, 10);
        }
      }

      form.__clinicConfig = config;
      return config;
    } catch (error) {
      // Si l'API est inaccessible, les options statiques du HTML restent en place.
      return null;
    }
  }

  function getDateField(form) {
    return form.querySelector('input[name="appointment_date"], input[name="date"]');
  }

  function getTimeField(form) {
    return form.querySelector('[name="appointment_time"], [name="time"]');
  }

  function getHoursHint(form) {
    var dateField = getDateField(form);
    if (!dateField) {
      return null;
    }

    var hint = form.querySelector('.appointment-hours-hint');
    if (!hint) {
      hint = document.createElement('small');
      hint.className = 'appointment-hours-hint form-text text-muted';
      hint.setAttribute('aria-live', 'polite');
      dateField.parentNode.appendChild(hint);
    }

    return hint;
  }

  function setTimeOptions(select, placeholder, slots) {
    var html = '<option value="">' + escapeHtml(placeholder) + '</option>';

    (slots || []).forEach(function (slot) {
      if (slot.available) {
        html += '<option value="' + escapeHtml(slot.time) + '">' + escapeHtml(slot.time) + '</option>';
      } else if (slot.reason === 'taken') {
        html += '<option value="' + escapeHtml(slot.time) + '" disabled>' + escapeHtml(slot.time) + ' (' + REASON_LABELS.taken + ')</option>';
      }
    });

    select.innerHTML = html;
  }

  var DOCTOR_OFF_TEXT = 'Ce médecin ne consulte pas ce jour-là. Choisissez une autre date ou un autre médecin.';

  function isDoctorOff(slots) {
    var open = (slots || []).filter(function (slot) { return slot.reason !== 'closed' && slot.reason !== 'past'; });
    return open.length > 0 && open.every(function (slot) { return slot.reason === 'doctor_off'; });
  }

  // Interroge le serveur pour proposer uniquement les créneaux libres
  // de la date (et du médecin) choisis.
  async function refreshAvailability(form) {
    var timeField = getTimeField(form);
    var dateField = getDateField(form);

    if (!timeField || timeField.tagName !== 'SELECT' || !dateField) {
      return;
    }

    var hint = getHoursHint(form);
    var dateValue = sanitize(dateField.value);
    var doctor = normalizeChoice(sanitize((form.querySelector('[name="doctor"]') || {}).value), 'choisir un m');
    var previous = sanitize(timeField.value);
    var requestId = (form.__availabilityRequest || 0) + 1;
    form.__availabilityRequest = requestId;

    if (!dateValue) {
      setTimeOptions(timeField, "Choisissez d'abord une date", []);
      if (hint) {
        hint.textContent = '';
      }
      return;
    }

    setTimeOptions(timeField, 'Chargement des créneaux...', []);

    try {
      var url = AVAILABILITY_ENDPOINT + '?date=' + encodeURIComponent(dateValue) +
        (doctor ? '&doctor=' + encodeURIComponent(doctor) : '');
      var result = await requestJson(url, { method: 'GET', headers: { Accept: 'application/json' } });

      if (form.__availabilityRequest !== requestId) {
        return;
      }

      var freeSlots = (result.slots || []).filter(function (slot) { return slot.available; });

      if (!result.open) {
        setTimeOptions(timeField, 'Pas de rendez-vous ce jour-là', []);
        if (hint) {
          hint.textContent = dateValue > result.maxDate
            ? 'Les rendez-vous se prennent jusqu\'au ' + formatDate(result.maxDate) + '.'
            : 'La clinique ne prend pas de rendez-vous ce jour-là. Merci de choisir une autre date.';
        }
        return;
      }

      if (!freeSlots.length) {
        setTimeOptions(timeField, 'Plus de créneau libre ce jour-là', result.slots);
        if (hint) {
          hint.textContent = isDoctorOff(result.slots) ? DOCTOR_OFF_TEXT : 'Horaires ce jour : ' + result.hours + '. Tous les créneaux sont pris ou passés, merci de choisir une autre date.';
        }
        return;
      }

      setTimeOptions(timeField, 'Choisir une heure', result.slots);
      if (previous && freeSlots.some(function (slot) { return slot.time === previous; })) {
        timeField.value = previous;
      }

      if (hint) {
        hint.textContent = 'Horaires ce jour : ' + result.hours + ' · ' + freeSlots.length + ' créneau(x) libre(s).';
      }
    } catch (error) {
      if (form.__availabilityRequest !== requestId) {
        return;
      }

      // Repli: si le serveur ne répond pas, on propose les créneaux de la configuration.
      var config = form.__clinicConfig || {};
      var fallback = (config.timeSlots || []).map(function (time) { return { time: time, available: true }; });
      setTimeOptions(timeField, 'Choisir une heure', fallback);
      if (hint) {
        hint.textContent = 'Impossible de vérifier les créneaux libres pour le moment. La clinique vous confirmera l\'heure.';
      }
    }
  }

  // Branche tout le comportement dynamique sur un formulaire de rendez-vous.
  function attachAppointmentForm(form) {
    if (!form || form.getAttribute('data-appointment-ready') === 'true') {
      return;
    }

    form.setAttribute('data-appointment-ready', 'true');

    var dateField = getDateField(form);
    if (dateField) {
      dateField.min = new Date().toISOString().split('T')[0];
      dateField.addEventListener('change', function () {
        refreshAvailability(form);
      });
    }

    var doctorField = form.querySelector('[name="doctor"]');
    if (doctorField) {
      doctorField.addEventListener('change', function () {
        refreshAvailability(form);
      });
    }

    loadFormConfig(form).then(function () {
      refreshAvailability(form);
    });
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

        storeLastAppointment(result.appointment.id, result.accessToken);
        window.location.href = result.confirmationUrl ||
          'confirmation.html?appointment=' + encodeURIComponent(result.appointment.id) +
          '&token=' + encodeURIComponent(result.accessToken || '');
      } catch (error) {
        showFeedback(form, 'error', getApiErrorMessage(error));
        setSubmitState(form, false);
        // Le créneau a pu être pris entre-temps: on rafraîchit la liste.
        refreshAvailability(form);
      }
    });
  }

  function getRequestedAppointment() {
    var params = new window.URLSearchParams(window.location.search);
    var id = sanitize(params.get('appointment'));
    var token = sanitize(params.get('token'));
    var stored = readLastAppointment();

    if (id) {
      return { id: id, token: token || (stored.id === id ? stored.token : '') };
    }

    return stored;
  }

  async function fetchAppointmentById(appointmentId, token) {
    if (!appointmentId) {
      return null;
    }

    try {
      var result = await requestJson(API_ENDPOINT + '/' + encodeURIComponent(appointmentId) + '?token=' + encodeURIComponent(token || ''), {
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

  // Déplacement ou annulation par le patient, tant que le rendez-vous est à venir.
  function renderPatientActions(container, appointment, token) {
    if (['pending', 'confirmed'].indexOf(appointment.status) === -1 || isPastSlot(appointment.date, appointment.time)) {
      return;
    }

    var box = document.createElement('div');
    box.className = 'mt-5 p-4 gray-bg text-left';
    box.innerHTML =
      '<h4 class="mb-2">Un empêchement ?</h4>' +
      '<p class="mb-3">Déplacez ou annulez votre rendez-vous ici. La clinique verra le changement dans son agenda.</p>' +
      '<div data-feedback class="alert alert-danger" style="display:none;" role="alert"></div>' +
      '<div data-step="start">' +
      '<button type="button" class="btn btn-main btn-round-full mr-2 mb-2" data-go="move">Déplacer</button>' +
      '<button type="button" class="btn btn-main-2 btn-round-full mb-2" data-go="cancel">Annuler le rendez-vous</button></div>' +
      '<div data-step="move" style="display:none;"><div class="row">' +
      '<div class="col-md-6 form-group"><label for="move-date">Nouvelle date</label><input id="move-date" type="date" class="form-control"></div>' +
      '<div class="col-md-6 form-group"><label for="move-time">Nouvelle heure</label><select id="move-time" class="form-control"><option value="">Choisissez d\'abord une date</option></select></div></div>' +
      '<p class="text-muted">La clinique devra confirmer le nouveau créneau.</p>' +
      '<button type="button" class="btn btn-main btn-round-full mr-2 mb-2" data-send="reschedule">Valider le nouveau créneau</button>' +
      '<button type="button" class="btn btn-main-2 btn-round-full mb-2" data-go="start">Retour</button></div>' +
      '<div data-step="cancel" style="display:none;"><p><strong>Annuler définitivement ce rendez-vous ?</strong> Le créneau sera proposé à un autre patient.</p>' +
      '<button type="button" class="btn btn-main-2 btn-round-full mr-2 mb-2" data-send="cancel">Oui, annuler</button>' +
      '<button type="button" class="btn btn-main btn-round-full mb-2" data-go="start">Non, le garder</button></div>';
    container.appendChild(box);

    var feedback = box.querySelector('[data-feedback]');
    var dateField = box.querySelector('#move-date');
    var timeField = box.querySelector('#move-time');
    dateField.min = new Date().toISOString().slice(0, 10);

    function show(message) {
      feedback.textContent = message || '';
      feedback.style.display = message ? 'block' : 'none';
    }

    async function loadTimes() {
      var date = dateField.value;
      if (!date) return;
      setTimeOptions(timeField, 'Chargement des créneaux...', []);
      try {
        var result = await requestJson(AVAILABILITY_ENDPOINT + '?date=' + encodeURIComponent(date) + '&doctor=' + encodeURIComponent(appointment.doctor), {});
        if (date !== dateField.value) return;
        var free = result.slots.some(function (slot) { return slot.available; });
        setTimeOptions(timeField, free ? 'Choisir une heure' : 'Aucun créneau libre ce jour-là', result.slots);
        show(isDoctorOff(result.slots) ? DOCTOR_OFF_TEXT : '');
      } catch (error) {
        setTimeOptions(timeField, 'Créneaux indisponibles', []);
        show(getApiErrorMessage(error));
      }
    }

    dateField.addEventListener('change', loadTimes);
    box.addEventListener('click', async function (event) {
      var go = event.target.getAttribute('data-go');
      if (go) {
        show('');
        box.querySelectorAll('[data-step]').forEach(function (step) {
          step.style.display = step.getAttribute('data-step') === go ? 'block' : 'none';
        });
        return;
      }

      var action = event.target.getAttribute('data-send');
      if (!action) return;
      if (action === 'reschedule' && (!dateField.value || !timeField.value)) {
        show('Choisissez une date et une heure.');
        return;
      }
      event.target.disabled = true;
      try {
        await requestJson(API_ENDPOINT + '/' + encodeURIComponent(appointment.id) + '/' + action, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ token: token, date: dateField.value, time: timeField.value })
        });
        await renderConfirmation();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (error) {
        event.target.disabled = false;
        show(getApiErrorMessage(error));
        if (action === 'reschedule') loadTimes();
      }
    });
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

    var requested = getRequestedAppointment();
    var appointmentId = requested.id;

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
      var appointment = await fetchAppointmentById(appointmentId, requested.token);

      if (!appointment) {
        if (title) {
          title.textContent = 'Rendez-vous introuvable';
        }

        if (message) {
          message.textContent = 'Ce lien de rendez-vous est incomplet ou ne correspond à aucune demande.';
        }

        detailsContainer.innerHTML =
          '<div class="alert alert-warning mb-4" role="alert">' +
          "Le rendez-vous demandé n'existe pas ou a été supprimé." +
          '</div>' +
          '<a href="appoinment.html" class="btn btn-main btn-round-full">Prendre rendez-vous</a>';
        return;
      }

      if (title) {
        title.textContent = appointment.status === 'confirmed'
          ? 'Votre rendez-vous est confirmé'
          : appointment.status === 'cancelled'
            ? 'Votre rendez-vous est annulé'
            : 'Votre demande de rendez-vous est enregistrée';
      }

      if (message) {
        message.textContent = appointment.status === 'pending'
          ? 'La clinique va confirmer votre rendez-vous et peut vous appeler au numéro indiqué. Gardez votre numéro de rendez-vous.'
          : 'Pour toute question, appelez la clinique ou écrivez-lui sur WhatsApp en donnant votre numéro de rendez-vous.';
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
        escapeHtml(STATUS_LABELS[appointment.status] || appointment.status) +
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
      renderPatientActions(detailsContainer, appointment, requested.token);
    } catch (error) {
      if (title) {
        title.textContent = 'Serveur indisponible';
      }

      if (message) {
        message.textContent = getApiErrorMessage(error);
      }

      detailsContainer.innerHTML =
        '<div class="alert alert-danger mb-4" role="alert">' +
        'Le service de rendez-vous ne répond pas pour le moment. Réessayez dans quelques minutes ou appelez la clinique au ' + escapeHtml(CLINIC_PHONE_LABEL) + '.' +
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
