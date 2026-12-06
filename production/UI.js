/**
 * UI.gs
 * ---------------------------------------------------------------------
 * Server-side helpers that feed the navigation shell in index.html.
 * Business-logic modules plug their own functions in; this file only owns
 * the shell itself: what pages exist, and what the header shows.
 * ---------------------------------------------------------------------
 */

const NAV_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', icon: 'dashboard', bn: 'আজকের অবস্থা', sidebarGroup: 0, sidebarOrder: 10 },
  {
    key: 'pos', label: 'POS', icon: 'pos', bn: 'ক্যাশ কাউন্টার', sidebarGroup: 0, sidebarOrder: 20, landingKey: 'posv2',
    children: [
      { key: 'posv2', label: 'POS V2', bn: 'দোকান বিক্রি', permKey: 'pos' }
    ]
  },
  {
    key: 'counter', label: 'Counter', icon: 'counter', bn: 'দ্রুত লেনদেন', sidebarGroup: 0, sidebarOrder: 25, actionPermAny: [
      { module: 'customers', action: 'edit' },
      { module: 'suppliers', action: 'edit' },
      { module: 'expense', action: 'add' },
      { module: 'bank', action: 'add' }
    ]
  },
  // ---- Nobabi Sweets Factory & Damage Module ----
  { key: 'sweetFactory', label: 'Sweet Factory', icon: 'products', bn: 'মিষ্টি ও দই কারখানা', sidebarGroup: 1, sidebarOrder: 28 },
  {
    key: 'sales', label: 'Sales', icon: 'sales', bn: 'বিক্রি', sidebarGroup: 1, sidebarOrder: 30,
    children: [
      { key: 'sales', label: 'Sales Invoice', bn: 'বিক্রির রশিদ' },
      {
        key: 'draftSales', label: 'Draft Invoices', bn: 'খসড়া বিক্রি', actionPermAny: [
          { module: 'pos', action: 'add' },
          { module: 'sales', action: 'edit' }
        ]
      },
      { key: 'returns', label: 'New Return', bn: 'বিক্রি ফেরত' },
      { key: 'returnHistory', label: 'Return History', bn: 'আগের ফেরতের তালিকা', permKey: 'returns' }
    ]
  },
  { key: 'purchase', label: 'Purchases', icon: 'purchase', bn: 'কেনা', sidebarGroup: 2, sidebarOrder: 50 },
  {
    key: 'suppliers', label: 'Suppliers', icon: 'suppliers', bn: 'সাপ্লায়ার ও গোয়ালা', sidebarGroup: 2, sidebarOrder: 60,
    children: [
      { key: 'suppliers', label: 'Suppliers', bn: 'সাপ্লায়ার তালিকা' },
      { key: 'supplierLedger', label: 'Supplier Ledger', bn: 'সাপ্লায়ার খতিয়ান', permKey: 'suppliers' }
    ]
  },
  {
    key: 'vendors', label: 'Vendor', icon: 'vendors', bn: 'ভেন্ডর', sidebarGroup: 2, sidebarOrder: 70,
    children: [
      { key: 'vendors', label: 'Vendor Ledger', bn: 'ভেন্ডরের হিসাব' },
      { key: 'vendorWorkspace', label: 'Vendor Workspace', bn: 'ভেন্ডরের কাজ', permKey: 'vendors' }
    ]
  },
  { key: 'products', label: 'Products', icon: 'products', bn: 'পণ্য ও শোরুম স্টক', sidebarGroup: 1, sidebarOrder: 45 },
  {
    key: 'customers', label: 'Customers', icon: 'customers', bn: 'কাস্টমার ও বাকি', sidebarGroup: 1, sidebarOrder: 40,
    children: [
      { key: 'customers', label: 'Customers', bn: 'কাস্টমার তালিকা' },
      { key: 'customerLedger', label: 'Customer Ledger', bn: 'কাস্টমার খতিয়ান', permKey: 'customers' }
    ]
  },
  { key: 'bank', label: 'Bank Accounts', icon: 'bank', bn: 'ব্যাংকের হিসাব', sidebarGroup: 4, sidebarOrder: 100 },
  {
    key: 'expense', label: 'Expenses', icon: 'expense', bn: 'খরচ', sidebarGroup: 4, sidebarOrder: 110,
    children: [
      { key: 'expenseReports', label: 'Overview', bn: 'রিপোর্ট', permKey: 'expense' },
      { key: 'expense', label: 'New Expense', bn: 'নতুন খরচ' },
      { key: 'expenseList', label: 'History', bn: 'খরচের ইতিহাস', permKey: 'expense' },
      { key: 'expenseCategories', label: 'Categories', bn: 'খরচের ধরন', permKey: 'expense' },
      { key: 'expensePayees', label: 'Payees', bn: 'যাকে টাকা দেই', permKey: 'expense' }
    ]
  },
  {
    key: 'finance', label: 'Business Finance', icon: 'finance', bn: 'মালিকের টাকা ও ঋণ', sidebarGroup: 4, sidebarOrder: 120,
    children: [
      { key: 'finance', label: 'Business Finance', bn: 'টাকা জমা বা তোলা' },
      { key: 'financePersonLedger', label: 'Person Ledger', bn: 'ব্যক্তির হিসাব', permKey: 'finance' },
      { key: 'financeLedger', label: 'Finance Ledger', bn: 'লেনদেনের হিসাব', permKey: 'finance' }
    ]
  },
  { key: 'daybook', label: 'Day Book', icon: 'daybook', bn: 'আজকের সব লেনদেন', sidebarGroup: 4, sidebarOrder: 90 },
  { key: 'cashReconciliation', label: 'Cash Reconciliation', icon: 'cashReconciliation', bn: 'ক্যাশ মিল', sidebarGroup: 4, sidebarOrder: 95 },
  { key: 'reports', label: 'Reports', icon: 'reports', bn: 'ব্যবসার রিপোর্ট', sidebarGroup: 5, sidebarOrder: 130 },
  {
    key: 'settings', label: 'Settings', icon: 'settings', bn: 'দোকানের সেটিং', sidebarGroup: 6, sidebarOrder: 140,
    children: [
      { key: 'settings', label: 'General', bn: 'সাধারণ সেটিং' },
      { key: 'invoiceDesign', label: 'Invoice Design', bn: 'রশিদের ডিজাইন' },
      { key: 'users', label: 'Users', bn: 'কর্মচারীর তালিকা' },
      { key: 'roles', label: 'Roles', bn: 'কে কী করতে পারবে' }
    ]
  }
];

