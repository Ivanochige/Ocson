/**
 * Ocson — Cloud Functions callable client.
 * All privileged operations are executed server-side via Firebase Cloud Functions.
 */
(function (global) {
  "use strict";

  function callable() {
    const { functions } = global.OcsonFirebase.initFirebase();
    return functions;
  }

  async function call(name, data = {}, options = {}) {
    if (!global.OcsonFirebase.isConfigured()) {
      throw new Error("Firebase is not configured. Complete the setup described in docs/INSTALLATION.md.");
    }
    try {
      const fn = callable().httpsCallable(name, { timeout: options.timeout || 60000 });
      const result = await fn(data);
      return result.data;
    } catch (err) {
      throw new Error(global.OcsonUtils.friendlyError(err));
    }
  }

  const api = {
    call,
    // Phase 1
    getMySession: () => call("getMySession"),
    bootstrapFirstAdmin: data => call("bootstrapFirstAdmin", data),
    recordLoginActivity: data => call("recordLoginActivity", data),
    getPublicOrganisationProfile: () => call("getPublicOrganisationProfile"),
    getDashboardData: filters => call("getDashboardData", filters),
    getNotifications: data => call("getNotifications", data || {}),
    markNotificationRead: id => call("markNotificationRead", { notificationId: id }),
    // Phase 2 — Customers, KYC, uploads
    createCustomer: data => call("createCustomer", data),
    updateCustomer: data => call("updateCustomer", data),
    changeCustomerStatus: data => call("changeCustomerStatus", data),
    searchCustomers: data => call("searchCustomers", data || {}),
    getCustomerProfile: customerId => call("getCustomerProfile", { customerId }),
    getCustomerStatement: data => call("getCustomerStatement", data),
    getKycQueue: data => call("getKycQueue", data || {}),
    reviewKycDocument: data => call("reviewKycDocument", data),
    recordCustomerCommunication: data => call("recordCustomerCommunication", data),
    createUploadTicket: data => call("createUploadTicket", data),
    completeUpload: data => call("completeUpload", data),
    getDocumentDownloadUrl: documentId => call("getDocumentDownloadUrl", { documentId }),
    getStaffDocuments: staffUid => call("getStaffDocuments", staffUid ? { staffUid } : {}),
    removeDocument: data => call("removeDocument", data),
    // Phase 3 — Savings
    createSavingsProduct: data => call("createSavingsProduct", data),
    updateSavingsProduct: data => call("updateSavingsProduct", data),
    listSavingsProducts: () => call("listSavingsProducts"),
    openSavingsAccount: data => call("openSavingsAccount", data),
    recordSavingsDeposit: data => call("recordSavingsDeposit", data),
    recordSavingsWithdrawal: data => call("recordSavingsWithdrawal", data),
    postSavingsInterest: data => call("postSavingsInterest", data || {}),
    reverseSavingsTransaction: data => call("reverseSavingsTransaction", data),
    getSavingsAccount: accountId => call("getSavingsAccount", { accountId }),
    searchSavingsAccounts: data => call("searchSavingsAccounts", data || {}),
    getSavingsStatement: data => call("getSavingsStatement", data),
    getSavingsReceipt: transactionId => call("getSavingsReceipt", { transactionId }),
    // Phase 4 — Loans
    createLoanProduct: data => call("createLoanProduct", data),
    updateLoanProduct: data => call("updateLoanProduct", data),
    listLoanProducts: () => call("listLoanProducts"),
    createLoanApplication: data => call("createLoanApplication", data),
    assessLoanApplication: data => call("assessLoanApplication", data),
    approveLoanApplication: data => call("approveLoanApplication", data),
    rejectLoanApplication: data => call("rejectLoanApplication", data),
    searchLoanApplications: data => call("searchLoanApplications", data || {}),
    addGuarantor: data => call("addGuarantor", data),
    addCollateral: data => call("addCollateral", data),
    releaseCollateral: data => call("releaseCollateral", data),
    getLoanCollateralAndGuarantors: loanId => call("getLoanCollateralAndGuarantors", { loanId }),
    disburseLoan: data => call("disburseLoan", data),
    recordLoanRepayment: data => call("recordLoanRepayment", data),
    reverseLoanRepayment: data => call("reverseLoanRepayment", data),
    getLoan: loanId => call("getLoan", { loanId }),
    searchLoans: data => call("searchLoans", data || {}),
    getLoanStatement: data => call("getLoanStatement", data),
    getLoanRepaymentReceipt: repaymentId => call("getLoanRepaymentReceipt", { repaymentId }),
    searchLoanRepayments: data => call("searchLoanRepayments", data || {}),
    getLoanAgreementData: loanId => call("getLoanAgreementData", { loanId }),
    createGoogleDocsLoanAgreement: loanId => call("createGoogleDocsLoanAgreement", { loanId }),
    // Phase 5 — Group lending
    createGroup: data => call("createGroup", data),
    updateGroup: data => call("updateGroup", data),
    searchGroups: data => call("searchGroups", data || {}),
    addGroupMember: data => call("addGroupMember", data),
    removeGroupMember: data => call("removeGroupMember", data),
    recordGroupMeeting: data => call("recordGroupMeeting", data),
    recordGroupSavingsDeposit: data => call("recordGroupSavingsDeposit", data),
    recordGroupSavingsWithdrawal: data => call("recordGroupSavingsWithdrawal", data),
    reverseGroupSavingsContribution: data => call("reverseGroupSavingsContribution", data),
    createGroupLoanApplication: data => call("createGroupLoanApplication", data),
    assessGroupLoanApplication: data => call("assessGroupLoanApplication", data),
    approveGroupLoanApplication: data => call("approveGroupLoanApplication", data),
    rejectGroupLoanApplication: data => call("rejectGroupLoanApplication", data),
    searchGroupLoanApplications: data => call("searchGroupLoanApplications", data || {}),
    disburseGroupLoan: data => call("disburseGroupLoan", data),
    getGroup: groupId => call("getGroup", { groupId }),
    getGroupLoanAllocations: data => call("getGroupLoanAllocations", data || {}),
    getGroupStatement: data => call("getGroupStatement", data),
    // Phase 6 — Double-entry accounting
    seedChartOfAccounts: () => call("seedChartOfAccounts", {}),
    createAccount: data => call("createAccount", data),
    updateAccount: data => call("updateAccount", data),
    listChartOfAccounts: () => call("listChartOfAccounts", {}),
    createAccountingPeriod: data => call("createAccountingPeriod", data),
    closeAccountingPeriod: data => call("closeAccountingPeriod", data),
    listAccountingPeriods: () => call("listAccountingPeriods", {}),
    createCashAccount: data => call("createCashAccount", data),
    createBankAccount: data => call("createBankAccount", data),
    listCashAndBankAccounts: () => call("listCashAndBankAccounts", {}),
    postJournalEntry: data => call("postJournalEntry", data),
    reverseJournalEntry: data => call("reverseJournalEntry", data),
    getJournalEntry: journalEntryId => call("getJournalEntry", { journalEntryId }),
    searchJournalEntries: data => call("searchJournalEntries", data || {}),
    getGeneralLedger: data => call("getGeneralLedger", data),
    getTrialBalance: data => call("getTrialBalance", data || {}),
    getFinancialStatements: data => call("getFinancialStatements", data || {}),
    getCashbook: data => call("getCashbook", data || {}),
    recordExpense: data => call("recordExpense", data),
    searchExpenses: data => call("searchExpenses", data || {}),
    attachExpenseReceipt: data => call("attachExpenseReceipt", data),
    recordBankReconciliation: data => call("recordBankReconciliation", data),
    getBankReconciliations: data => call("getBankReconciliations", data || {}),
    // Phase 7 — Reports, exports and transactional email
    getPortfolioReport: data => call("getPortfolioReport", data || {}),
    getSavingsReport: data => call("getSavingsReport", data || {}),
    getArrearsReport: data => call("getArrearsReport", data || {}),
    getGroupReport: data => call("getGroupReport", data || {}),
    getCashflowReport: data => call("getCashflowReport", data || {}),
    getJournalReport: data => call("getJournalReport", data || {}),
    exportReport: data => call("exportReport", data),
    getEmailProviderStatus: () => call("getEmailProviderStatus", {}),
    queueCustomerEmail: data => call("queueCustomerEmail", data),
    getEmailQueue: data => call("getEmailQueue", data || {}),
    sendQueuedEmails: data => call("sendQueuedEmails", data || {}),
    // Phase 8 — System settings, branding, roles/users and audit
    getSystemSettings: () => call("getSystemSettings", {}),
    updateOrganisationBranding: data => call("updateOrganisationBranding", data),
    clearOrganisationLogo: () => call("clearOrganisationLogo", {}),
    updateSystemSettings: data => call("updateSystemSettings", data),
    createCustomRole: data => call("createCustomRole", data),
    updateCustomRole: data => call("updateCustomRole", data),
    deleteCustomRole: data => call("deleteCustomRole", data),
    listUsers: data => call("listUsers", data || {}),
    updateUserRole: data => call("updateUserRole", data),
    setUserActive: data => call("setUserActive", data),
    getBranches: () => call("getBranches", {}),
    createBranch: data => call("createBranch", data),
    updateBranch: data => call("updateBranch", data),
    getNumberingSeries: () => call("getNumberingSeries", {}),
    getAuditLogs: data => call("getAuditLogs", data || {})
  };

  global.OcsonAPI = api;
})(window);
