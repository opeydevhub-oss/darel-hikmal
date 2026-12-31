/* Admin-only account and dashboard preferences. Personal preferences stay in this browser;
   passwords are updated through Supabase Auth and never written to school tables. */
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
    try { return Object.assign({}, defaults, JSON.parse(localStorage.getItem(storageKey()) || "{}")); }
    catch (e) { return Object.assign({}, defaults); }
  }
  function savePrefs(prefs) {
    try { localStorage.setItem(storageKey(), JSON.stringify(prefs)); } catch (e) {}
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
  window.AdminSettings = {
    markup: function () {
      return '<section class="panel admin-settings" id="panel-admin-settings" data-dash-panel="admin-settings" aria-labelledby="heading-admin-settings" tabindex="-1" hidden>' +
        '<div class="panel__head"><div><h2 id="heading-admin-settings">Settings</h2><p>Manage your account and choose how the dashboard looks and feels.</p></div></div>' +
        '<section class="admin-settings__section"><h3>Account</h3><p class="muted">Your account details and sign-in security.</p>' +
        '<div class="admin-settings__account"><div><span class="admin-settings__label">Signed-in email</span><strong data-admin-settings-email>Loading…</strong></div><div><span class="admin-settings__label">Account status</span><strong>Signed in</strong></div></div>' +
        '<form data-admin-password-form class="admin-settings__form"><h4>Change password</h4>' +
        '<label>New password<input class="form-control" type="password" name="newPassword" minlength="8" autocomplete="new-password" required></label>' +
        '<label>Confirm new password<input class="form-control" type="password" name="confirmPassword" minlength="8" autocomplete="new-password" required></label>' +
        '<p class="form-field__hint">Use at least 8 characters. Your password is handled securely by the school sign-in service.</p>' +
        '<button class="btn btn--primary" type="submit">Update password</button><div data-admin-password-message class="notice" role="status" hidden></div></form></section>' +
        '<section class="admin-settings__section"><h3>Appearance</h3><p class="muted">These choices affect only your dashboard view on this device.</p>' +
        '<div class="admin-settings__choices"><label>Theme<select class="form-control" data-admin-pref="theme"><option value="light">Light mode</option><option value="dark">Dark mode</option></select></label>' +
        '<label>Display density<select class="form-control" data-admin-pref="density"><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>' +
        '<label>Motion effects<select class="form-control" data-admin-pref="motion"><option value="full">Standard</option><option value="reduced">Reduced motion</option></select></label></div>' +
        '<div class="btn-row mt-1"><button class="btn btn--outline-navy btn--small" type="button" data-admin-reset-prefs>Reset display preferences</button></div>' +
        '<p class="form-field__hint">Display preferences are saved in this browser only. They do not change school records or other users’ dashboards.</p></section>' +
        '<section class="admin-settings__section"><h3>School data and permissions</h3><p>Your role and access permissions are managed by the school system administrator. These settings do not change student records, admissions, fees, results, staff records or school-wide settings.</p></section>' +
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
          savePrefs(prefs);
          applyPrefs(prefs);
        });
      });
      var reset = document.querySelector("[data-admin-reset-prefs]");
      if (reset) reset.addEventListener("click", function () {
        prefs = Object.assign({}, defaults);
        savePrefs(prefs); applyPrefs(prefs);
        document.querySelectorAll("[data-admin-pref]").forEach(function (el) {
          el.value = prefs[el.getAttribute("data-admin-pref")];
        });
      });
      if (!c) return;
      c.auth.getUser().then(function (res) {
        if (res.error || !res.data || !res.data.user) return;
        userId = res.data.user.id;
        var email = document.querySelector("[data-admin-settings-email]");
        if (email) email.textContent = res.data.user.email || "Not available";
        var saved = readPrefs();
        applyPrefs(saved);
        document.querySelectorAll("[data-admin-pref]").forEach(function (el) {
          el.value = saved[el.getAttribute("data-admin-pref")];
        });
      });
      var form = document.querySelector("[data-admin-password-form]");
      if (form) form.addEventListener("submit", function (event) {
        event.preventDefault();
        var next = form.elements.newPassword.value;
        var confirm = form.elements.confirmPassword.value;
        var result = form.querySelector("[data-admin-password-message]");
        if (next.length < 8) return message(result, "Choose a password with at least 8 characters.", "error");
        if (next !== confirm) return message(result, "The passwords do not match. Please check and try again.", "error");
        if (!c.auth.getUser) return message(result, "The account service is unavailable. Please try again later.", "error");
        var submit = form.querySelector('button[type="submit"]');
        submit.disabled = true; submit.textContent = "Updating…";
        c.auth.updateUser({ password: next }).then(function (response) {
          if (response.error) throw response.error;
          form.reset();
          message(result, "Your password has been updated successfully. Use the new password next time you sign in.", "ok");
        }).catch(function (error) {
          message(result, error && error.message ? error.message : "We could not update your password. Please try again.", "error");
        }).finally(function () {
          submit.disabled = false; submit.textContent = "Update password";
        });
      });
    }
  };
})();