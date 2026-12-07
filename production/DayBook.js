/**
 * DayBook.gs
 * ---------------------------------------------------------------------
 * THE UNIFIED TRANSACTION CENTRE. Every business transaction the ERP
 * records, from every module, in one chronological feed - cash and bank
 * alike.
 *
 * Extended for Nobabi Sweets ERP:
 *   - Milk Purchase (FACTORY_MILK_PURCHASES) — Cash/Bank/Due milk buying
 *   - Factory Dispatch (FACTORY_DISPATCHES) — Factory -> Shop transfers
 *   - Factory Damage & Shop Damage (DAMAGE_LOGS) — suppresses linked
 *     DMG-* write-off rows in EXPENSES so damages never double-appear.
 *   - Gwala Dadon (GWALA_DADON) — Advances, Bill Settlement Deductions,
 *     and Cash/Bank Refunds with Bank Book deduplication & direct delete.
 * ---------------------------------------------------------------------
 */

const DAY_BOOK_MODULES = [
  'Sales', 'Sales Return', 'Purchase', 'Purchase Return',
  'Milk Purchase', 'Gwala Dadon', 'Factory Dispatch', 'Factory Damage', 'Shop Damage',
  'Customer Payment', 'Customer Advance Refund', 'Supplier Payment',
  'Vendor Payment', 'Vendor Receipt', 'Expense', 'Finance',
  'Bank', 'Bank Transfer', 'Stock Adjustment'
];

const DAY_BOOK_DELETE_MAP = {
  'Sales': 'sales',
  'Sales Return': 'sales return',
  'Purchase': 'purchase',
  'Purchase Return': 'purchase return',
  'Milk Purchase': 'milk purchase',
  'Gwala Dadon': 'gwala dadon',
  'Factory Dispatch': 'factory dispatch',
  'Factory Damage': 'factory damage',
  'Shop Damage': 'shop damage',
  'Expense': 'expense',
  'Bank': 'bank',
  'Customer Payment': 'customer payment',
  'Supplier Payment': 'supplier payment',
  'Finance': 'finance'
};

const DAY_BOOK_OPEN_MAP = {
  'Sales': 'sales',
  'Sales Return': 'returnHistory',
  'Purchase': 'purchase',
  'Purchase Return': 'returns',
  'Milk Purchase': 'sweetFactory',
  'Gwala Dadon': 'sweetFactory',
  'Factory Dispatch': 'sweetFactory',
  'Factory Damage': 'sweetFactory',
  'Shop Damage': 'sweetFactory',
  'Customer Payment': 'customers',
  'Customer Advance Refund': 'customerLedger',
  'Supplier Payment': 'suppliers',
  'Vendor Payment': 'vendors',
  'Vendor Receipt': 'vendors',
  'Expense': 'expenseList',
  'Finance': 'financeLedger',
  'Bank': 'bank',
  'Bank Transfer': 'bank',
  'Stock Adjustment': 'products'
};

function getDayBookBootstrap(token) {
  try {
    const user = requirePermission_(token, 'daybook', 'view');
    const settings = getSettingsMap_();
    return ok_({
      currencySymbol: settings['Currency Symbol'] || '',
      editableDays: Number(settings['Day Book Editable Days']) || 0,
      modules: DAY_BOOK_MODULES,
      isAdmin: user['Role'] === 'Administrator'
    });
  } catch (err) {
    logError_('getDayBookBootstrap', err);
    return fail_(err.message);
  }
}

function dayBookRow_(o) {
  const cashIn = o.cashIn || 0, cashOut = o.cashOut || 0;
  const bankIn = o.bankIn || 0, bankOut = o.bankOut || 0;
  return {
    ts: o.ts || '', date: o.date || '', time: o.time || '',
    referenceNo: o.referenceNo || '', module: o.module, transactionType: o.transactionType || '',
    party: o.party || '', description: o.description || '', paymentMethod: o.paymentMethod || '',
    cashIn: cashIn, cashOut: cashOut, bankIn: bankIn, bankOut: bankOut,
    amount: (cashIn + bankIn) - (cashOut + bankOut),
    createdBy: o.createdBy || '', status: o.status || 'Active',
    isDeleted: !!o.isDeleted, deletedBy: o.deletedBy || '', deleteReason: o.deleteReason || '',
    isBackdated: !!o.isBackdated, backdatedDays: o.backdatedDays || 0, backdatedReason: o.backdatedReason || '',
    sourceModule: o.sourceModule, sourceId: o.sourceId,
    openPage: DAY_BOOK_OPEN_MAP[o.sourceModule] || '',
    openId: o.openId || o.sourceId || '',
    deleteModule: DAY_BOOK_DELETE_MAP[o.sourceModule] || '',
    deleteId: o.deleteId || o.sourceId || ''
  };
}

function dayBookTimeFromTs_(ts) {
  if (!ts) return '';
  const s = String(ts);
  const tIdx = s.indexOf('T');
  return tIdx !== -1 ? s.slice(tIdx + 1) : '';
}

