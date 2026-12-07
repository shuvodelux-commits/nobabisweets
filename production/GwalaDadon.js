/**
 * GwalaDadon.js
 * ---------------------------------------------------------------------
 * Nobabi Sweets (নবাবী সুইটস) — Phase 9: Gwala Dadon (গোয়ালা দাদন)
 * Supplier Advance, Bill Settlement Deduction, Refund & Passbook Engine.
 *
 * Double-Entry Accounting (keeps Balance Sheet at 0.00 variance):
 *  1. Advance Given ('Advance Given'):
 *     - Debits Gwala Dadon Asset (+amount)
 *     - Credits Cash / Bank / Mobile Banking (-amount)
 *  2. Bill Settlement ('Bill Settlement'):
 *     - Credits Gwala Dadon Asset (-dadonDeduct)
 *     - Credits Cash / Bank / Mobile Banking (-cashPaid)
 *     - Debits Supplier Payable (-totalSettled = -(dadonDeduct + cashPaid))
 *       via SUPPLIERS.Current Due & SUPPLIER_LEDGER (Type='Dadon Settlement')
 *  3. Dadon Refund ('Dadon Refund'):
 *     - Debits Cash / Bank / Mobile Banking (+refundAmount)
 *     - Credits Gwala Dadon Asset (-refundAmount)
 *  4. Full Edit & Delete freedom with exact reversals and passbook re-balance.
 * ---------------------------------------------------------------------
 */

function gdGetSupplierBalance_(supplierId, excludeDadonId) {
  const sid = String(supplierId || '');
  if (!sid) return 0;
  let bal = 0;
  activeRows_('GWALA_DADON').forEach(function (r) {
    if (String(r['Supplier ID'] || '') !== sid) return;
    if (excludeDadonId && String(r['Dadon ID'] || '') === String(excludeDadonId)) return;
    bal = roundMoney_(bal + (Number(r['Debit']) || 0) - (Number(r['Credit']) || 0));
  });
  return bal;
}

/**
 * Total live Gwala Dadon receivable asset across all suppliers.
 * Read by Reports.js -> getBalanceSheetReport() so Assets === Liabilities + Equity holds to 0.00.
 */
function getGwalaDadonTotalBalance_() {
  let total = 0;
  activeRows_('GWALA_DADON').forEach(function (r) {
    total = roundMoney_(total + (Number(r['Debit']) || 0) - (Number(r['Credit']) || 0));
  });
  return total;
}

/** Recomputes chronological running 'Balance After' for one Gwala after edits/deletes. */
function gdRecalcSupplierPassbook_(supplierId) {
  const sid = String(supplierId || '');
  if (!sid) return 0;
  const rows = activeRows_('GWALA_DADON').filter(function (r) {
    return String(r['Supplier ID'] || '') === sid;
  }).sort(function (a, b) {
    const ad = safeDateOnly_(a['Date']), bd = safeDateOnly_(b['Date']);
    if (ad !== bd) return ad < bd ? -1 : 1;
    return String(a['Dadon ID'] || '').localeCompare(String(b['Dadon ID'] || ''));
  });
  let running = 0;
  rows.forEach(function (r) {
    running = roundMoney_(running + (Number(r['Debit']) || 0) - (Number(r['Credit']) || 0));
    if (Math.abs((Number(r['Balance After']) || 0) - running) > 0.001) {
      updateRowFields_('GWALA_DADON', r._rowIndex, { 'Balance After': running });
    }
  });
  return running;
}

/** Reverses all Cash Book, Bank Book, and Supplier Payable/Ledger legs of one Dadon entry. */
function gdReverseEntryEffects_(row, user, reason, when) {
  const id = String(row['Dadon ID'] || '');
  const entryType = String(row['Entry Type'] || '');
  const method = String(row['Payment Method'] || '');
  const cashPaid = roundMoney_(Number(row['Cash Paid']) || 0);
  const credit = roundMoney_(Number(row['Credit']) || 0);
  const totalSettled = roundMoney_(Number(row['Total Settled']) || 0);

  const moneyMoved = entryType === 'Dadon Refund' ? credit : cashPaid;
  if (moneyMoved > 0) {
    if (method === 'Cash') {
      reverseCashBookEntriesForDelete_(function (c) {
        return String(c['Reference'] || '') === id;
      }, user, reason, when, 'Gwala Dadon Reversal');
    } else if (isBankLikePaymentMethod_(method)) {
      voidBankEntriesFor_(id, user, reason);
    }
  }

  if (entryType === 'Bill Settlement' && totalSettled > 0 && row['Supplier ID']) {
    adjustSupplierDue_(row['Supplier ID'], totalSettled);
    markMatchingDeleted_('SUPPLIER_LEDGER', function (l) {
      return String(l['Reference'] || '') === id;
    }, user, reason, when);
  }
}

