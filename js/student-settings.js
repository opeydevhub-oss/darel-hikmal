/* Student-owned password settings for Darel Hikmah International Academy. */
(function (global) {
  "use strict";
  function client() {
    return global.SupabaseClient && global.SupabaseClient.isConfigured()
      ? global.SupabaseClient.getClient() : null;
  }
  function markup() {
    return '<section class="panel admin-settings" id="panel-student-account-settings" data-dash-panel="student-account-settings" aria-labelledby="heading-student-account-settings" tabindex="-1" hidden>' +
      '<div class="panel__head"><div><span class="eyebrow">Your account</span><h2 id="heading-student-account-settings">Account &amp; password</h2><p>Your student number and login email are your permanent school login. You can change your password here at any time.</p></div></div>' +
      '<section class="admin-settings__section"><h3>Sign-in details</h3>' +
      '<div class="admin-settings__account"><div><span class="admin-settings__label">Permanent login email</span><strong data-student-account-email>Loading…</strong></div><div><span class="admin-settings__label">Account</span><strong>Active student account</strong></div></div>' +
      '<form data-student-password-form class="admin-settings__form"><h4>Change your password</h4>' +
      '<label>Current password<input class="form-control" type="password" name="currentPassword" autocomplete="current-password" required></label>' +
      '<label>New password<input class="form-control" type="password" name="newPassword" minlength="8" autocomplete="new-password" required></label>' +
      '<label>Confirm new password<input class="form-control" type="password" name="confirmPassword" minlength="8" autocomplete="new-password" required></label>' +
      '<p class="form-field__hint">Use at least 8 characters. Your current password is checked before the new one is saved.</p>' +
      '<button class="btn btn--primary" type="submit">Change password</button><div data-student-password-message class="notice" role="status" aria-live="polite" hidden></div></form></section>' +
      '<p class="muted">Forgot your password? Contact the school office. An authorised administrator can reset it while keeping your student number and login account.</p>' +
      '</section>';
  }
  function init() {
    var c = client();
    var email = document.querySelector("[data-student-account-email]");
    var form = document.querySelector("[data-student-password-form]");
    var message = document.querySelector("[data-student-password-message]");
    if (!form || !message) return;
    function show(text, kind) {
      message.hidden = false;
      message.className = "notice notice--" + kind;
      message.textContent = text;
    }
    if (!c) {
      if (email) email.textContent = "Account service unavailable";
      show("The school sign-in service is not available. Refresh the page and try again.", "error");
      return;
    }
    c.auth.getUser().then(function (result) {
      if (result.error || !result.data || !result.data.user) {
        if (email) email.textContent = "Not signed in";
        return;
      }
      if (email) email.textContent = result.data.user.email || "School login";
    }).catch(function () {
      if (email) email.textContent = "Could not load login email";
    });
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var current = form.elements.currentPassword.value;
      var next = form.elements.newPassword.value;
      var confirm = form.elements.confirmPassword.value;
      if (next.length < 8) { show("Your new password must contain at least 8 characters.", "error"); return; }
      if (next !== confirm) { show("The new password and confirmation do not match.", "error"); return; }
      if (next === current) { show("Choose a password that is different from your current password.", "error"); return; }
      var button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      button.textContent = "Updating password…";
      show("Checking your current password and updating your account…", "info");
      c.auth.updateUser({ password: next, current_password: current }).then(function (response) {
        if (response.error) throw response.error;
        form.reset();
        show("Your password has been changed. Your student number and login email have not changed.", "success");
      }).catch(function (error) {
        show(error && error.message ? error.message : "The password could not be changed. Check your current password and try again.", "error");
      }).finally(function () {
        button.disabled = false;
        button.textContent = "Change password";
      });
    });
  }
  global.StudentSettings = { markup: markup, init: init };
})(window);
