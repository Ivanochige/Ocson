/**
 * Ocson — Role-based access control (client UI gating only).
 * Authoritative enforcement is performed by Cloud Functions + Firestore/Storage Rules.
 */
(function (global) {
  "use strict";

  const ROLES = ["super_admin", "manager", "accountant", "loan_officer", "cashier", "auditor"];

  const PERMISSION_LABELS = {
    view_records: "View records",
    create_records: "Create records",
    edit_records: "Edit records",
    archive_records: "Archive records",
    approve_transactions: "Approve transactions",
    disburse_loans: "Disburse loans",
    receive_repayments: "Receive repayments",
    process_savings_withdrawals: "Process savings withdrawals",
    view_financial_reports: "View financial reports",
    manage_users: "Manage users",
    change_settings: "Change system settings",
    access_confidential_documents: "Access confidential documents",
    manage_branches: "Manage branches",
    reverse_transactions: "Reverse financial transactions",
    view_audit_logs: "View audit logs"
  };

  let current = { role: null, permissions: [], custom: false };

  function setSession(session) {
    current = {
      role: (session && session.role) || null,
      permissions: Array.isArray(session && session.permissions) ? session.permissions : [],
      custom: Boolean(session && session.custom)
    };
  }

  function has(permission) {
    if (current.role === "super_admin") return true;
    return current.permissions.includes(permission);
  }

  function hasAny(list) { return list.some(has); }
  function role() { return current.role; }
  function isSuperAdmin() { return current.role === "super_admin"; }

  const ROLE_LABELS = {
    super_admin: "Super Administrator",
    manager: "Manager",
    accountant: "Accountant",
    loan_officer: "Loan Officer",
    cashier: "Cashier/Teller",
    auditor: "Auditor"
  };

  function labelForRole(value) { return ROLE_LABELS[value] || value || "Unassigned"; }

  const NAV_ITEMS = [
    { id: "dashboard", label: "Dashboard", href: "dashboard.html", icon: "layout-dashboard", permission: "view_records" },
    { id: "customers", label: "Customers", href: "customers.html", icon: "users", permission: "view_records" },
    { id: "savings", label: "Savings", href: "savings.html", icon: "piggy-bank", permission: "view_records" },
    { id: "loans", label: "Loans", href: "loans.html", icon: "banknote", permission: "view_records" },
    { id: "group-lending", label: "Group Lending", href: "group-lending.html", icon: "users-round", permission: "view_records" },
    { id: "repayments", label: "Repayments", href: "repayments.html", icon: "arrow-down-left", permission: "view_records" },
    { id: "accounting", label: "Accounting", href: "accounting.html", icon: "book-open", permission: "view_records" },
    { id: "expenses", label: "Expenses", href: "expenses.html", icon: "receipt", permission: "view_records" },
    { id: "transactions", label: "Transactions", href: "transactions.html", icon: "arrow-left-right", permission: "view_records" },
    { id: "reconciliation", label: "Reconciliation", href: "reconciliation.html", icon: "scale", permission: "view_records" },
    { id: "reports", label: "Reports", href: "reports.html", icon: "chart-column", permission: "view_financial_reports" },
    { id: "users", label: "Users & Roles", href: "roles.html", icon: "shield-check", permission: "manage_users" },
    { id: "settings", label: "System Settings", href: "settings.html", icon: "settings", permission: "change_settings" }
  ];

  function applyGating(root = document) {
    global.OcsonUtils.qsa("[data-permission]", root).forEach(el => {
      const required = el.dataset.permission;
      const allowed = has(required);
      el.hidden = !allowed;
      if (!allowed) el.setAttribute("aria-disabled", "true");
    });
  }

  global.OcsonPermissions = {
    ROLES, ROLE_LABELS, PERMISSION_LABELS, NAV_ITEMS,
    setSession, has, hasAny, role, isSuperAdmin, labelForRole, applyGating
  };
})(window);
