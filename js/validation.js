/**
 * Ocson — client-side form validation helpers.
 * Server-side validation in Cloud Functions remains authoritative.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;

  function setFieldError(field, message) {
    if (!field) return;
    const errorId = `${field.id || field.name}-error`;
    let error = document.getElementById(errorId);
    if (message) {
      field.setAttribute("aria-invalid", "true");
      if (!error) {
        error = document.createElement("small");
        error.id = errorId;
        error.className = "field-error";
        error.setAttribute("role", "alert");
        field.insertAdjacentElement("afterend", error);
      }
      error.textContent = message;
    } else {
      field.removeAttribute("aria-invalid");
      if (error) error.remove();
    }
  }

  function validateForm(form) {
    let valid = true;
    let firstInvalid = null;
    U.qsa("[required]", form).forEach(field => {
      const value = String(field.value || "").trim();
      let message = "";
      if (!value) message = "This field is required.";
      else if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) message = "Enter a valid email address.";
      else if (field.dataset.minAmount && U.toAmountUnits(value) < Number(field.dataset.minAmount)) {
        message = `Minimum amount is ${U.formatMoney(field.dataset.minAmount)}.`;
      }
      setFieldError(field, message);
      if (message) { valid = false; firstInvalid = firstInvalid || field; }
    });
    if (firstInvalid) firstInvalid.focus();
    return valid;
  }

  function clearErrors(form) { U.qsa("[required]", form).forEach(f => setFieldError(f, "")); }

  global.OcsonValidation = { validateForm, clearErrors, setFieldError };
})(window);