/**
 * 1. Give Dadon Advance (দাদন প্রদান) to a Gwala / Milk Supplier.
 * payload = { supplierId, date, amount, paymentMethod, bankAccountId, notes, backdatedReason }
 */
function giveGwalaDadon(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    requireActiveCashSession_();
    payload = payload || {};

    const supplierId = sanitizeInput_(payload.supplierId);
    if (!supplierId) return fail_('Select a Gwala / Supplier.');
    const supplier = activeRows_('SUPPLIERS').filter(function (s) { return s['Supplier ID'] === supplierId; })[0];
    if (!supplier || supplier['Status'] === 'Inactive') return fail_('Selected Gwala / Supplier not found.');

    const amount = roundMoney_(Number(payload.amount) || 0);
    if (amount <= 0) return fail_('Dadon advance amount must be greater than zero.');

    const method = sanitizeInput_(payload.paymentMethod) || 'Cash';
    if (['Cash', 'Bank', 'Mobile Banking'].indexOf(method) === -1) {
      return fail_('Choose Cash, Bank, or Mobile Banking.');
    }
    const bank = resolveBankAccount_(method, payload.bankAccountId);
    const txDate = resolveTransactionDate_(token, 'sweetFactory', payload.date, payload.backdatedReason, 'Gwala Dadon Advance');
    const dateStr = txDate.dateStr;

    const prevBal = gdGetSupplierBalance_(supplierId);
    const balanceAfter = roundMoney_(prevBal + amount);
    const id = generateId_('GWALA_DADON');
    const now = new Date();
    const actorStr = actorName_(actor);
    const notes = sanitizeInput_(payload.notes);

    appendRow_('GWALA_DADON', {
      'Dadon ID': id,
      'Date': dateStr,
      'Supplier ID': supplierId,
      'Supplier Name': supplier['Supplier Name'],
      'Entry Type': 'Advance Given',
      'Debit': amount,
      'Credit': 0,
      'Cash Paid': amount,
      'Total Settled': 0,
      'Payment Method': method,
      'Bank Account ID': bank.id,
      'Bank Account Name': bank.name,
      'Balance After': balanceAfter,
      'Period From': '',
      'Period To': '',
      'Notes': notes || 'Gwala Dadon advance given',
      'Created By': actorStr,
      'Created At': now,
      'Is Backdated': txDate.isBackdated,
      'Backdated Days': txDate.backdatedDays,
      'Backdated Reason': txDate.reason
    });

    if (method === 'Cash') {
      addCashBookEntry_({
        Type: 'Gwala Dadon Advance',
        Reference: id,
        Description: 'Dadon advance to ' + supplier['Supplier Name'] + (notes ? ' — ' + notes : ''),
        Debit: amount,
        Credit: '',
        PaymentMethod: 'Cash',
        Date: dateStr
      });
    } else if (isBankLikePaymentMethod_(method)) {
      addBankBookEntry_(bank.id, {
        Type: 'Gwala Dadon Advance',
        Reference: id,
        Description: 'Dadon advance to ' + supplier['Supplier Name'] + (notes ? ' — ' + notes : ''),
        Debit: amount,
        Credit: '',
        Date: dateStr
      });
    }

    const finalBal = gdRecalcSupplierPassbook_(supplierId);
    return ok_({ dadonId: id, supplierId: supplierId, amount: amount, dadonBalance: finalBal });
  } catch (err) {
    logError_('giveGwalaDadon', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 2. Settle Gwala Milk Bill (বিল পরিশোধ ও দাদন কর্তন):
 * Deducts `dadonDeduct` from Gwala's Dadon balance and pays optional `cashPaid`
 * via Cash/Bank/Mobile Banking, reducing `SUPPLIERS.Current Due` by `dadonDeduct + cashPaid`.
 */
function settleGwalaBillWithDadon(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};

    const supplierId = sanitizeInput_(payload.supplierId);
    if (!supplierId) return fail_('Select a Gwala / Supplier.');
    const supplier = activeRows_('SUPPLIERS').filter(function (s) { return s['Supplier ID'] === supplierId; })[0];
    if (!supplier || supplier['Status'] === 'Inactive') return fail_('Selected Gwala / Supplier not found.');

    const dadonDeduct = roundMoney_(Number(payload.dadonDeduct) || 0);
    const cashPaid = roundMoney_(Number(payload.cashPaid) || 0);
    if (dadonDeduct < 0 || cashPaid < 0) return fail_('Amounts cannot be negative.');
    const totalSettled = roundMoney_(dadonDeduct + cashPaid);
    if (totalSettled <= 0) return fail_('Enter a Dadon deduction amount and/or Cash/Bank payout amount.');

    const currentDadon = gdGetSupplierBalance_(supplierId);
    if (dadonDeduct > currentDadon + 0.004) {
      return fail_('Dadon deduction (' + dadonDeduct + ') exceeds available Dadon balance (' + currentDadon + ').');
    }

    if (cashPaid > 0) requireActiveCashSession_();
    const method = cashPaid > 0 ? (sanitizeInput_(payload.paymentMethod) || 'Cash') : 'Dadon Deduction';
    if (cashPaid > 0 && ['Cash', 'Bank', 'Mobile Banking'].indexOf(method) === -1) {
      return fail_('Choose Cash, Bank, or Mobile Banking for cash payout.');
    }
    const bank = cashPaid > 0 ? resolveBankAccount_(method, payload.bankAccountId) : { id: '', name: '' };

    const txDate = resolveTransactionDate_(token, 'sweetFactory', payload.date, payload.backdatedReason, 'Gwala Bill Settlement');
    const dateStr = txDate.dateStr;
    const periodFrom = payload.periodFrom ? safeDateOnly_(payload.periodFrom) : '';
    const periodTo = payload.periodTo ? safeDateOnly_(payload.periodTo) : '';
    const notes = sanitizeInput_(payload.notes);
    const id = generateId_('GWALA_DADON');
    const now = new Date();
    const actorStr = actorName_(actor);
    const balanceAfter = roundMoney_(currentDadon - dadonDeduct);

    appendRow_('GWALA_DADON', {
      'Dadon ID': id,
      'Date': dateStr,
      'Supplier ID': supplierId,
      'Supplier Name': supplier['Supplier Name'],
      'Entry Type': 'Bill Settlement',
      'Debit': 0,
      'Credit': dadonDeduct,
      'Cash Paid': cashPaid,
      'Total Settled': totalSettled,
      'Payment Method': method,
      'Bank Account ID': bank.id,
      'Bank Account Name': bank.name,
      'Balance After': balanceAfter,
      'Period From': periodFrom,
      'Period To': periodTo,
      'Notes': notes || ('Bill settled: Dadon ' + dadonDeduct + ' + Paid ' + cashPaid),
      'Created By': actorStr,
      'Created At': now,
      'Is Backdated': txDate.isBackdated,
      'Backdated Days': txDate.backdatedDays,
      'Backdated Reason': txDate.reason
    });

    if (cashPaid > 0) {
      if (method === 'Cash') {
        addCashBookEntry_({
          Type: 'Gwala Settlement',
          Reference: id,
          Description: 'Gwala bill payout to ' + supplier['Supplier Name'] + (dadonDeduct > 0 ? ' (Dadon deducted ' + dadonDeduct + ')' : ''),
          Debit: cashPaid,
          Credit: '',
          PaymentMethod: 'Cash',
          Date: dateStr
        });
      } else if (isBankLikePaymentMethod_(method)) {
        addBankBookEntry_(bank.id, {
          Type: 'Gwala Settlement',
          Reference: id,
          Description: 'Gwala bill payout to ' + supplier['Supplier Name'] + (dadonDeduct > 0 ? ' (Dadon deducted ' + dadonDeduct + ')' : ''),
          Debit: cashPaid,
          Credit: '',
          Date: dateStr
        });
      }
    }

    // Reduce Supplier Payable & record audit row in SUPPLIER_LEDGER (Type='Dadon Settlement' avoids DayBook duplication)
    const newDue = roundMoney_((Number(supplier['Current Due']) || 0) - totalSettled);
    updateRowFields_('SUPPLIERS', supplier._rowIndex, { 'Current Due': newDue });
    appendRow_('SUPPLIER_LEDGER', {
      'Ledger ID': generateId_('SUPPLIER_LEDGER'),
      'Date': dateStr,
      'Supplier ID': supplierId,
      'Supplier Name': supplier['Supplier Name'],
      'Type': 'Dadon Settlement',
      'Reference': id,
      'Debit': '',
      'Credit': totalSettled,
      'Balance': newDue,
      'Notes': 'Dadon deducted ' + dadonDeduct + (cashPaid > 0 ? ' + Paid ' + cashPaid : '') + (notes ? ' — ' + notes : ''),
      'Payment Method': method,
      'Payment Amount': totalSettled,
      'Discount Amount': 0,
      'Discount Reason': '',
      'Is Backdated': txDate.isBackdated,
      'Backdated Days': txDate.backdatedDays,
      'Backdated Reason': txDate.reason,
      'Created By': actorStr,
      'Created At': now
    });

    const finalDadon = gdRecalcSupplierPassbook_(supplierId);
    return ok_({
      dadonId: id,
      supplierId: supplierId,
      dadonDeduct: dadonDeduct,
      cashPaid: cashPaid,
      totalSettled: totalSettled,
      dadonBalance: finalDadon,
      supplierDueAfter: newDue
    });
  } catch (err) {
    logError_('settleGwalaBillWithDadon', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 3. Receive Dadon Cash/Bank Refund directly back from a Gwala (দাদন ফেরত).
 */
function recordGwalaDadonRefund(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    requireActiveCashSession_();
    payload = payload || {};

    const supplierId = sanitizeInput_(payload.supplierId);
    if (!supplierId) return fail_('Select a Gwala / Supplier.');
    const supplier = activeRows_('SUPPLIERS').filter(function (s) { return s['Supplier ID'] === supplierId; })[0];
    if (!supplier || supplier['Status'] === 'Inactive') return fail_('Selected Gwala / Supplier not found.');

    const amount = roundMoney_(Number(payload.amount) || 0);
    if (amount <= 0) return fail_('Refund amount must be greater than zero.');

    const currentDadon = gdGetSupplierBalance_(supplierId);
    if (amount > currentDadon + 0.004) {
      return fail_('Refund (' + amount + ') exceeds available Dadon balance (' + currentDadon + ').');
    }

    const method = sanitizeInput_(payload.paymentMethod) || 'Cash';
    if (['Cash', 'Bank', 'Mobile Banking'].indexOf(method) === -1) {
      return fail_('Choose Cash, Bank, or Mobile Banking.');
    }
    const bank = resolveBankAccount_(method, payload.bankAccountId);
    const txDate = resolveTransactionDate_(token, 'sweetFactory', payload.date, payload.backdatedReason, 'Gwala Dadon Refund');
    const dateStr = txDate.dateStr;
    const notes = sanitizeInput_(payload.notes);
    const id = generateId_('GWALA_DADON');
    const now = new Date();
    const actorStr = actorName_(actor);
    const balanceAfter = roundMoney_(currentDadon - amount);

    appendRow_('GWALA_DADON', {
      'Dadon ID': id,
      'Date': dateStr,
      'Supplier ID': supplierId,
      'Supplier Name': supplier['Supplier Name'],
      'Entry Type': 'Dadon Refund',
      'Debit': 0,
      'Credit': amount,
      'Cash Paid': 0,
      'Total Settled': amount,
      'Payment Method': method,
      'Bank Account ID': bank.id,
      'Bank Account Name': bank.name,
      'Balance After': balanceAfter,
      'Period From': '',
      'Period To': '',
      'Notes': notes || 'Gwala Dadon cash/bank refund received',
      'Created By': actorStr,
      'Created At': now,
      'Is Backdated': txDate.isBackdated,
      'Backdated Days': txDate.backdatedDays,
      'Backdated Reason': txDate.reason
    });

    if (method === 'Cash') {
      addCashBookEntry_({
        Type: 'Gwala Dadon Refund',
        Reference: id,
        Description: 'Dadon refund from ' + supplier['Supplier Name'] + (notes ? ' — ' + notes : ''),
        Debit: '',
        Credit: amount,
        PaymentMethod: 'Cash',
        Date: dateStr
      });
    } else if (isBankLikePaymentMethod_(method)) {
      addBankBookEntry_(bank.id, {
        Type: 'Gwala Dadon Refund',
        Reference: id,
        Description: 'Dadon refund from ' + supplier['Supplier Name'] + (notes ? ' — ' + notes : ''),
        Debit: '',
        Credit: amount,
        Date: dateStr
      });
    }

    const finalBal = gdRecalcSupplierPassbook_(supplierId);
    return ok_({ dadonId: id, supplierId: supplierId, amount: amount, dadonBalance: finalBal });
  } catch (err) {
    logError_('recordGwalaDadonRefund', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 4. Full Edit/Update for any Gwala Dadon entry (Advance Given, Bill Settlement, or Dadon Refund).
 */
function updateGwalaDadonEntry(token, dadonId, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'edit');
    payload = payload || {};
    const id = sanitizeInput_(dadonId);
    const found = findRow_('GWALA_DADON', 'Dadon ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Dadon entry not found.');

    const old = found.row;
    const supplierId = String(old['Supplier ID'] || '');
    const supplier = activeRows_('SUPPLIERS').filter(function (s) { return s['Supplier ID'] === supplierId; })[0];
    if (!supplier) return fail_('Linked Gwala / Supplier not found.');

    const entryType = String(old['Entry Type'] || 'Advance Given');
    const dateStr = payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(old['Date']);
    const notes = payload.notes !== undefined ? sanitizeInput_(payload.notes) : String(old['Notes'] || '');
    const otherBal = gdGetSupplierBalance_(supplierId, id);

    let nextDebit = 0, nextCredit = 0, nextCashPaid = 0, nextTotalSettled = 0;
    let nextMethod = String(old['Payment Method'] || 'Cash');
    let nextBank = { id: '', name: '' };

    if (entryType === 'Advance Given') {
      const amt = payload.amount !== undefined && payload.amount !== ''
        ? roundMoney_(Number(payload.amount) || 0)
        : roundMoney_(Number(old['Debit']) || 0);
      if (amt <= 0) return fail_('Advance amount must be greater than zero.');
      if (roundMoney_(otherBal + amt) < -0.004) {
        return fail_('Cannot reduce advance below already deducted/refunded Dadon amount.');
      }
      requireActiveCashSession_();
      nextDebit = amt;
      nextCashPaid = amt;
      nextMethod = sanitizeInput_(payload.paymentMethod) || nextMethod || 'Cash';
      if (['Cash', 'Bank', 'Mobile Banking'].indexOf(nextMethod) === -1) return fail_('Choose Cash, Bank, or Mobile Banking.');
      nextBank = resolveBankAccount_(nextMethod, payload.bankAccountId !== undefined ? payload.bankAccountId : old['Bank Account ID']);
    } else if (entryType === 'Bill Settlement') {
      const deduct = payload.dadonDeduct !== undefined && payload.dadonDeduct !== ''
        ? roundMoney_(Number(payload.dadonDeduct) || 0)
        : roundMoney_(Number(old['Credit']) || 0);
      const paid = payload.cashPaid !== undefined && payload.cashPaid !== ''
        ? roundMoney_(Number(payload.cashPaid) || 0)
        : roundMoney_(Number(old['Cash Paid']) || 0);
      if (deduct < 0 || paid < 0) return fail_('Amounts cannot be negative.');
      if (roundMoney_(deduct + paid) <= 0) return fail_('Enter Dadon deduction and/or Cash/Bank payout.');
      if (deduct > otherBal + 0.004) {
        return fail_('Dadon deduction (' + deduct + ') exceeds available Dadon balance (' + otherBal + ').');
      }
      if (paid > 0 || (Number(old['Cash Paid']) || 0) > 0) requireActiveCashSession_();
      nextCredit = deduct;
      nextCashPaid = paid;
      nextTotalSettled = roundMoney_(deduct + paid);
      nextMethod = paid > 0
        ? (sanitizeInput_(payload.paymentMethod) || (old['Payment Method'] === 'Dadon Deduction' ? 'Cash' : old['Payment Method']) || 'Cash')
        : 'Dadon Deduction';
      if (paid > 0 && ['Cash', 'Bank', 'Mobile Banking'].indexOf(nextMethod) === -1) return fail_('Choose Cash, Bank, or Mobile Banking.');
      nextBank = paid > 0
        ? resolveBankAccount_(nextMethod, payload.bankAccountId !== undefined ? payload.bankAccountId : old['Bank Account ID'])
        : { id: '', name: '' };
    } else {
      const amt = payload.amount !== undefined && payload.amount !== ''
        ? roundMoney_(Number(payload.amount) || 0)
        : roundMoney_(Number(old['Credit']) || 0);
      if (amt <= 0) return fail_('Refund amount must be greater than zero.');
      if (amt > otherBal + 0.004) {
        return fail_('Refund (' + amt + ') exceeds available Dadon balance (' + otherBal + ').');
      }
      requireActiveCashSession_();
      nextCredit = amt;
      nextTotalSettled = amt;
      nextMethod = sanitizeInput_(payload.paymentMethod) || nextMethod || 'Cash';
      if (['Cash', 'Bank', 'Mobile Banking'].indexOf(nextMethod) === -1) return fail_('Choose Cash, Bank, or Mobile Banking.');
      nextBank = resolveBankAccount_(nextMethod, payload.bankAccountId !== undefined ? payload.bankAccountId : old['Bank Account ID']);
    }

    const now = new Date();
    const actorStr = actorName_(actor);

    // 1. Reverse previous Cash/Bank/Supplier legs
    gdReverseEntryEffects_(old, actor, 'Gwala Dadon edited', now);

    // 2. Update row
    updateRowFields_('GWALA_DADON', found.rowIndex, {
      'Date': dateStr,
      'Debit': nextDebit,
      'Credit': nextCredit,
      'Cash Paid': nextCashPaid,
      'Total Settled': nextTotalSettled,
      'Payment Method': nextMethod,
      'Bank Account ID': nextBank.id,
      'Bank Account Name': nextBank.name,
      'Period From': payload.periodFrom !== undefined ? (payload.periodFrom ? safeDateOnly_(payload.periodFrom) : '') : old['Period From'],
      'Period To': payload.periodTo !== undefined ? (payload.periodTo ? safeDateOnly_(payload.periodTo) : '') : old['Period To'],
      'Notes': notes
    });

    // 3. Re-post Cash/Bank/Supplier legs
    if (entryType === 'Advance Given') {
      if (nextMethod === 'Cash') {
        addCashBookEntry_({
          Type: 'Gwala Dadon Advance', Reference: id,
          Description: 'Dadon advance to ' + supplier['Supplier Name'] + (notes ? ' — ' + notes : ''),
          Debit: nextDebit, Credit: '', PaymentMethod: 'Cash', Date: dateStr
        });
      } else if (isBankLikePaymentMethod_(nextMethod)) {
        addBankBookEntry_(nextBank.id, {
          Type: 'Gwala Dadon Advance', Reference: id,
          Description: 'Dadon advance to ' + supplier['Supplier Name'] + (notes ? ' — ' + notes : ''),
          Debit: nextDebit, Credit: '', Date: dateStr
        });
      }
    } else if (entryType === 'Bill Settlement') {
      if (nextCashPaid > 0) {
        if (nextMethod === 'Cash') {
          addCashBookEntry_({
            Type: 'Gwala Settlement', Reference: id,
            Description: 'Gwala bill payout to ' + supplier['Supplier Name'] + (nextCredit > 0 ? ' (Dadon deducted ' + nextCredit + ')' : ''),
            Debit: nextCashPaid, Credit: '', PaymentMethod: 'Cash', Date: dateStr
          });
        } else if (isBankLikePaymentMethod_(nextMethod)) {
          addBankBookEntry_(nextBank.id, {
            Type: 'Gwala Settlement', Reference: id,
            Description: 'Gwala bill payout to ' + supplier['Supplier Name'] + (nextCredit > 0 ? ' (Dadon deducted ' + nextCredit + ')' : ''),
            Debit: nextCashPaid, Credit: '', Date: dateStr
          });
        }
      }
      const latestSup = activeRows_('SUPPLIERS').filter(function (s) { return s['Supplier ID'] === supplierId; })[0];
      const newDue = roundMoney_((Number(latestSup['Current Due']) || 0) - nextTotalSettled);
      updateRowFields_('SUPPLIERS', latestSup._rowIndex, { 'Current Due': newDue });
      appendRow_('SUPPLIER_LEDGER', {
        'Ledger ID': generateId_('SUPPLIER_LEDGER'),
        'Date': dateStr,
        'Supplier ID': supplierId,
        'Supplier Name': latestSup['Supplier Name'],
        'Type': 'Dadon Settlement',
        'Reference': id,
        'Debit': '',
        'Credit': nextTotalSettled,
        'Balance': newDue,
        'Notes': 'Edited settlement: Dadon ' + nextCredit + (nextCashPaid > 0 ? ' + Paid ' + nextCashPaid : '') + (notes ? ' — ' + notes : ''),
        'Payment Method': nextMethod,
        'Payment Amount': nextTotalSettled,
        'Discount Amount': 0,
        'Discount Reason': '',
        'Created By': actorStr,
        'Created At': now
      });
    } else {
      if (nextMethod === 'Cash') {
        addCashBookEntry_({
          Type: 'Gwala Dadon Refund', Reference: id,
          Description: 'Dadon refund from ' + supplier['Supplier Name'] + (notes ? ' — ' + notes : ''),
          Debit: '', Credit: nextCredit, PaymentMethod: 'Cash', Date: dateStr
        });
      } else if (isBankLikePaymentMethod_(nextMethod)) {
        addBankBookEntry_(nextBank.id, {
          Type: 'Gwala Dadon Refund', Reference: id,
          Description: 'Dadon refund from ' + supplier['Supplier Name'] + (notes ? ' — ' + notes : ''),
          Debit: '', Credit: nextCredit, Date: dateStr
        });
      }
    }

    const finalBal = gdRecalcSupplierPassbook_(supplierId);
    return ok_({ dadonId: id, dadonBalance: finalBal });
  } catch (err) {
    logError_('updateGwalaDadonEntry', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 5. Delete & Reverse any Gwala Dadon entry cleanly.
 */
function deleteGwalaDadonEntry(token, dadonId, reason) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const id = sanitizeInput_(dadonId);
    const found = findRow_('GWALA_DADON', 'Dadon ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Dadon entry not found.');

    const row = found.row;
    const user = requireDeletePermission_(token, 'sweetFactory', row['Date']);
    const entryType = String(row['Entry Type'] || '');
    const moneyMoved = entryType === 'Dadon Refund' ? (Number(row['Credit']) || 0) : (Number(row['Cash Paid']) || 0);
    if (moneyMoved > 0) requireActiveCashSession_();

    // Prevent deleting an advance if remaining Dadon balance would drop below 0
    if (entryType === 'Advance Given') {
      const remAfterDelete = gdGetSupplierBalance_(row['Supplier ID'], id);
      if (remAfterDelete < -0.004) {
        return fail_('Delete or reduce linked Dadon settlements/refunds first before deleting this advance.');
      }
    }

    const cleanReason = sanitizeInput_(reason) || 'Deleted by user';
    const now = new Date();
    gdReverseEntryEffects_(row, user, cleanReason, now);
    markRowDeleted_('GWALA_DADON', found.rowIndex, user, cleanReason, now);
    const finalBal = gdRecalcSupplierPassbook_(row['Supplier ID']);
    logDeletion_('sweetFactory', id, '', cleanReason, user);

    return ok_({ dadonId: id, dadonBalance: finalBal });
  } catch (err) {
    logError_('deleteGwalaDadonEntry', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 6. Read-only Gwala Dadon Passbook & Per-Gwala Summary for UI.
 */
function getGwalaDadonSummary(token, filters) {
  try {
    requirePermission_(token, 'sweetFactory', 'view');
    filters = filters || {};
    const dateFrom = sanitizeInput_(filters.dateFrom);
    const dateTo = sanitizeInput_(filters.dateTo);
    const supplierFilter = sanitizeInput_(filters.supplierId);

    const suppliers = activeRows_('SUPPLIERS').filter(function (s) { return s['Status'] !== 'Inactive'; });
    const allDadon = activeRows_('GWALA_DADON');
    const allMilk = activeRows_('FACTORY_MILK_PURCHASES');

    const byGwala = {};
    suppliers.forEach(function (s) {
      byGwala[s['Supplier ID']] = {
        supplierId: s['Supplier ID'],
        supplierName: s['Supplier Name'],
        phone: s['Phone'] || '',
        totalAdvanceGiven: 0,
        totalDeducted: 0,
        totalRefunded: 0,
        dadonBalance: 0,
        milkDuePayable: roundMoney_(Number(s['Current Due']) || 0),
        periodMilkKg: 0,
        periodMilkAmount: 0
      };
    });

    allDadon.forEach(function (r) {
      const sid = String(r['Supplier ID'] || '');
      if (!byGwala[sid]) {
        byGwala[sid] = {
          supplierId: sid,
          supplierName: r['Supplier Name'] || sid,
          phone: '',
          totalAdvanceGiven: 0,
          totalDeducted: 0,
          totalRefunded: 0,
          dadonBalance: 0,
          milkDuePayable: 0,
          periodMilkKg: 0,
          periodMilkAmount: 0
        };
      }
      const g = byGwala[sid];
      const deb = Number(r['Debit']) || 0;
      const cred = Number(r['Credit']) || 0;
      g.totalAdvanceGiven = roundMoney_(g.totalAdvanceGiven + deb);
      if (r['Entry Type'] === 'Dadon Refund') g.totalRefunded = roundMoney_(g.totalRefunded + cred);
      else g.totalDeducted = roundMoney_(g.totalDeducted + cred);
      g.dadonBalance = roundMoney_(g.dadonBalance + deb - cred);
    });

    allMilk.forEach(function (m) {
      const sid = String(m['Supplier ID'] || '');
      if (!sid || !byGwala[sid]) return;
      const ds = safeDateOnly_(m['Date']);
      if (dateFrom && ds < dateFrom) return;
      if (dateTo && ds > dateTo) return;
      byGwala[sid].periodMilkKg = roundMoney_(byGwala[sid].periodMilkKg + (Number(m['Milk Kg']) || 0));
      byGwala[sid].periodMilkAmount = roundMoney_(byGwala[sid].periodMilkAmount + (Number(m['Total Amount']) || 0));
    });

    const gwalaList = Object.keys(byGwala).map(function (k) { return byGwala[k]; }).filter(function (g) {
      return g.dadonBalance !== 0 || g.totalAdvanceGiven > 0 || g.milkDuePayable !== 0 || g.periodMilkKg > 0;
    }).sort(function (a, b) { return b.dadonBalance - a.dadonBalance || b.milkDuePayable - a.milkDuePayable; });

    const entries = allDadon.filter(function (r) {
      const ds = safeDateOnly_(r['Date']);
      if (dateFrom && ds < dateFrom) return false;
      if (dateTo && ds > dateTo) return false;
      if (supplierFilter && String(r['Supplier ID'] || '') !== supplierFilter) return false;
      return true;
    }).reverse();

    let totalDadonOutstanding = 0, totalMilkPayable = 0;
    let periodAdvanceGiven = 0, periodDeducted = 0, periodCashPaid = 0, periodRefunded = 0;
    gwalaList.forEach(function (g) {
      totalDadonOutstanding = roundMoney_(totalDadonOutstanding + g.dadonBalance);
      totalMilkPayable = roundMoney_(totalMilkPayable + Math.max(0, g.milkDuePayable));
    });
    entries.forEach(function (r) {
      periodAdvanceGiven = roundMoney_(periodAdvanceGiven + (Number(r['Debit']) || 0));
      if (r['Entry Type'] === 'Dadon Refund') periodRefunded = roundMoney_(periodRefunded + (Number(r['Credit']) || 0));
      else periodDeducted = roundMoney_(periodDeducted + (Number(r['Credit']) || 0));
      if (r['Entry Type'] === 'Bill Settlement') periodCashPaid = roundMoney_(periodCashPaid + (Number(r['Cash Paid']) || 0));
    });

    return ok_({
      totals: {
        totalDadonOutstanding: totalDadonOutstanding,
        totalMilkPayable: totalMilkPayable,
        periodAdvanceGiven: periodAdvanceGiven,
        periodDeducted: periodDeducted,
        periodCashPaid: periodCashPaid,
        periodRefunded: periodRefunded
      },
      gwalaList: gwalaList,
      entries: entries
    });
  } catch (err) {
    logError_('getGwalaDadonSummary', err);
    return fail_(err.message);
  }
}
