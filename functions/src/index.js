/**
 * Ocson — Firebase Cloud Functions entry point.
 * All privileged financial operations are enforced server-side.
 */
const { setGlobalOptions } = require("firebase-functions/v2");
const { initializeApp } = require("firebase-admin/app");
const { OCSON_REGION } = require("./config");

setGlobalOptions({ region: OCSON_REGION, maxInstances: 20 });
initializeApp();

// Phase 1 — Foundation
const { getPublicOrganisationProfile, bootstrapFirstAdmin } = require("./settings");
const { getMySession, recordLoginActivity } = require("./auth");
const { getDashboardData } = require("./reports/dashboard");
const { getNotifications, markNotificationRead } = require("./notifications");

// Phase 2 — Customer management, KYC and documents
const {
  createCustomer, updateCustomer, changeCustomerStatus,
  searchCustomers, getCustomerProfile, getCustomerStatement
} = require("./customers");
const { reviewKycDocument, getKycQueue, recordCustomerCommunication } = require("./kyc");
const { createUploadTicket, completeUpload, getDocumentDownloadUrl, getStaffDocuments, removeDocument } = require("./documents");

// Phase 3 — Savings management
const {
  createSavingsProduct, updateSavingsProduct, listSavingsProducts,
  openSavingsAccount, recordSavingsDeposit, recordSavingsWithdrawal,
  postSavingsInterest, reverseSavingsTransaction,
  getSavingsAccount, searchSavingsAccounts, getSavingsStatement, getSavingsReceipt
} = require("./savings");

// Phase 4 — Individual lending
const {
  createLoanProduct, updateLoanProduct, listLoanProducts,
  createLoanApplication, assessLoanApplication, approveLoanApplication,
  rejectLoanApplication, searchLoanApplications,
  addGuarantor, addCollateral, releaseCollateral, getLoanCollateralAndGuarantors,
  disburseLoan, recordLoanRepayment, reverseLoanRepayment,
  getLoan, searchLoans, getLoanStatement, getLoanRepaymentReceipt,
  searchLoanRepayments, getLoanAgreementData, createGoogleDocsLoanAgreement
} = require("./loans");

// Phase 5 — Group lending
const {
  createGroup, updateGroup, searchGroups,
  addGroupMember, removeGroupMember, recordGroupMeeting,
  recordGroupSavingsDeposit, recordGroupSavingsWithdrawal, reverseGroupSavingsContribution,
  createGroupLoanApplication, assessGroupLoanApplication, approveGroupLoanApplication,
  rejectGroupLoanApplication, searchGroupLoanApplications,
  disburseGroupLoan, getGroup, getGroupLoanAllocations, getGroupStatement
} = require("./group-lending");

// Phase 6 — Double-entry accounting, cashbook, expenses and reconciliation
const {
  seedChartOfAccounts, createAccount, updateAccount, listChartOfAccounts,
  createAccountingPeriod, closeAccountingPeriod, listAccountingPeriods,
  createCashAccount, createBankAccount, listCashAndBankAccounts,
  postJournalEntry, reverseJournalEntry, getJournalEntry, searchJournalEntries,
  getGeneralLedger, getTrialBalance, getFinancialStatements, getCashbook,
  recordExpense, searchExpenses, attachExpenseReceipt,
  recordBankReconciliation, getBankReconciliations
} = require("./accounting");

// Phase 7 — Reports, exports and transactional email
const {
  getPortfolioReport, getSavingsReport, getArrearsReport, getGroupReport,
  getCashflowReport, getJournalReport, exportReport
} = require("./reports");
const {
  getEmailProviderStatus, queueCustomerEmail, getEmailQueue, sendQueuedEmails
} = require("./notifications/email");

// Phase 8 — System settings, dynamic branding, roles/users and audit
const {
  getSystemSettings, updateOrganisationBranding, clearOrganisationLogo, updateSystemSettings,
  createCustomRole, updateCustomRole, deleteCustomRole,
  listUsers, updateUserRole, setUserActive,
  getBranches, createBranch, updateBranch,
  getNumberingSeries, getAuditLogs
} = require("./settings/admin");

module.exports = {
  // Foundation
  getPublicOrganisationProfile,
  bootstrapFirstAdmin,
  getMySession,
  recordLoginActivity,
  getDashboardData,
  getNotifications,
  markNotificationRead,
  // Customers & KYC
  createCustomer,
  updateCustomer,
  changeCustomerStatus,
  searchCustomers,
  getCustomerProfile,
  getCustomerStatement,
  reviewKycDocument,
  getKycQueue,
  recordCustomerCommunication,
  // Secure uploads & documents
  createUploadTicket,
  completeUpload,
  getDocumentDownloadUrl,
  getStaffDocuments,
  removeDocument,
  // Savings
  createSavingsProduct,
  updateSavingsProduct,
  listSavingsProducts,
  openSavingsAccount,
  recordSavingsDeposit,
  recordSavingsWithdrawal,
  postSavingsInterest,
  reverseSavingsTransaction,
  getSavingsAccount,
  searchSavingsAccounts,
  getSavingsStatement,
  getSavingsReceipt,
  // Loans
  createLoanProduct,
  updateLoanProduct,
  listLoanProducts,
  createLoanApplication,
  assessLoanApplication,
  approveLoanApplication,
  rejectLoanApplication,
  searchLoanApplications,
  addGuarantor,
  addCollateral,
  releaseCollateral,
  getLoanCollateralAndGuarantors,
  disburseLoan,
  recordLoanRepayment,
  reverseLoanRepayment,
  getLoan,
  searchLoans,
  getLoanStatement,
  getLoanRepaymentReceipt,
  searchLoanRepayments,
  getLoanAgreementData,
  createGoogleDocsLoanAgreement,
  // Group lending
  createGroup,
  updateGroup,
  searchGroups,
  addGroupMember,
  removeGroupMember,
  recordGroupMeeting,
  recordGroupSavingsDeposit,
  recordGroupSavingsWithdrawal,
  reverseGroupSavingsContribution,
  createGroupLoanApplication,
  assessGroupLoanApplication,
  approveGroupLoanApplication,
  rejectGroupLoanApplication,
  searchGroupLoanApplications,
  disburseGroupLoan,
  getGroup,
  getGroupLoanAllocations,
  getGroupStatement,
  // Accounting
  seedChartOfAccounts,
  createAccount,
  updateAccount,
  listChartOfAccounts,
  createAccountingPeriod,
  closeAccountingPeriod,
  listAccountingPeriods,
  createCashAccount,
  createBankAccount,
  listCashAndBankAccounts,
  postJournalEntry,
  reverseJournalEntry,
  getJournalEntry,
  searchJournalEntries,
  getGeneralLedger,
  getTrialBalance,
  getFinancialStatements,
  getCashbook,
  recordExpense,
  searchExpenses,
  attachExpenseReceipt,
  recordBankReconciliation,
  getBankReconciliations,
  // Reports & exports
  getPortfolioReport,
  getSavingsReport,
  getArrearsReport,
  getGroupReport,
  getCashflowReport,
  getJournalReport,
  exportReport,
  // Email notifications
  getEmailProviderStatus,
  queueCustomerEmail,
  getEmailQueue,
  sendQueuedEmails,
  // System settings, branding, roles & audit
  getSystemSettings,
  updateOrganisationBranding,
  clearOrganisationLogo,
  updateSystemSettings,
  createCustomRole,
  updateCustomRole,
  deleteCustomRole,
  listUsers,
  updateUserRole,
  setUserActive,
  getBranches,
  createBranch,
  updateBranch,
  getNumberingSeries,
  getAuditLogs
};
