"use strict";

const { AppError, cleanString } = require("./http");

const CUSTOMER_STATUSES = ["active", "inactive", "suspended", "archived"];
const KYC_STATUSES = ["pending", "submitted", "under_review", "verified", "rejected", "expired"];
const KYC_CATEGORIES = [
  "national_id", "passport", "business_registration", "employment",
  "proof_of_address", "bank_statement", "guarantor_document", "other"
];
const ALLOWED_FILE_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

function requiredString(value, field, max = 200) {
  const text = cleanString(value, max, field);
  if (!text) throw new AppError("invalid-argument", `${field} is required.`);
  return text;
}

function optionalString(value, field, max = 300) {
  return cleanString(value == null ? "" : value, max, field);
}

function email(value, required = false) {
  const text = optionalString(value, "email", 254).toLowerCase();
  if (!text) {
    if (required) throw new AppError("invalid-argument", "Email is required.");
    return "";
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw new AppError("invalid-argument", "Invalid email address.");
  return text;
}

function phone(value, field = "phone", required = false) {
  const text = optionalString(value, field, 30).replace(/[\s()-]/g, "");
  if (!text) {
    if (required) throw new AppError("invalid-argument", `${field} is required.`);
    return "";
  }
  if (!/^\+?[0-9]{9,15}$/.test(text)) {
    throw new AppError("invalid-argument", `${field} must be a valid telephone number.`);
  }
  return text;
}

function dateOnly(value, field, required = false) {
  const text = optionalString(value, field, 10);
  if (!text) {
    if (required) throw new AppError("invalid-argument", `${field} is required.`);
    return "";
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || isNaN(new Date(text + "T00:00:00Z").getTime())) {
    throw new AppError("invalid-argument", `${field} must be in YYYY-MM-DD format.`);
  }
  return text;
}

function enumValue(value, allowed, field, required = false) {
  const text = optionalString(value, field, 60);
  if (!text) {
    if (required) throw new AppError("invalid-argument", `${field} is required.`);
    return "";
  }
  if (!allowed.includes(text)) {
    throw new AppError("invalid-argument", `Invalid ${field}. Allowed: ${allowed.join(", ")}.`);
  }
  return text;
}

/** UGX whole-shilling amount validation: strict integer, bounded, positive by default. */
function amountUnits(value, field = "Amount", { allowZero = false, max = 1_000_000_000_000 } = {}) {
  const raw = String(value == null ? "" : value).replace(/,/g, "").trim();
  if (!/^\d+$/.test(raw)) throw new AppError("invalid-argument", `${field} must be a whole UGX amount (no decimals).`);
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num > max || (num === 0 && !allowZero)) {
    throw new AppError("invalid-argument", allowZero
      ? `${field} must be between 0 and ${max} UGX.`
      : `${field} must be between 1 and ${max} UGX.`);
  }
  return num;
}

/** Basis points: 100 = 1%, 2500 = 25%. */
function rateBps(value, field = "Annual interest rate", { max = 10000, allowZero = true } = {}) {
  const raw = String(value == null ? "" : value).trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new AppError("invalid-argument", `${field} must be a numeric percentage.`);
  const num = Math.round(Number(raw) * 100);
  if (!Number.isSafeInteger(num) || num < 0 || num > max || (num === 0 && !allowZero)) {
    throw new AppError("invalid-argument", `${field} is out of range.`);
  }
  return num;
}

function validateCustomerPayload(data, { partial = false } = {}) {
  const fields = {};
  const check = (key, fn) => {
    if (data[key] !== undefined || !partial) fields[key] = fn(data[key]);
  };
  check("firstName", v => requiredString(v, "First name", 100));
  check("middleName", v => optionalString(v, "Middle name", 100));
  check("lastName", v => requiredString(v, "Last name", 100));
  check("gender", v => enumValue(v, ["female", "male", "other", "prefer_not_to_say"], "Gender"));
  check("dateOfBirth", v => dateOnly(v, "Date of birth"));
  check("nationality", v => optionalString(v, "Nationality", 80) || "Ugandan");
  check("nin", v => optionalString(v, "National Identification Number", 40));
  check("passportNumber", v => optionalString(v, "Passport number", 40));
  check("phone", v => phone(v, "Telephone number", true));
  check("alternativePhone", v => phone(v, "Alternative telephone number"));
  check("email", v => email(v, false));
  check("residentialAddress", v => optionalString(v, "Residential address", 300));
  check("district", v => optionalString(v, "District", 100));
  check("occupation", v => optionalString(v, "Occupation", 120));
  check("employerOrBusiness", v => optionalString(v, "Employer or business name", 200));
  check("nextOfKin", v => optionalString(v, "Next of kin", 200));
  check("nextOfKinContact", v => phone(v, "Next-of-kin contact"));
  check("status", v => enumValue(v, CUSTOMER_STATUSES, "Customer status") || "active");
  check("assignedOfficerId", v => optionalString(v, "Assigned loan officer", 150));
  check("branchId", v => optionalString(v, "Branch", 100));

  if (!partial && !fields.nin && !fields.passportNumber && !fields.phone) {
    throw new AppError("invalid-argument", "Provide at least an identification number or phone number.");
  }
  if (fields.dateOfBirth) {
    const dob = new Date(fields.dateOfBirth + "T00:00:00Z");
    if (dob > new Date()) throw new AppError("invalid-argument", "Date of birth cannot be in the future.");
  }
  return fields;
}

function validateUploadTicket(data) {
  const folder = requiredString(data.folder, "Upload folder", 80);
  const relatedId = requiredString(data.relatedId, "Related record ID", 150);
  const fileName = requiredString(data.fileName, "File name", 200).replace(/[\\/]/g, "_");
  const contentType = requiredString(data.contentType, "Content type", 100);
  const size = Math.round(Number(data.size) || 0);
  const purpose = optionalString(data.purpose, "Purpose", 80) || "attachment";

  if (!ALLOWED_FILE_TYPES.includes(contentType)) {
    throw new AppError("invalid-argument", "Only JPG, JPEG, PNG, WebP and PDF files are allowed.");
  }
  const limit = contentType === "application/pdf" ? MAX_FILE_BYTES : MAX_IMAGE_BYTES;
  if (size <= 0 || size > limit) {
    throw new AppError("invalid-argument", `File size must be between 1 byte and ${Math.round(limit / 1024 / 1024)} MB.`);
  }
  if (!/^[\w.\- ]+$/.test(fileName)) {
    throw new AppError("invalid-argument", "File name contains invalid characters.");
  }
  return { folder, relatedId, fileName, contentType, size, purpose };
}

module.exports = {
  CUSTOMER_STATUSES, KYC_STATUSES, KYC_CATEGORIES,
  ALLOWED_FILE_TYPES, MAX_FILE_BYTES, MAX_IMAGE_BYTES,
  requiredString, optionalString, email, phone, dateOnly, enumValue,
  amountUnits, rateBps, validateCustomerPayload, validateUploadTicket
};
