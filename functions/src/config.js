"use strict";

const OCSON_REGION = process.env.OCSON_REGION || "us-central1";
const TIMEZONE = "Africa/Kampala";
const CURRENCY = "UGX";
const DATE_FORMAT = "DD/MM/YYYY";
const MAX_ITEMS = 2000; // Bounded read limit for dashboard/report aggregations.

const PERMISSIONS = [
  "view_records",
  "create_records",
  "edit_records",
  "archive_records",
  "approve_transactions",
  "disburse_loans",
  "receive_repayments",
  "process_savings_withdrawals",
  "view_financial_reports",
  "manage_users",
  "change_settings",
  "access_confidential_documents",
  "manage_branches",
  "reverse_transactions",
  "view_audit_logs"
];

const DEFAULT_ROLES = {
  super_admin: { label: "Super Administrator", permissions: [...PERMISSIONS] },
  manager: {
    label: "Manager",
    permissions: [
      "view_records", "create_records", "edit_records", "archive_records",
      "approve_transactions", "disburse_loans", "receive_repayments",
      "process_savings_withdrawals", "view_financial_reports",
      "access_confidential_documents", "view_audit_logs"
    ]
  },
  accountant: {
    label: "Accountant",
    permissions: [
      "view_records", "create_records", "edit_records", "approve_transactions",
      "view_financial_reports", "access_confidential_documents", "view_audit_logs"
    ]
  },
  loan_officer: {
    label: "Loan Officer",
    permissions: ["view_records", "create_records", "edit_records", "access_confidential_documents"]
  },
  cashier: {
    label: "Cashier/Teller",
    permissions: ["view_records", "create_records", "receive_repayments", "process_savings_withdrawals"]
  },
  auditor: {
    label: "Auditor",
    permissions: ["view_records", "view_financial_reports", "access_confidential_documents", "view_audit_logs"]
  }
};

module.exports = {
  OCSON_REGION, TIMEZONE, CURRENCY, DATE_FORMAT, MAX_ITEMS,
  PERMISSIONS, DEFAULT_ROLES, runtimeOptions: { region: OCSON_REGION, memory: "512MiB", timeoutSeconds: 120 }
};