function dayBookSalePaymentMethod_(sale) {
  return sale['Payment Method'] || 'Cash';
}

function dayBookIsCashSale_(sale) {
  return dayBookSalePaymentMethod_(sale) === 'Cash';
}

function dayBookPurchasePaymentMethod_(purchase) {
  return purchase['Payment Method'] || 'Cash';
}

function ownedReferences_(sales, purchases, expenses, custPayments, supPayments, financeTxns, bankTransfers, vendorTxns, milkPurchases, dadonEntries) {
  const owned = {};
  sales.forEach(function (s) { owned[s['Invoice ID']] = true; });
  purchases.forEach(function (p) { owned[p['Purchase ID']] = true; });
  expenses.forEach(function (e) { owned[e['Expense ID']] = true; });
  custPayments.forEach(function (l) { owned[l['Ledger ID']] = true; if (l['Customer ID']) owned[l['Customer ID']] = true; });
  supPayments.forEach(function (l) { owned[l['Ledger ID']] = true; if (l['Supplier ID']) owned[l['Supplier ID']] = true; });
  (financeTxns || []).forEach(function (f) { owned[f['Finance ID']] = true; });
  (bankTransfers || []).forEach(function (t) { owned[t['Transfer ID']] = true; });
  (vendorTxns || []).forEach(function (v) { if (v['Ledger ID']) owned[v['Ledger ID']] = true; });
  (milkPurchases || []).forEach(function (m) { if (m['Milk Purchase ID']) owned[m['Milk Purchase ID']] = true; });
  (dadonEntries || []).forEach(function (d) { if (d['Dadon ID']) owned[d['Dadon ID']] = true; });
  return owned;
}

