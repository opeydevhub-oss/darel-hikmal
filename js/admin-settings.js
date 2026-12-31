/* Admin-only account and dashboard preferences.
   Personal preferences stay in this browser; passwords are updated through
   Supabase Auth and never written to school tables. */
(function () {
  "use strict";

  var client = function () {
    return window.SupabaseClient && window.SupabaseClient.getClient
      ? window.SupabaseClient.getClient() : null;
  };
  var userId = "";
  var storageKey = function () { return "dhia-admin-settings-" + (userId || "guest"); };
  var defaults = { theme: "light", density: "comfortable", motion: "full" };

  function readPrefs() {
    try {
      var saved = JSON.parse(localStorage.getItem(storageKey()) || "{}");
      var prefs = Object.assign({}, defaults, saved && typeof saved === "object" ? saved : {});
      prefs.theme = prefs.theme === "dark" ? "dark" : "light";
      prefs.density = prefs.density === "compact" ? "compact" : "comfortable";
      prefs.motion = prefs.motion === "reduced" ? "reduced" : "full";
      return prefs;
    } catch (e) {
      return Object.assign({}, defaults);
    }
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(storageKey(), JSON.stringify(prefs));
      return true;
    } catch (e) {
      return false;
    }
  }

  function applyPrefs(prefs) {
    document.documentElement.setAttribute("data-admin-theme", prefs.theme);
    document.documentElement.setAttribute("data-admin-density", prefs.density);
    document.documentElement.setAttribute("data-admin-motion", prefs.motion);
  }

  function message(el, text, type) {
    if (!el) return;
    el.hidden = false;
    el.className = "notice admin-settings-message notice--" + (type || "info");
    el.textContent = text;
  }

  function passwordError(error) {
    var code = String(error && (error.code || error.name) || "").toLowerCase();
    if (code.indexOf("reauth") !== -1 || code.indexOf("session") !== -1) {
      return "For security, sign out and sign in again before changing your password.";
    }
    if (code.indexOf("invalid") !== -1 || code.indexOf("credential") !== -1) {
      return "Your current password was not accepted. Check it and try again.";
    }
    return error && error.message
      ? error.message
      : "We could not update your password. Please try again.";
  }

  window.AdminSettings = {
    markup: function () {
      return '<section class="panel admin-settings" id="panel-admin-settings" data-dash-panel="admin-settings" aria-labelledby="heading-admin-settings" tabindex="-1" hidden>' +
        '<div class="panel__head"><div><h2 id="heading-admin-settings">Settings</h2><p>Manage your sign-in security and choose how your dashboard looks and feels.</p></div></div>' +
        '<section class="admin-settings__section"><h3>Account and security</h3><p class="muted">Your account details and sign-in security.</p>' +
        '<div class="admin-settings__account"><div><span class="admin-settings__label">Signed-in email</span><strong data-admin-settings-email>Loading…</strong></div><div><span class="admin-settings__label">Account status</span><strong>Signed in</strong></div></div>' +
        '<form data-admin-password-form class="admin-settings__form"><h4>Change password</h4>' +
        '<label>Current password<input class="form-control" type="password" name="currentPassword" autocomplete="current-password" required></label>' +
        '<label>New password<input class="form-control" type="password" name="newPassword" minlength="8" autocomplete="new-password" required></label>' +
        '<label>Confirm new password<input class="form-control" type="password" name="confirmPassword" minlength="8" autocomplete="new-password" required></label>' +
        '<p class="form-field__hint">Use at least 8 characters. Your current password is checked by the sign-in service before the new one is saved.</p>' +
        '<button class="btn btn--primary" type="submit">Update password</button><div data-admin-password-message class="notice" role="status" hidden></div></form></section>' +
        '<section class="admin-settings__section"><h3>Dashboard appearance</h3><p class="muted">These choices affect only your dashboard view on this device.</p>' +
        '<div class="admin-settings__choices"><label>Theme<select class="form-control" data-admin-pref="theme"><option value="light">Light mode</option><option value="dark">Dark mode</option></select></label>' +
        '<label>Display density<select class="form-control" data-admin-pref="density"><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>' +
        '<label>Motion effects<select class="form-control" data-admin-pref="motion"><option value="full">Standard</option><option value="reduced">Reduced motion</option></select></label></div>' +
        '<div class="btn-row mt-1"><button class="btn btn--outline-navy btn--small" type="button" data-admin-reset-prefs>Restore dashboard defaults</button></div>' +
        '<div data-admin-prefs-message class="notice admin-settings-message" role="status" hidden></div>' +
        '<p class="form-field__hint">Appearance preferences are saved in this browser for your account. They do not change school records or another administrator’s dashboard.</p></section>' +
        '<section class="admin-settings__section"><h3>School data and permissions</h3><p>Your role and access permissions are managed by the school system administrator. These personal settings cannot reset student records, admissions, fees, results, staff records or school-wide settings.</p></section>' +
        '</section>';
    },

    init: function () {
      var c = client();
      var prefs = readPrefs();
      applyPrefs(prefs);

      document.querySelectorAll("[data-admin-pref]").forEach(function (select) {
        select.value = prefs[select.getAttribute("data-admin-pref")] || defaults[select.getAttribute("data-admin-pref")];
        select.addEventListener("change", function () {
          prefs[select.getAttribute("data-admin-pref")] = select.value;
          var saved = savePrefs(prefs);
          applyPrefs(prefs);
          if (!saved) {
            message(prefsMessage, "This setting is active for now, but the browser could not save it for next time.", "error");
          } else {
            message(prefsMessage, "Dashboard preference saved.", "ok");
          }
        });
      });

      var reset = document.querySelector("[data-admin-reset-prefs]");
      var prefsMessage = document.querySelector("[data-admin-prefs-message]");
      if (reset) reset.addEventListener("click", function () {
        prefs = Object.assign({}, defaults);
        var saved = savePrefs(prefs);
        applyPrefs(prefs);
        document.querySelectorAll("[data-admin-pref]").forEach(function (el) {
          el.value = prefs[el.getAttribute("data-admin-pref")];
        });
        message(
          prefsMessage,
          saved
            ? "Dashboard appearance has been restored to its defaults."
            : "Default appearance is active for now, but the browser could not save it for next time.",
          saved ? "ok" : "error"
        );
      });

      if (!c) return;

      c.auth.getUser().then(function (res) {
        if (res.error || !res.data || !res.data.user) {
          var unavailableEmail = document.querySelector("[data-admin-settings-email]");
          if (unavailableEmail) unavailableEmail.textContent = "Account details unavailable. Refresh or sign in again.";
          return;
        }
        userId = res.data.user.id;
        var email = document.querySelector("[data-admin-settings-email]");
        if (email) email.textContent = res.data.user.email || "Not available";

        /* Rebind the existing preference handlers to the signed-in user's saved
           values so a change to one control never overwrites another setting. */
        prefs = readPrefs();
        applyPrefs(prefs);
        document.querySelectorAll("[data-admin-pref]").forEach(function (el) {
          el.value = prefs[el.getAttribute("data-admin-pref")];
        });
      }).catch(function () {
        var email = document.querySelector("[data-admin-settings-email]");
        if (email) email.textContent = "Could not load account details. Refresh or sign in again.";
      });

      var form = document.querySelector("[data-admin-password-form]");
      if (form) form.addEventListener("submit", function (event) {
        event.preventDefault();
        var current = form.elements.currentPassword.value;
        var next = form.elements.newPassword.value;
        var confirm = form.elements.confirmPassword.value;
        var result = form.querySelector("[data-admin-password-message]");

        if (!current) return message(result, "Enter your current password to continue.", "error");
        if (next.length < 8) return message(result, "Choose a new password with at least 8 characters.", "error");
        if (next !== confirm) return message(result, "The new passwords do not match. Please check and try again.", "error");
        if (current === next) return message(result, "Choose a new password that is different from your current password.", "error");
        if (!c.auth || typeof c.auth.updateUser !== "function") {
          return message(result, "The account service is unavailable. Please try again later.", "error");
        }

        var submit = form.querySelector('button[type="submit"]');
        submit.disabled = true;
        submit.textContent = "Updating…";

        c.auth.getUser().then(function (auth) {
          if (auth.error) throw auth.error;
          if (!auth.data || !auth.data.user) throw new Error("Your session has expired. Sign in again.");
          return c.auth.updateUser({ current_password: current, password: next });
        }).then(function (response) {
          if (response.error) throw response.error;
          form.reset();
          message(result, "Your password has been updated successfully. Use the new password next time you sign in.", "ok");
        }).catch(function (error) {
          message(result, passwordError(error), "error");
        }).finally(function () {
          submit.disabled = false;
          submit.textContent = "Update password";
        });
      });
    }
  };
})();