const PERMISSION_MODULES = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'pos', label: 'POS' },
  { key: 'sweetFactory', label: 'Sweet Factory & Damage' },
  { key: 'sales', label: 'Sales' },
  { key: 'returns', label: 'Sales Return' },
  { key: 'purchase', label: 'Purchases' },
  { key: 'suppliers', label: 'Suppliers' },
  { key: 'vendors', label: 'Vendor' },
  { key: 'products', label: 'Products' },
  { key: 'customers', label: 'Customers' },
  { key: 'bank', label: 'Bank Accounts' },
  { key: 'expense', label: 'Expenses' },
  { key: 'finance', label: 'Business Finance' },
  { key: 'daybook', label: 'Day Book' },
  { key: 'cashReconciliation', label: 'Cash Reconciliation' },
  { key: 'reports', label: 'Reports' },
  { key: 'settings', label: 'Settings' },
  { key: 'users', label: 'Users' },
  { key: 'roles', label: 'Roles' },
  { key: 'openingBalance', label: 'Opening Balance Edit', permissionMode: 'editOnly' },
  { key: 'settlementDiscount', label: 'Settlement Discount', permissionMode: 'editOnly' },
  { key: 'posCost', label: 'POS Purchase Price' }
];

/** Called once from javascript.html on load to fill the header and sidebar. */
function getAppShellData() {
  try {
    const settings = getSettingsMap_();
    return ok_({
      shopName: settings['Shop Name'] || CONFIG.APP_NAME,
      currencySymbol: settings['Currency Symbol'] || '',
      navItems: NAV_ITEMS
    });
  } catch (err) {
    logError_('getAppShellData', err);
    return fail_('System is not set up yet. In the Google Sheet, use the "Nobabi Sweets ERP" menu \u2192 "Setup / Repair System", then reload this page.');
  }
}
