(function () {
  'use strict';

  var CONTACT_ENDPOINT = '/api/contact';
  var NEWSLETTER_ENDPOINT = '/api/newsletter';
  var COMMENT_ENDPOINT = '/api/comments';

  function sanitize(value) {
    return String(value || '').trim();
  }

  function isValidEmail(value) {
    var email = sanitize(value);

    if (!email) {
      return false;
    }

    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  function getApiErrorMessage(error) {
    if (!error) {
      return "Une erreur est survenue pendant l'envoi du formulaire.";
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

    return "Une erreur est survenue pendant l'envoi du formulaire.";
  }

  async function requestJson(url, options) {
    var response;

    try {
      response = await window.fetch(url, options || {});
    } catch (error) {
      throw new Error(
        window.location.protocol === 'file:'
          ? 'Démarrez le serveur avec "node server.js" puis ouvrez le site via http://127.0.0.1:3000.'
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
      throw payload;
    }

    return payload;
  }

  function getSubmitButton(form) {
    return form.querySelector('button[type="submit"], input[type="submit"]');
  }

  function setSubmitState(form, disabled, busyLabel) {
    var submitButton = getSubmitButton(form);

    if (!submitButton) {
      return;
    }

    if (disabled) {
      submitButton.setAttribute('disabled', 'disabled');
      submitButton.setAttribute('data-original-label', submitButton.innerHTML || submitButton.value || '');

      if (submitButton.tagName === 'BUTTON') {
        submitButton.innerHTML = busyLabel;
      } else {
        submitButton.value = busyLabel;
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

  function setAlertState(element, type, message) {
    if (!element) {
      return;
    }

    element.className = 'alert ' + (type === 'success' ? 'alert-success' : 'alert-danger');
    element.textContent = message;
    element.style.display = 'block';
  }

  function createInlineAlert(form, className) {
    var alert = document.createElement('div');
    alert.className = className || 'alert';
    alert.style.display = 'none';
    alert.setAttribute('role', 'alert');
    form.appendChild(alert);
    return alert;
  }

  function ensureNewsletterFeedback(form) {
    var feedback = form.querySelector('.subscribe-feedback');

    if (!feedback) {
      feedback = createInlineAlert(form, 'subscribe-feedback alert mt-3');
    }

    return feedback;
  }

  function ensureCommentFeedback(form) {
    var feedback = form.querySelector('.comment-feedback');

    if (!feedback) {
      feedback = createInlineAlert(form, 'comment-feedback alert mb-4');
      form.insertBefore(feedback, form.firstChild);
    }

    return feedback;
  }

  function ensureSearchFeedback(form) {
    var feedback = form.querySelector('.search-feedback');

    if (!feedback) {
      feedback = document.createElement('p');
      feedback.className = 'search-feedback text-muted mt-2 mb-0';
      feedback.style.display = 'none';
      form.appendChild(feedback);
    }

    return feedback;
  }

  function showSearchFeedback(form, message, success) {
    var feedback = ensureSearchFeedback(form);
    feedback.textContent = message;
    feedback.style.display = 'block';
    feedback.className = 'search-feedback mt-2 mb-0 ' + (success ? 'text-success' : 'text-danger');
  }

  function buildContactPayload(form) {
    var formData = new window.FormData(form);

    return {
      name: sanitize(formData.get('name')),
      email: sanitize(formData.get('email')),
      subject: sanitize(formData.get('subject')),
      phone: sanitize(formData.get('phone')),
      message: sanitize(formData.get('message')),
      sourcePage: window.location.pathname
    };
  }

  function buildNewsletterPayload(form) {
    var emailField = form.querySelector('input[type="email"], input[name="email"]');

    return {
      email: sanitize(emailField && emailField.value),
      sourcePage: window.location.pathname
    };
  }

  function buildCommentPayload(form) {
    var formData = new window.FormData(form);

    return {
      name: sanitize(formData.get('name')),
      email: sanitize(formData.get('mail') || formData.get('email')),
      comment: sanitize(formData.get('comment')),
      sourcePage: window.location.pathname
    };
  }

  function attachContactForm(form) {
    if (!form || form.getAttribute('data-site-form-ready') === 'true') {
      return;
    }

    form.setAttribute('data-site-form-ready', 'true');

    var feedback = form.querySelector('.contact__msg') || createInlineAlert(form, 'contact__msg alert');

    form.addEventListener('submit', async function (event) {
      event.preventDefault();

      var payload = buildContactPayload(form);

      if (!payload.name || !payload.email || !payload.subject || !payload.phone || !payload.message) {
        setAlertState(feedback, 'error', 'Merci de renseigner tous les champs du formulaire de contact.');
        return;
      }

      if (!isValidEmail(payload.email)) {
        setAlertState(feedback, 'error', 'Veuillez renseigner une adresse email valide.');
        return;
      }

      setSubmitState(form, true, 'Envoi en cours...');

      try {
        await requestJson(CONTACT_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8'
          },
          body: JSON.stringify(payload)
        });

        form.reset();
        setAlertState(feedback, 'success', 'Votre message a bien été transmis à la clinique.');
      } catch (error) {
        setAlertState(feedback, 'error', getApiErrorMessage(error));
      } finally {
        setSubmitState(form, false, '');
      }
    });
  }

  function attachNewsletterForms() {
    var forms = document.querySelectorAll('form.subscribe');

    for (var index = 0; index < forms.length; index += 1) {
      (function (form) {
        if (form.getAttribute('data-site-form-ready') === 'true') {
          return;
        }

        form.setAttribute('data-site-form-ready', 'true');

        form.addEventListener('submit', async function (event) {
          event.preventDefault();

          var feedback = ensureNewsletterFeedback(form);
          var payload = buildNewsletterPayload(form);

          if (!payload.email) {
            setAlertState(feedback, 'error', 'Veuillez renseigner votre adresse email.');
            return;
          }

          if (!isValidEmail(payload.email)) {
            setAlertState(feedback, 'error', 'Veuillez renseigner une adresse email valide.');
            return;
          }

          setSubmitState(form, true, 'Envoi...');

          try {
            await requestJson(NEWSLETTER_ENDPOINT, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json; charset=utf-8'
              },
              body: JSON.stringify(payload)
            });

            form.reset();
            setAlertState(feedback, 'success', 'Adresse enregistrée. Merci pour votre inscription.');
          } catch (error) {
            setAlertState(feedback, 'error', getApiErrorMessage(error));
          } finally {
            setSubmitState(form, false, '');
          }
        });
      })(forms[index]);
    }
  }

  function attachCommentForm(form) {
    if (!form || form.getAttribute('data-site-form-ready') === 'true') {
      return;
    }

    form.setAttribute('data-site-form-ready', 'true');

    form.addEventListener('submit', async function (event) {
      event.preventDefault();

      var feedback = ensureCommentFeedback(form);
      var payload = buildCommentPayload(form);

      if (!payload.name || !payload.email || !payload.comment) {
        setAlertState(feedback, 'error', 'Merci de renseigner votre nom, votre email et votre commentaire.');
        return;
      }

      if (!isValidEmail(payload.email)) {
        setAlertState(feedback, 'error', 'Veuillez renseigner une adresse email valide.');
        return;
      }

      setSubmitState(form, true, 'Publication...');

      try {
        await requestJson(COMMENT_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8'
          },
          body: JSON.stringify(payload)
        });

        form.reset();
        setAlertState(feedback, 'success', 'Votre commentaire a bien été reçu. Il sera relu avant publication.');
      } catch (error) {
        setAlertState(feedback, 'error', getApiErrorMessage(error));
      } finally {
        setSubmitState(form, false, '');
      }
    });
  }

  function attachSearchForms() {
    var forms = document.querySelectorAll('form.search-form');

    for (var index = 0; index < forms.length; index += 1) {
      (function (form) {
        if (form.getAttribute('data-site-form-ready') === 'true') {
          return;
        }

        form.setAttribute('data-site-form-ready', 'true');

        form.addEventListener('submit', function (event) {
          event.preventDefault();

          var queryField = form.querySelector('input[type="search"], input[type="text"]');
          var query = sanitize(queryField && queryField.value);

          if (!query) {
            showSearchFeedback(form, 'Saisissez un terme à rechercher dans cette page.', false);
            return;
          }

          var pageText = sanitize((document.body && (document.body.innerText || document.body.textContent)) || '').toLowerCase();
          var foundInPage = pageText.indexOf(query.toLowerCase()) !== -1;

          if (typeof window.find === 'function') {
            window.find(query, false, false, true, false, true, false);
          }

          if (foundInPage) {
            showSearchFeedback(form, 'Le terme a été repéré dans la page. Utilisez F3 pour naviguer entre les occurrences.', true);
            return;
          }

          showSearchFeedback(form, 'Aucun résultat trouvé dans cette page.', false);
        });
      })(forms[index]);
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    attachContactForm(document.getElementById('contact-form'));
    attachNewsletterForms();
    attachCommentForm(document.getElementById('comment-form'));
    attachSearchForms();
  });
})();