function getDayBookTransactions(token, filters) {
  try {
    const user = requirePermission_(token, 'daybook', 'view');
    filters = filters || {};
    const dateFrom = sanitizeInput_(filters.dateFrom);
    const dateTo = sanitizeInput_(filters.dateTo);
    const moduleFilter = sanitizeInput_(filters.module);
    const methodFilter = sanitizeInput_(filters.paymentMethod);
    const query = sanitizeInput_(filters.query).toLowerCase();
    const backdatedOnly = !!filters.backdatedOnly;
    const isAdmin = user['Role'] === 'Administrator';
    const includeDeleted = isAdmin && !!filters.includeDeleted;
    const allSales = getAllRows_('SALES');
    const sales = allSales.filter(function (r) { return includeDeleted || !isDeleted_(r); });
    assertUniqueSalesInvoiceIds_(sales, 'Day Book', allSales);

    const generation = (function () {
      try { return CacheService.getScriptCache().get('db:v2:derived:generation:daybook') || '0'; }
      catch (e) { return '0'; }
    })();
    const dayBookCacheKey = 'db:v2:derived:daybook:' + generation + ':' + [dateFrom, dateTo, moduleFilter, methodFilter, query, backdatedOnly, includeDeleted, isAdmin].join('|');
    try {
      const cached = CacheService.getScriptCache().get(dayBookCacheKey);
      if (cached) return ok_(JSON.parse(cached));
    } catch (e) {}

    const keep = function (r) { return includeDeleted || !isDeleted_(r); };

    const purchases = getAllRows_('PURCHASES').filter(keep);
    const expenses = getAllRows_('EXPENSES').filter(keep);
    const customerLedgerRows = getAllRows_('CUSTOMER_LEDGER');
    const custPayments = customerLedgerRows.filter(function (l) { return l['Type'] === 'Payment' && keep(l); });
    const custAdvanceRefunds = customerLedgerRows.filter(function (l) { return l['Type'] === 'Advance Refund' && keep(l); });
    const supplierLedgerRows = getAllRows_('SUPPLIER_LEDGER');
    const supPayments = supplierLedgerRows.filter(function (l) { return l['Type'] === 'Payment' && keep(l); });
    const cashBookRows = activeRows_('CASH_BOOK');

    const allDamageLogs = getAllRows_('DAMAGE_LOGS');
    const damageRefSet = {};
    allDamageLogs.forEach(function (dmg) {
      if (dmg['Damage ID']) damageRefSet[String(dmg['Damage ID'])] = true;
    });

    const rows = [];
    const del = function (r) {
      return { isDeleted: isDeleted_(r), deletedBy: r['Deleted By'] || '', deleteReason: r['Delete Reason'] || '' };
    };

    // ---------------- Sales ----------------
    const splitSaleMoneyByInvoice = {};
    const hasMultipleMethodSales = sales.some(function (s) {
      return String(s['Payment Method'] || '') === 'Multiple' || String(s['Payment Detail Version'] || '') === '1';
    });
    if (hasMultipleMethodSales) {
      getAllRows_('SALE_PAYMENTS').forEach(function (p) {
        if (String(p['Status'] || '') !== 'Active') return;
        const invId = String(p['Invoice ID'] || '');
        if (!invId) return;
        if (!splitSaleMoneyByInvoice[invId]) splitSaleMoneyByInvoice[invId] = { cash: 0, bank: 0 };
        const applied = Number(p['Applied Amount']) || 0;
        if (p['Method'] === 'Cash') splitSaleMoneyByInvoice[invId].cash = roundMoney_(splitSaleMoneyByInvoice[invId].cash + applied);
        else if (isBankLikePaymentMethod_(p['Method'])) splitSaleMoneyByInvoice[invId].bank = roundMoney_(splitSaleMoneyByInvoice[invId].bank + applied);
      });
    }

    sales.forEach(function (s) {
      const method = dayBookSalePaymentMethod_(s);
      const paid = Number(s['Paid Amount']) || 0;
      const d = del(s);
      const splitMoney = splitSaleMoneyByInvoice[String(s['Invoice ID'] || '')];
      let cashIn = 0, bankIn = 0;
      if (method === 'Multiple' && splitMoney) {
        cashIn = splitMoney.cash;
        bankIn = splitMoney.bank;
      } else {
        cashIn = method === 'Cash' ? paid : 0;
        bankIn = isBankLikePaymentMethod_(method) ? paid : 0;
      }
      rows.push(dayBookRow_({
        ts: s['Created At'], date: safeDateOnly_(s['Date']), time: safeTimeOnly_(s['Time']),
        referenceNo: s['Invoice ID'], module: 'Sales',
        transactionType: (s['Payment Type'] || '') + ' Sale',
        party: s['Customer Name'],
        description: 'POS sale' + (s['Customer Phone'] ? ' — ' + s['Customer Phone'] : ''),
        paymentMethod: method,
        cashIn: cashIn,
        bankIn: bankIn,
        createdBy: s['Created By'], status: d.isDeleted ? 'Deleted' : s['Payment Status'],
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: s['Is Backdated'], backdatedDays: Number(s['Backdated Days']) || 0, backdatedReason: s['Backdated Reason'] || '',
        sourceModule: 'Sales', sourceId: s['Invoice ID']
      }));
    });

    // ---------------- Sales Returns ----------------
    getAllRows_('SALES_RETURN').filter(keep).forEach(function (r) {
      const method = r['Refund Method'] || 'Cash';
      const amt = Number(r['Total Return Amount']) || 0;
      const d = del(r);
      rows.push(dayBookRow_({
        ts: r['Created At'], date: safeDateOnly_(r['Date']),
        referenceNo: r['Return ID'], module: 'Sales Return',
        transactionType: method + ' Refund', party: r['Customer Name'],
        description: 'Return against ' + r['Invoice ID'] + (r['Reason'] ? ' — ' + r['Reason'] : ''),
        paymentMethod: method === 'Cash' ? 'Cash' : (method === 'Bank' ? 'Bank' : 'Store Credit'),
        cashOut: method === 'Cash' ? amt : 0,
        bankOut: method === 'Bank' ? amt : 0,
        createdBy: r['Processed By'], status: d.isDeleted ? 'Deleted' : 'Active',
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: r['Is Backdated'], backdatedDays: Number(r['Backdated Days']) || 0, backdatedReason: r['Backdated Reason'] || '',
        sourceModule: 'Sales Return', sourceId: r['Return ID'], openId: r['Invoice ID']
      }));
    });

    // ---------------- Purchases ----------------
    purchases.forEach(function (p) {
      const method = dayBookPurchasePaymentMethod_(p);
      const paid = Number(p['Paid Amount']) || 0;
      const d = del(p);
      rows.push(dayBookRow_({
        ts: p['Created At'], date: safeDateOnly_(p['Date']),
        referenceNo: p['Purchase ID'], module: 'Purchase',
        transactionType: (p['Payment Status'] || '') + ' Purchase',
        party: p['Supplier Name'], description: p['Notes'] || 'Stock purchase',
        paymentMethod: method,
        cashOut: method === 'Cash' ? paid : 0,
        bankOut: isBankLikePaymentMethod_(method) ? paid : 0,
        status: d.isDeleted ? 'Deleted' : p['Payment Status'], createdBy: p['Created By'],
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: p['Is Backdated'], backdatedDays: Number(p['Backdated Days']) || 0, backdatedReason: p['Backdated Reason'] || '',
        sourceModule: 'Purchase', sourceId: p['Purchase ID']
      }));
    });

    // ---------------- Purchase Returns ----------------
    const purchaseReturnCreditRefs = {};
    supplierLedgerRows.forEach(function (l) {
      if (!isDeleted_(l) && l['Type'] === 'Purchase Return Credit') purchaseReturnCreditRefs[l['Reference']] = true;
    });
    getAllRows_('PURCHASE_RETURN').filter(keep).forEach(function (r) {
      const storedMethod = sanitizeInput_(r['Refund Method']);
      const isCash = storedMethod ? (storedMethod === 'Cash') : !purchaseReturnCreditRefs[r['Return ID']];
      const amt = Number(r['Total Return Amount']) || 0;
      const d = del(r);
      rows.push(dayBookRow_({
        ts: r['Created At'], date: safeDateOnly_(r['Date']),
        referenceNo: r['Return ID'], module: 'Purchase Return',
        transactionType: 'Purchase Return', party: r['Supplier Name'],
        description: 'Return against ' + r['Purchase ID'] + (r['Reason'] ? ' — ' + r['Reason'] : ''),
        paymentMethod: isCash ? 'Cash' : 'Supplier Credit',
        cashIn: isCash ? amt : 0,
        createdBy: r['Processed By'], status: d.isDeleted ? 'Deleted' : 'Active',
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: r['Is Backdated'], backdatedDays: Number(r['Backdated Days']) || 0, backdatedReason: r['Backdated Reason'] || '',
        sourceModule: 'Purchase Return', sourceId: r['Return ID'], openId: r['Purchase ID']
      }));
    });

    // ---------------- Nobabi Sweets: Factory Milk Purchases ----------------
    const milkPurchases = getAllRows_('FACTORY_MILK_PURCHASES').filter(keep);
    milkPurchases.forEach(function (m) {
      const method = m['Payment Method'] || (Number(m['Paid Amount']) > 0 ? 'Cash' : 'Due');
      const paid = Number(m['Paid Amount']) || 0;
      const total = Number(m['Total Amount']) || 0;
      const side = m['Side'] || 'Sweets';
      const d = del(m);
      const desc = side + ' Milk: ' + (Number(m['Mon Qty']) || 0) + ' Mon (' + (Number(m['Milk Kg']) || 0) + ' kg @ ' +
        (Number(m['Rate Per Kg']) || 0) + ' = ' + total + ')' + (m['Notes'] ? ' — ' + m['Notes'] : '');
      rows.push(dayBookRow_({
        ts: m['Created At'] || m['Date'],
        date: safeDateOnly_(m['Date']),
        referenceNo: m['Milk Purchase ID'],
        module: 'Milk Purchase',
        transactionType: side + ' Milk (' + (m['Payment Status'] || 'Paid') + ')',
        party: m['Supplier Name'] || 'Cash Milk Purchase',
        description: desc,
        paymentMethod: method,
        cashOut: (!d.isDeleted && method === 'Cash') ? paid : 0,
        bankOut: (!d.isDeleted && isBankLikePaymentMethod_(method)) ? paid : 0,
        createdBy: m['Created By'] || '',
        status: d.isDeleted ? 'Deleted' : (m['Batch Status'] === 'Full_Damage' ? 'Full_Damage' : (m['Payment Status'] || 'Active')),
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: m['Is Backdated'], backdatedDays: Number(m['Backdated Days']) || 0, backdatedReason: m['Backdated Reason'] || '',
        sourceModule: 'Milk Purchase', sourceId: m['Milk Purchase ID']
      }));
    });

    // ---------------- Nobabi Sweets: Gwala Dadon & Bill Settlements ----------------
    const dadonEntries = getAllRows_('GWALA_DADON').filter(keep);
    dadonEntries.forEach(function (gd) {
      const d = del(gd);
      const entryType = String(gd['Entry Type'] || 'Advance Given');
      const method = String(gd['Payment Method'] || '');
      const debit = Number(gd['Debit']) || 0;
      const credit = Number(gd['Credit']) || 0;
      const cashPaid = Number(gd['Cash Paid']) || 0;
      const totalSettled = Number(gd['Total Settled']) || 0;

      let cashIn = 0, cashOut = 0, bankIn = 0, bankOut = 0, desc = '';
      if (entryType === 'Advance Given') {
        if (!d.isDeleted && method === 'Cash') cashOut = debit;
        else if (!d.isDeleted && isBankLikePaymentMethod_(method)) bankOut = debit;
        desc = 'Dadon advance ' + debit + (gd['Notes'] ? ' — ' + gd['Notes'] : '');
      } else if (entryType === 'Bill Settlement') {
        if (!d.isDeleted && method === 'Cash') cashOut = cashPaid;
        else if (!d.isDeleted && isBankLikePaymentMethod_(method)) bankOut = cashPaid;
        desc = 'Bill settled ' + totalSettled + ' (Dadon deducted ' + credit + (cashPaid > 0 ? ', Paid ' + cashPaid : '') + ')' +
          (gd['Notes'] ? ' — ' + gd['Notes'] : '');
      } else {
        if (!d.isDeleted && method === 'Cash') cashIn = credit;
        else if (!d.isDeleted && isBankLikePaymentMethod_(method)) bankIn = credit;
        desc = 'Dadon refund ' + credit + (gd['Notes'] ? ' — ' + gd['Notes'] : '');
      }

      rows.push(dayBookRow_({
        ts: gd['Created At'] || gd['Date'],
        date: safeDateOnly_(gd['Date']),
        referenceNo: gd['Dadon ID'],
        module: 'Gwala Dadon',
        transactionType: entryType,
        party: gd['Supplier Name'] || '',
        description: desc,
        paymentMethod: method,
        cashIn: cashIn,
        cashOut: cashOut,
        bankIn: bankIn,
        bankOut: bankOut,
        createdBy: gd['Created By'] || '',
        status: d.isDeleted ? 'Deleted' : 'Active',
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: gd['Is Backdated'], backdatedDays: Number(gd['Backdated Days']) || 0, backdatedReason: gd['Backdated Reason'] || '',
        sourceModule: 'Gwala Dadon', sourceId: gd['Dadon ID']
      }));
    });

    // ---------------- Nobabi Sweets: Factory -> Shop Dispatches ----------------
    getAllRows_('FACTORY_DISPATCHES').filter(keep).forEach(function (r) {
      const d = del(r);
      const side = r['Side'] || 'Sweets';
      const qty = Number(r['Quantity']) || 0;
      const unit = r['Unit'] || (side === 'Doi' ? 'pcs' : 'kg');
      const totalCost = Number(r['Total Cost']) || 0;
      const desc = (r['Item Name'] || '') + ' — ' + qty + ' ' + unit + ' (Cost ' + totalCost + ')' +
        (r['Batch ID'] ? ' [' + r['Batch ID'] + ']' : '') +
        (r['Notes'] ? ' — ' + r['Notes'] : '');
      rows.push(dayBookRow_({
        ts: r['Created At'] || r['Date'],
        date: safeDateOnly_(r['Date']),
        referenceNo: r['Dispatch ID'],
        module: 'Factory Dispatch',
        transactionType: side + ' Dispatch to Shop',
        party: 'Factory → Shop',
        description: desc,
        paymentMethod: 'Stock Transfer',
        createdBy: r['Created By'] || '',
        status: d.isDeleted ? 'Deleted' : 'Dispatched',
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        sourceModule: 'Factory Dispatch', sourceId: r['Dispatch ID']
      }));
    });

    // ---------------- Nobabi Sweets: Factory & Shop Damage ----------------
    allDamageLogs.filter(keep).forEach(function (dmg) {
      const d = del(dmg);
      const loc = dmg['Location'] === 'Shop' ? 'Shop' : 'Factory';
      const mod = loc === 'Shop' ? 'Shop Damage' : 'Factory Damage';
      const side = dmg['Side'] || 'Sweets';
      const qty = Number(dmg['Quantity']) || 0;
      const unit = dmg['Unit'] || (side === 'Doi' ? 'pcs' : 'kg');
      const loss = Number(dmg['Loss Amount']) || 0;
      const desc = (dmg['Item Name'] || '') + ' — ' + qty + ' ' + unit + ' (Loss ' + loss + ')' +
        (dmg['Reason'] ? ' — ' + dmg['Reason'] : '');
      rows.push(dayBookRow_({
        ts: dmg['Created At'] || dmg['Date'],
        date: safeDateOnly_(dmg['Date']),
        referenceNo: dmg['Damage ID'],
        module: mod,
        transactionType: loc + ' ' + side + ' Damage (' + (dmg['Damage Stage'] || '') + ')',
        party: loc === 'Shop' ? 'Nobabi Shop' : 'Nobabi Factory',
        description: desc,
        paymentMethod: loc === 'Shop' ? 'Inventory Write-Off' : 'Factory Write-Off',
        createdBy: dmg['Created By'] || '',
        status: d.isDeleted ? 'Deleted' : 'Damaged',
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        sourceModule: mod, sourceId: dmg['Damage ID']
      }));
    });

    // ---------------- Customer payments ----------------
    custPayments.forEach(function (l) {
      const method = l['Payment Method'] || 'Cash';
      const amt = settlementPaymentAmount_(l);
      const discount = settlementDiscountAmount_(l);
      const d = del(l);
      rows.push(dayBookRow_({
        ts: l['Created At'] || l['Date'], date: safeDateOnly_(l['Date']),
        referenceNo: l['Ledger ID'], module: 'Customer Payment',
        transactionType: 'Due Collection', party: l['Customer Name'],
        description: (l['Notes'] || 'Payment received') + (discount > 0 ? ' — Discount ' + discount : ''),
        paymentMethod: method,
        cashIn: method === 'Cash' ? amt : 0,
        bankIn: isBankLikePaymentMethod_(method) ? amt : 0,
        createdBy: l['Created By'],
        status: d.isDeleted ? 'Deleted' : 'Active',
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: l['Is Backdated'], backdatedDays: Number(l['Backdated Days']) || 0, backdatedReason: l['Backdated Reason'] || '',
        sourceModule: 'Customer Payment', sourceId: l['Ledger ID'], openId: l['Customer ID']
      }));
    });

    // ---------------- Customer Advance Refunds ----------------
    custAdvanceRefunds.forEach(function (l) {
      const method = l['Payment Method'] || 'Cash';
      const amt = Number(l['Debit']) || Number(l['Payment Amount']) || 0;
      const d = del(l);
      rows.push(dayBookRow_({
        ts: l['Created At'] || l['Date'], date: safeDateOnly_(l['Date']),
        referenceNo: l['Ledger ID'], module: 'Customer Advance Refund',
        transactionType: 'Advance Refund', party: l['Customer Name'],
        description: l['Notes'] || 'Customer advance refunded',
        paymentMethod: method,
        cashOut: method === 'Cash' ? amt : 0,
        bankOut: isBankLikePaymentMethod_(method) ? amt : 0,
        createdBy: l['Created By'],
        status: d.isDeleted ? 'Deleted' : 'Active',
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: l['Is Backdated'], backdatedDays: Number(l['Backdated Days']) || 0, backdatedReason: l['Backdated Reason'] || '',
        sourceModule: 'Customer Advance Refund', sourceId: l['Ledger ID'], openId: l['Customer ID']
      }));
    });

    // ---------------- Supplier payments ----------------
    supPayments.forEach(function (l) {
      const method = l['Payment Method'] || 'Cash';
      const amt = settlementPaymentAmount_(l);
      const discount = settlementDiscountAmount_(l);
      const d = del(l);
      rows.push(dayBookRow_({
        ts: l['Created At'] || l['Date'], date: safeDateOnly_(l['Date']),
        referenceNo: l['Ledger ID'], module: 'Supplier Payment',
        transactionType: 'Due Payment', party: l['Supplier Name'],
        description: (l['Notes'] || 'Payment made') + (discount > 0 ? ' — Discount ' + discount : ''),
        paymentMethod: method,
        cashOut: method === 'Cash' ? amt : 0,
        bankOut: isBankLikePaymentMethod_(method) ? amt : 0,
        createdBy: l['Created By'],
        status: d.isDeleted ? 'Deleted' : 'Active',
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: l['Is Backdated'], backdatedDays: Number(l['Backdated Days']) || 0, backdatedReason: l['Backdated Reason'] || '',
        sourceModule: 'Supplier Payment', sourceId: l['Ledger ID'], openId: l['Supplier ID']
      }));
    });

    // ---------------- Expenses ----------------
    expenses.forEach(function (e) {
      if (damageRefSet[String(e['Reference No'] || '')]) return;
      const cancelled = e['Status'] === 'Cancelled';
      const method = e['Payment Method'] || 'Cash';
      const amt = Number(e['Amount']) || 0;
      const live = !cancelled && !isDeleted_(e);
      const d = del(e);
      rows.push(dayBookRow_({
        ts: e['Created At'], date: safeDateOnly_(e['Date']),
        referenceNo: e['Expense ID'], module: 'Expense',
        transactionType: e['Category Name'] || 'Expense',
        party: e['Ledger Name'] || '', description: e['Description'] || '',
        paymentMethod: method,
        cashOut: (live && method === 'Cash') ? amt : 0,
        bankOut: (live && isBankLikePaymentMethod_(method)) ? amt : 0,
        createdBy: e['Created By'],
        status: d.isDeleted ? 'Deleted' : (cancelled ? 'Cancelled' : 'Active'),
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: e['Is Backdated'], backdatedDays: Number(e['Backdated Days']) || 0, backdatedReason: e['Backdated Reason'] || '',
        sourceModule: 'Expense', sourceId: e['Expense ID']
      }));
    });

    // ---------------- Finance (Business Finance: capital & loans) ----------------
    const financeTxns = getAllRows_('FINANCE_TRANSACTIONS').filter(keep);
    financeTxns.forEach(function (f) {
      const type = financeTransactionType_(f['Transaction Type']);
      const cashDirection = type ? type.cashDirection : 'none';
      const method = cashDirection === 'none' ? '' : (f['Payment Method'] || 'Cash');
      const amt = Number(f['Amount']) || 0;
      const isIn = cashDirection === 'in';
      const isOut = cashDirection === 'out';
      const d = del(f);
      rows.push(dayBookRow_({
        ts: f['Created At'] || f['Date'], date: safeDateOnly_(f['Date']),
        referenceNo: f['Finance ID'], module: 'Finance',
        transactionType: type ? type.label : f['Transaction Type'],
        party: f['Person'] || '',
        description: (f['Notes'] || (type ? type.label : 'Finance entry')) + (f['Reference No'] ? ' — ' + f['Reference No'] : ''),
        paymentMethod: method,
        cashIn: (method === 'Cash' && isIn) ? amt : 0,
        cashOut: (method === 'Cash' && isOut) ? amt : 0,
        bankIn: (isBankLikePaymentMethod_(method) && isIn) ? amt : 0,
        bankOut: (isBankLikePaymentMethod_(method) && isOut) ? amt : 0,
        createdBy: f['Created By'], status: d.isDeleted ? 'Deleted' : 'Active',
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: f['Is Backdated'], backdatedDays: Number(f['Backdated Days']) || 0, backdatedReason: f['Backdated Reason'] || '',
        sourceModule: 'Finance', sourceId: f['Finance ID']
      }));
    });

    // ---------------- Vendor payments & receipts ----------------
    const vendorLedgerRows = getAllRows_('VENDOR_LEDGER').filter(function (v) {
      return (v['Type'] === 'Payment' || v['Type'] === 'Receipt') && keep(v);
    });
    vendorLedgerRows.forEach(function (v) {
      const isPay = v['Type'] === 'Payment';
      const method = v['Payment Method'] || 'Cash';
      const amt = Number(v['Credit']) || 0;
      const d = del(v);
      rows.push(dayBookRow_({
        ts: v['Created At'] || v['Date'], date: safeDateOnly_(v['Date']),
        referenceNo: v['Ledger ID'], module: isPay ? 'Vendor Payment' : 'Vendor Receipt',
        transactionType: isPay ? 'Vendor Payment' : 'Vendor Receipt',
        party: v['Vendor Name'] || '',
        description: v['Notes'] || (isPay ? 'Payment to vendor' : 'Receipt from vendor'),
        paymentMethod: method,
        cashIn: (!isPay && method === 'Cash') ? amt : 0,
        cashOut: (isPay && method === 'Cash') ? amt : 0,
        bankIn: (!isPay && isBankLikePaymentMethod_(method)) ? amt : 0,
        bankOut: (isPay && isBankLikePaymentMethod_(method)) ? amt : 0,
        createdBy: v['Created By'], status: d.isDeleted ? 'Deleted' : 'Active',
        isDeleted: d.isDeleted, deletedBy: d.deletedBy, deleteReason: d.deleteReason,
        isBackdated: v['Is Backdated'], backdatedDays: Number(v['Backdated Days']) || 0, backdatedReason: v['Backdated Reason'] || '',
        sourceModule: isPay ? 'Vendor Payment' : 'Vendor Receipt', sourceId: v['Ledger ID'], openId: v['Vendor ID']
      }));
    });

    // ---------------- Standalone bank activity ----------------
    const bankTransfers = getAllRows_('BANK_TRANSFERS').filter(keep);
    const owned = ownedReferences_(
      sales, purchases, expenses,
      custPayments.concat(custAdvanceRefunds), supPayments,
      financeTxns, bankTransfers, vendorLedgerRows, milkPurchases, dadonEntries
    );
    const bankBookRows = getAllRows_('BANK_BOOK');
    const bankReversalTargets = {};
    bankBookRows.forEach(function (b) {
      if (b['Reversal Of']) bankReversalTargets[String(b['Reversal Of'])] = true;
    });
    bankBookRows.forEach(function (b) {
      const ref = String(b['Reference'] || '');
      if (ref && owned[ref]) return;
      const manuallyReversed = b['Status'] === 'Reversed' && bankReversalTargets[String(b['Entry ID'] || '')];
      const deleteVoided = b['Status'] === 'Reversed' && !manuallyReversed;
      if (deleteVoided && !includeDeleted) return;
      const debit = Number(b['Debit']) || 0;
      const credit = Number(b['Credit']) || 0;
      const entryType = b['Type'] || 'Bank Entry';
      const cashOutContra = (!deleteVoided && entryType === 'Cash Deposit') ? credit : 0;
      const cashInContra = (!deleteVoided && entryType === 'Cash Withdrawal') ? debit : 0;
      rows.push(dayBookRow_({
        ts: b['Created At'] || b['Date'], date: safeDateOnly_(b['Date']),
        referenceNo: b['Entry ID'], module: 'Bank',
        transactionType: entryType,
        party: b['Bank Account Name'] || '',
        description: b['Description'] || '',
        paymentMethod: 'Bank',
        cashIn: cashInContra,
        cashOut: cashOutContra,
        bankIn: deleteVoided ? 0 : credit,
        bankOut: deleteVoided ? 0 : debit,
        createdBy: b['Created By'], status: deleteVoided ? 'Deleted' : (manuallyReversed ? 'Reversed' : 'Active'),
        isDeleted: deleteVoided, deletedBy: '', deleteReason: b['Notes'] || '',
        isBackdated: b['Is Backdated'], backdatedDays: Number(b['Backdated Days']) || 0, backdatedReason: b['Backdated Reason'] || '',
        sourceModule: 'Bank', sourceId: b['Entry ID']
      }));
    });

    // ---------------- Bank transfers ----------------
    bankTransfers.forEach(function (t) {
      rows.push(dayBookRow_({
        ts: t['Created At'] || t['Date'], date: safeDateOnly_(t['Date']),
        referenceNo: t['Transfer ID'] || '', module: 'Bank Transfer',
        transactionType: 'Bank Transfer',
        party: (t['From Account Name'] || '') + ' → ' + (t['To Account Name'] || ''),
        description: t['Notes'] || 'Transfer between accounts',
        paymentMethod: 'Bank',
        createdBy: t['Created By'] || '', status: 'Active',
        sourceModule: 'Bank Transfer', sourceId: t['Transfer ID'] || ''
      }));
    });

    // ---------------- Stock adjustments ----------------
    getAllRows_('STOCK_MOVEMENT').filter(function (m) {
      return String(m['Type'] || '').indexOf('Adjust') !== -1;
    }).forEach(function (m) {
      const qtyIn = Number(m['Quantity In']) || 0;
      const qtyOut = Number(m['Quantity Out']) || 0;
      rows.push(dayBookRow_({
        ts: m['Date'], date: safeDateOnly_(m['Date']),
        referenceNo: m['Movement ID'], module: 'Stock Adjustment',
        transactionType: m['Type'] || 'Stock Adjustment',
        party: m['Product Name'] || '',
        description: (m['Notes'] || 'Stock adjusted') + ' (' + (qtyIn ? '+' + qtyIn : '-' + qtyOut) + ')',
        paymentMethod: '', status: 'Active',
        sourceModule: 'Stock Adjustment', sourceId: m['Product ID'] || ''
      }));
    });

    // ---- Running drawer balance from Cash Book ----
    rows.forEach(function (row) { row.ts = String(row.ts || ''); });
    rows.sort(function (a, b) { return a.ts.localeCompare(b.ts); });

    const cashSources = {};
    rows.forEach(function (row, index) {
      if (row.referenceNo && row.ts && (row.cashIn || row.cashOut) && !row.isDeleted) {
        cashSources[String(row.referenceNo)] = { ts: row.ts, index: index };
      }
    });
    const cashBookSorted = cashBookRows.map(function (c) {
      const ref = String(c['Reference'] || '');
      const source = cashSources[ref];
      const postedAt = String(c['Created At'] || '');
      const businessDate = String(c['Date'] || '');
      const dateOnly = /^\d{4}-\d{2}-\d{2}(?:T00:00:00)?$/.test(businessDate);
      const nearSource = !!(postedAt && source &&
        Math.abs(new Date(postedAt).getTime() - new Date(source.ts).getTime()) <= 30000);
      const ts = nearSource ? source.ts : (postedAt || (dateOnly && source ? source.ts : businessDate));
      return {
        ts: ts,
        sourceIndex: source && source.ts === ts ? source.index : -1,
        delta: (Number(c['Credit']) || 0) - (Number(c['Debit']) || 0)
      };
    }).sort(function (a, b) {
      return a.ts.localeCompare(b.ts) || a.sourceIndex - b.sourceIndex;
    });

    let cbPointer = 0, currentBalance = null;
    rows.forEach(function (row, index) {
      while (cbPointer < cashBookSorted.length &&
        (cashBookSorted[cbPointer].ts < row.ts ||
          (cashBookSorted[cbPointer].ts === row.ts && cashBookSorted[cbPointer].sourceIndex <= index))) {
        currentBalance = roundMoney_((currentBalance === null ? 0 : currentBalance) + cashBookSorted[cbPointer].delta);
        cbPointer++;
      }
      row.runningCashBalance = currentBalance;
      if (!row.time) row.time = dayBookTimeFromTs_(row.ts);
    });

    const filtered = rows.filter(function (row) {
      if (dateFrom && row.date < dateFrom) return false;
      if (dateTo && row.date > dateTo) return false;
      if (moduleFilter && row.module !== moduleFilter) return false;
      if (methodFilter && row.paymentMethod !== methodFilter) return false;
      if (backdatedOnly && !row.isBackdated) return false;
      if (query) {
        const hay = (row.referenceNo + ' ' + row.party + ' ' + row.description + ' ' + row.transactionType).toLowerCase();
        if (hay.indexOf(query) === -1) return false;
      }
      return true;
    });

    filtered.sort(function (a, b) { return b.ts.localeCompare(a.ts); });

    const totals = { cashIn: 0, cashOut: 0, bankIn: 0, bankOut: 0 };
    filtered.forEach(function (r) {
      if (r.isDeleted) return;
      totals.cashIn = roundMoney_(totals.cashIn + r.cashIn); totals.cashOut = roundMoney_(totals.cashOut + r.cashOut);
      totals.bankIn = roundMoney_(totals.bankIn + r.bankIn); totals.bankOut = roundMoney_(totals.bankOut + r.bankOut);
    });
    totals.netCash = roundMoney_(totals.cashIn - totals.cashOut);
    totals.netBank = roundMoney_(totals.bankIn - totals.bankOut);

    const result = { rows: filtered, totals: totals, isAdmin: isAdmin, count: filtered.length };
    try {
      const raw = JSON.stringify(result);
      if (raw.length <= 90000) CacheService.getScriptCache().put(dayBookCacheKey, raw, 15);
    } catch (e) {}
    return ok_(result);
  } catch (err) {
    logError_('getDayBookTransactions', err);
    return fail_(err.message);
  }
}
