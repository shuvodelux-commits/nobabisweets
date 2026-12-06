/**
 * SweetFactory.js
 * ---------------------------------------------------------------------
 * Nobabi Sweets (নবাবী সুইটস) — Integrated Factory & Damage Accounting
 *
 * Reuses existing ERP primitives (Database.js, Auth.js, Utils.js,
 * CashBook.js, BankBook.js, Suppliers.js, StockLots.js, DeleteEngine.js,
 * and EXPENSES) so POS sales, Supplier ledgers, Cash/Bank books, Profit
 * & Loss, and Double-Entry Balance Sheet stay 100% reconciled.
 *
 * Core KISS Flows:
 *  1. Separate Milk Buying:
 *     - Sweets Milk (মিষ্টির দুধ) vs Doi Milk (দইয়ের দুধ)
 *     - Mon × 40 = Kg (or direct Kg), paid via Cash / Bank / MFS / Supplier Due
 *  2. Sweets Factory:
 *     - Milk -> Chhana (ছানা) -> Finished Misti / Sandesh (মিষ্টি / সন্দেশ)
 *     - Tracks Factory Stock Kg vs Dispatched Shop Stock Kg
 *  3. Doi Factory:
 *     - Evening/Night Karigor entry across 6 pot types:
 *       2 kg Doi, 1 kg Doi, Sara Doi, Bati Doi, Tok Doi, Shahi Doi
 *     - Supports 1-click "Doi Not Set / Full Milk Damage" (e.g. 80 kg milk ruined)
 *  4. Factory -> Shop Dispatch:
 *     - Mints real Shop FIFO lots via createInboundLot_() so posv2.html sells
 *       dispatched items immediately (and settles any negative oversold stock)
 *  5. 4-Way Damage Engine:
 *     - Factory Doi Damage (e.g. 80 kg milk not set, or broken/spoiled pots)
 *     - Factory Sweets Damage (curdled milk, spoiled chhana, or ruined misti)
 *     - Shop Sweets Damage (unsold/expired sweets in shop -> consumes Shop FIFO lots)
 *     - Shop Doi Damage (unsold/soured doi in shop -> consumes Shop FIFO lots)
 *  6. Full Edit, Update & Delete Freedom with complete ledger/stock reversal.
 * ---------------------------------------------------------------------
 */

const NOBABI_DOI_POT_TYPES = Object.freeze([
  { name: '2 kg Doi (২ কেজি দই)', unit: 'pcs', defaultPrice: 520 },
  { name: '1 kg Doi (১ কেজি দই)', unit: 'pcs', defaultPrice: 270 },
  { name: 'Sara Doi (সারা দই)', unit: 'pcs', defaultPrice: 220 },
  { name: 'Bati Doi (বাটি দই)', unit: 'pcs', defaultPrice: 60 },
  { name: 'Tok Doi (টক দই)', unit: 'pcs', defaultPrice: 180 },
  { name: 'Shahi Doi (শাহী দই)', unit: 'pcs', defaultPrice: 350 }
]);

const NOBABI_DEFAULT_SWEETS = Object.freeze([
  { name: 'Chhanar Misti (ছানার মিষ্টি)', unit: 'kg', defaultPrice: 360 },
  { name: 'Rosogolla (রসগোল্লা)', unit: 'kg', defaultPrice: 320 },
  { name: 'Sandesh (সন্দেশ)', unit: 'kg', defaultPrice: 480 },
  { name: 'Chomchom (চমচম)', unit: 'kg', defaultPrice: 380 },
  { name: 'Kalojam (কালোজাম)', unit: 'kg', defaultPrice: 360 }
]);

const NOBABI_EXPENSE_CATS = Object.freeze({
  MILK_SWEETS: 'Milk Purchase - Sweets',
  MILK_DOI: 'Milk Purchase - Doi',
  DMG_FACTORY_SWEETS: 'Factory Damage - Sweets',
  DMG_FACTORY_DOI: 'Factory Damage - Doi',
  DMG_SHOP_SWEETS: 'Shop Damage - Sweets',
  DMG_SHOP_DOI: 'Shop Damage - Doi'
});

function sfNormalizeSide_(side) {
  const s = String(side || '').trim().toLowerCase();
  if (s === 'doi') return 'Doi';
  if (s === 'sweets' || s === 'sweet' || s === 'misti') return 'Sweets';
  throw new Error('Choose Sweets or Doi side.');
}

function sfEnsureExpenseCategory_(catName, desc) {
  const existing = getAllRows_('EXPENSE_CATEGORIES').filter(function (c) {
    return String(c['Category Name'] || '').toLowerCase() === String(catName).toLowerCase();
  })[0];
  if (existing) return existing['Category ID'];
  const id = generateId_('EXPENSE_CATEGORIES');
  appendRow_('EXPENSE_CATEGORIES', {
    'Category ID': id,
    'Category Name': catName,
    'Description': desc || catName,
    'Status': 'Active',
    'Created At': new Date()
  });
  return id;
}

function sfEnsureUnit_(unitName) {
  const existing = getAllRows_('PRODUCT_UNITS').filter(function (u) {
    return String(u['Unit Name'] || '').toLowerCase() === String(unitName).toLowerCase();
  })[0];
  if (!existing) {
    appendRow_('PRODUCT_UNITS', {
      'Unit ID': generateId_('PRODUCT_UNITS'),
      'Unit Name': unitName,
      'Status': 'Active',
      'Created At': new Date()
    });
  }
}

function sfEnsureCategory_(catName) {
  const existing = getAllRows_('PRODUCT_CATEGORIES').filter(function (c) {
    return String(c['Category Name'] || '').toLowerCase() === String(catName).toLowerCase();
  })[0];
  if (!existing) {
    appendRow_('PRODUCT_CATEGORIES', {
      'Category ID': generateId_('PRODUCT_CATEGORIES'),
      'Category Name': catName,
      'Status': 'Active',
      'Created At': new Date()
    });
  }
}

/**
 * Ensures the 6 Doi pot products + core Sweets products + Damage/Milk expense
 * categories exist in standard ERP tables so POS and Reports work out of the box.
 */
function seedSweetFactoryMasterData_() {
  sfEnsureCategory_('Sweets');
  sfEnsureCategory_('Doi');
  sfEnsureUnit_('kg');
  sfEnsureUnit_('pcs');

  Object.keys(NOBABI_EXPENSE_CATS).forEach(function (k) {
    sfEnsureExpenseCategory_(NOBABI_EXPENSE_CATS[k], 'Nobabi Sweets Factory & Shop Accounting');
  });

  const existingProducts = getAllRows_('PRODUCTS');
  const byName = {};
  existingProducts.forEach(function (p) {
    if (!isDeleted_(p)) byName[String(p['Product Name'] || '').trim().toLowerCase()] = p;
  });

  const now = new Date();
  NOBABI_DOI_POT_TYPES.forEach(function (item) {
    if (byName[item.name.toLowerCase()]) return;
    appendRow_('PRODUCTS', {
      'Product ID': generateId_('PRODUCTS'),
      'Product Name': item.name,
      'Brand': 'Nobabi Sweets',
      'Category': 'Doi',
      'Unit': item.unit,
      'Barcode': '',
      'Purchase Price': 0,
      'Selling Price': item.defaultPrice,
      'Current Stock': 0,
      'Minimum Stock': 2,
      'Status': 'Active',
      'Created At': now,
      'Updated At': now,
      'Product Type': 'Standard'
    });
  });

  NOBABI_DEFAULT_SWEETS.forEach(function (item) {
    if (byName[item.name.toLowerCase()]) return;
    appendRow_('PRODUCTS', {
      'Product ID': generateId_('PRODUCTS'),
      'Product Name': item.name,
      'Brand': 'Nobabi Sweets',
      'Category': 'Sweets',
      'Unit': item.unit,
      'Barcode': '',
      'Purchase Price': 0,
      'Selling Price': item.defaultPrice,
      'Current Stock': 0,
      'Minimum Stock': 2,
      'Status': 'Active',
      'Created At': now,
      'Updated At': now,
      'Product Type': 'Standard'
    });
  });
}

function seedSweetFactoryProductsMenu_() {
  const ui = SpreadsheetApp.getUi();
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    seedSweetFactoryMasterData_();
    SpreadsheetApp.flush();
    ui.alert('Nobabi Sweets Ready', 'Default Sweets, 6 Doi pot types, and Factory/Shop Damage categories are ready.', ui.ButtonSet.OK);
    return ok_('Seeded');
  } catch (err) {
    logError_('seedSweetFactoryProductsMenu_', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

/** Finds or creates a Shop Product row for a Sweet or Doi item so dispatch/POS always resolves a valid Product ID. */
function sfResolveOrCreateProduct_(productId, itemName, side, unit, unitCost) {
  const cleanId = sanitizeInput_(productId);
  const cleanName = sanitizeInput_(itemName);
  const all = getAllRows_('PRODUCTS');

  if (cleanId) {
    const byId = all.filter(function (p) { return !isDeleted_(p) && String(p['Product ID']) === cleanId; })[0];
    if (byId) return byId;
  }
  if (!cleanName) throw new Error('Product / Item name is required.');

  const byName = all.filter(function (p) {
    return !isDeleted_(p) && String(p['Product Name'] || '').trim().toLowerCase() === cleanName.toLowerCase();
  })[0];
  if (byName) return byName;

  const category = side === 'Doi' ? 'Doi' : 'Sweets';
  const resolvedUnit = unit || (side === 'Doi' ? 'pcs' : 'kg');
  sfEnsureCategory_(category);
  sfEnsureUnit_(resolvedUnit);

  const newId = generateId_('PRODUCTS');
  const now = new Date();
  const cost = roundMoney_(Number(unitCost) || 0);
  appendRow_('PRODUCTS', {
    'Product ID': newId,
    'Product Name': cleanName,
    'Brand': 'Nobabi Sweets',
    'Category': category,
    'Unit': resolvedUnit,
    'Barcode': '',
    'Purchase Price': cost,
    'Selling Price': cost,
    'Current Stock': 0,
    'Minimum Stock': 2,
    'Status': 'Active',
    'Created At': now,
    'Updated At': now,
    'Product Type': 'Standard'
  });
  return findFirstRow_('PRODUCTS', 'Product ID', newId);
}

/** Posts an internal expense row linked to a Factory Milk Purchase or Damage record so P&L and Balance Sheet stay exact. */
function sfPostLinkedExpense_(opts) {
  const amount = roundMoney_(Number(opts.amount) || 0);
  if (amount <= 0) return '';
  const catId = sfEnsureExpenseCategory_(opts.categoryName, opts.categoryName);
  const expId = generateId_('EXPENSES');
  const now = new Date();
  appendRow_('EXPENSES', {
    'Expense ID': expId,
    'Date': opts.dateStr,
    'Category ID': catId,
    'Category Name': opts.categoryName,
    'Ledger ID': opts.supplierId || '',
    'Ledger Name': opts.supplierName || 'Nobabi Factory',
    'Amount': amount,
    'Payment Method': opts.paymentMethod || 'Internal',
    'Description': opts.description || opts.categoryName,
    'Reference No': opts.referenceId || '',
    'Notes': opts.notes || '',
    'Status': 'Active',
    'Created By': opts.actor || 'System',
    'Created At': now,
    'Bank Account ID': opts.bankAccountId || '',
    'Bank Account Name': opts.bankAccountName || '',
    'Is Backdated': opts.isBackdated ? 'TRUE' : '',
    'Backdated Days': opts.backdatedDays || 0,
    'Backdated Reason': opts.backdatedReason || ''
  });
  return expId;
}

function sfVoidLinkedExpenses_(referenceId, user, reason, when) {
  markMatchingDeleted_('EXPENSES', function (e) {
    return String(e['Reference No'] || '') === String(referenceId);
  }, user, reason, when || new Date());
}

function sfParseCostLots_(text) {
  return String(text || '').split('|').map(function (part) {
    const f = part.split(':');
    if (f.length < 3) return null;
    const qty = Number(f[1]);
    const unitCost = Number(f[2]);
    return qty > 0 && isFinite(unitCost) ? { lotId: f[0] || '', qty: qty, unitCost: unitCost } : null;
  }).filter(function (e) { return !!e; });
}

function sfFormatCostLots_(entries) {
  return (entries || []).filter(function (e) { return (Number(e.qty) || 0) > 0; }).map(function (e) {
    return (e.lotId || '') + ':' + Number(e.qty) + ':' + Number(e.unitCost || 0);
  }).join('|');
}

// =====================================================================
// 1. MILK PURCHASES (Sweets Milk vs Doi Milk — Mon × 40 = Kg)
// =====================================================================

function sfRecalcMilkPurchaseUsage_(milkPurchaseId) {
  const id = sanitizeInput_(milkPurchaseId);
  if (!id) return;
  const found = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', id);
  if (!found || isDeleted_(found.row)) return;
  const m = found.row;
  const totalKg = Number(m['Milk Kg']) || 0;

  let usedKg = 0;
  activeRows_('FACTORY_SWEET_BATCHES').forEach(function (b) {
    if (String(b['Milk Purchase ID'] || '') === id) usedKg += (Number(b['Milk Used Kg']) || 0);
  });
  activeRows_('FACTORY_DOI_BATCHES').forEach(function (b) {
    if (String(b['Milk Purchase ID'] || '') === id) usedKg += (Number(b['Milk Used Kg']) || 0);
  });

  let damagedKg = 0;
  activeRows_('DAMAGE_LOGS').forEach(function (d) {
    if (String(d['Ref ID'] || '') === id && String(d['Damage Stage'] || '') === 'Raw_Milk_Failed') {
      damagedKg += (Number(d['Quantity']) || 0);
    }
  });

  const remKg = roundMoney_(totalKg - usedKg - damagedKg);
  const status = damagedKg >= totalKg - 0.0001 && totalKg > 0
    ? 'Full_Damage'
    : (remKg <= 0.0001 && totalKg > 0 ? 'Consumed' : 'Active');

  updateRowFields_('FACTORY_MILK_PURCHASES', found.rowIndex, {
    'Used Kg': roundMoney_(usedKg),
    'Damaged Kg': roundMoney_(damagedKg),
    'Remaining Kg': remKg,
    'Batch Status': status
  });
}

function sfUndoMilkPurchaseFinancials_(row, user, reason, when) {
  const id = row['Milk Purchase ID'];
  const paid = roundMoney_(Number(row['Paid Amount']) || 0);
  const due = roundMoney_(Number(row['Due Amount']) || 0);
  const method = String(row['Payment Method'] || '');

  sfVoidLinkedExpenses_(id, user, reason, when);

  if (paid > 0) {
    if (method === 'Cash') {
      reverseCashBookEntriesForDelete_(function (c) {
        return String(c['Reference'] || '') === id;
      }, user, reason, when, 'Milk Purchase Reversal');
    } else if (isBankLikePaymentMethod_(method)) {
      voidBankEntriesFor_(id, user, reason);
    }
  }
  if (due > 0 && row['Supplier ID']) {
    adjustSupplierDue_(row['Supplier ID'], -due);
    markMatchingDeleted_('SUPPLIER_LEDGER', function (l) {
      return String(l['Reference'] || '') === id;
    }, user, reason, when);
  }
}

/**
 * payload = {
 *   side: 'Sweets' | 'Doi',
 *   date, backdatedReason, supplierId,
 *   monQty, milkKg, ratePerKg,
 *   paidAmount, paymentMethod, bankAccountId, notes
 * }
 */
function createMilkPurchase(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    requireActiveCashSession_();
    payload = payload || {};

    const side = sfNormalizeSide_(payload.side);
    const txDate = resolveTransactionDate_(token, 'sweetFactory', payload.date, payload.backdatedReason, 'Milk Purchase');
    const dateStr = txDate.dateStr;

    const monQty = Number(payload.monQty) || 0;
    const milkKg = (Number(payload.milkKg) || 0) > 0 ? roundMoney_(Number(payload.milkKg)) : roundMoney_(monQty * 40);
    if (milkKg <= 0) return fail_('Enter Milk quantity in Mon (×40) or Kg.');

    const rate = Number(payload.ratePerKg);
    if (!isValidNonNegativeNumber_(payload.ratePerKg) || rate <= 0) {
      return fail_('Enter a valid Milk rate per kg.');
    }
    const totalAmount = roundMoney_(milkKg * rate);
    let paidAmount = isValidNonNegativeNumber_(payload.paidAmount) ? roundMoney_(Number(payload.paidAmount)) : 0;
    if (paidAmount > totalAmount) paidAmount = totalAmount;
    const dueAmount = roundMoney_(totalAmount - paidAmount);

    let supplierId = sanitizeInput_(payload.supplierId);
    let supplierName = 'Cash Milk Purchase';
    let supplierRow = null;
    if (supplierId) {
      supplierRow = activeRows_('SUPPLIERS').filter(function (s) { return s['Supplier ID'] === supplierId; })[0];
      if (!supplierRow) return fail_('Selected Gwala / Supplier not found.');
      supplierName = supplierRow['Supplier Name'];
    } else if (dueAmount > 0) {
      return fail_('Select a Gwala / Supplier when buying milk on Due.');
    }

    const paymentMethod = paidAmount > 0 ? (sanitizeInput_(payload.paymentMethod) || 'Cash') : 'Due';
    const bank = paidAmount > 0 ? resolveBankAccount_(paymentMethod, payload.bankAccountId) : { id: '', name: '' };
    const paymentStatus = dueAmount <= 0 ? 'Paid' : (paidAmount > 0 ? 'Partial' : 'Due');

    const id = generateId_('FACTORY_MILK_PURCHASES');
    const now = new Date();
    const actorStr = actorName_(actor);
    const computedMon = monQty > 0 ? roundMoney_(monQty) : roundMoney_(milkKg / 40);

    appendRow_('FACTORY_MILK_PURCHASES', {
      'Milk Purchase ID': id,
      'Date': dateStr,
      'Side': side,
      'Supplier ID': supplierId,
      'Supplier Name': supplierName,
      'Mon Qty': computedMon,
      'Milk Kg': milkKg,
      'Rate Per Kg': roundMoney_(rate),
      'Total Amount': totalAmount,
      'Paid Amount': paidAmount,
      'Due Amount': dueAmount,
      'Payment Status': paymentStatus,
      'Payment Method': paymentMethod,
      'Bank Account ID': bank.id,
      'Bank Account Name': bank.name,
      'Used Kg': 0,
      'Damaged Kg': 0,
      'Remaining Kg': milkKg,
      'Batch Status': 'Active',
      'Notes': sanitizeInput_(payload.notes),
      'Created By': actorStr,
      'Created At': now,
      'Is Backdated': txDate.isBackdated,
      'Backdated Days': txDate.backdatedDays,
      'Backdated Reason': txDate.reason
    });

    // Book milk purchase cost in Expenses so P&L and Balance Sheet stay balanced
    sfPostLinkedExpense_({
      dateStr: dateStr,
      categoryName: side === 'Doi' ? NOBABI_EXPENSE_CATS.MILK_DOI : NOBABI_EXPENSE_CATS.MILK_SWEETS,
      supplierId: supplierId,
      supplierName: supplierName,
      amount: totalAmount,
      paymentMethod: paymentMethod,
      description: side + ' Milk (' + computedMon + ' Mon / ' + milkKg + ' kg @ ' + rate + ') — ' + id,
      referenceId: id,
      notes: sanitizeInput_(payload.notes),
      actor: actorStr,
      bankAccountId: bank.id,
      bankAccountName: bank.name,
      isBackdated: txDate.isBackdated,
      backdatedDays: txDate.backdatedDays,
      backdatedReason: txDate.reason
    });

    if (paidAmount > 0) {
      if (paymentMethod === 'Cash') {
        addCashBookEntry_({
          Type: 'Milk Purchase (' + side + ')',
          Reference: id,
          Description: side + ' Milk ' + milkKg + ' kg from ' + supplierName,
          Debit: paidAmount,
          Credit: '',
          PaymentMethod: 'Cash',
          Date: dateStr
        });
      } else if (isBankLikePaymentMethod_(paymentMethod)) {
        addBankBookEntry_(bank.id, {
          Type: 'Milk Purchase (' + side + ')',
          Reference: id,
          Description: side + ' Milk ' + milkKg + ' kg from ' + supplierName,
          Debit: paidAmount,
          Credit: '',
          Date: dateStr
        });
      }
    }

    if (dueAmount > 0 && supplierRow) {
      const newDue = roundMoney_((Number(supplierRow['Current Due']) || 0) + dueAmount);
      updateRowFields_('SUPPLIERS', supplierRow._rowIndex, { 'Current Due': newDue });
      appendRow_('SUPPLIER_LEDGER', {
        'Ledger ID': generateId_('SUPPLIER_LEDGER'),
        'Date': dateStr,
        'Supplier ID': supplierId,
        'Supplier Name': supplierName,
        'Type': 'Milk Purchase (' + side + ')',
        'Reference': id,
        'Debit': dueAmount,
        'Credit': '',
        'Balance': newDue,
        'Notes': side + ' Milk ' + milkKg + ' kg (' + id + ')',
        'Payment Method': paymentMethod,
        'Is Backdated': txDate.isBackdated,
        'Backdated Days': txDate.backdatedDays,
        'Backdated Reason': txDate.reason,
        'Created By': actorStr,
        'Created At': now
      });
    }

    return ok_({ id: id, milkKg: milkKg, totalAmount: totalAmount, dueAmount: dueAmount });
  } catch (err) {
    logError_('createMilkPurchase', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function updateMilkPurchase(token, milkPurchaseId, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'edit');
    requireActiveCashSession_();
    const id = sanitizeInput_(milkPurchaseId);
    const found = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Milk purchase not found.');

    const old = found.row;
    const side = payload.side ? sfNormalizeSide_(payload.side) : old['Side'];
    const dateStr = payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(old['Date']);
    const monQty = Number(payload.monQty) || 0;
    const milkKg = (Number(payload.milkKg) || 0) > 0 ? roundMoney_(Number(payload.milkKg)) : roundMoney_(monQty * 40);
    if (milkKg <= 0) return fail_('Enter valid Milk quantity.');
    const rate = Number(payload.ratePerKg);
    if (!isValidNonNegativeNumber_(payload.ratePerKg) || rate <= 0) return fail_('Enter a valid rate per kg.');

    const totalAmount = roundMoney_(milkKg * rate);
    let paidAmount = isValidNonNegativeNumber_(payload.paidAmount) ? roundMoney_(Number(payload.paidAmount)) : 0;
    if (paidAmount > totalAmount) paidAmount = totalAmount;
    const dueAmount = roundMoney_(totalAmount - paidAmount);

    let supplierId = payload.supplierId !== undefined ? sanitizeInput_(payload.supplierId) : String(old['Supplier ID'] || '');
    let supplierName = 'Cash Milk Purchase';
    let supplierRow = null;
    if (supplierId) {
      supplierRow = activeRows_('SUPPLIERS').filter(function (s) { return s['Supplier ID'] === supplierId; })[0];
      if (!supplierRow) return fail_('Selected Gwala / Supplier not found.');
      supplierName = supplierRow['Supplier Name'];
    } else if (dueAmount > 0) {
      return fail_('Select a Gwala / Supplier when buying milk on Due.');
    }

    const paymentMethod = paidAmount > 0 ? (sanitizeInput_(payload.paymentMethod) || 'Cash') : 'Due';
    const bank = paidAmount > 0 ? resolveBankAccount_(paymentMethod, payload.bankAccountId) : { id: '', name: '' };
    const paymentStatus = dueAmount <= 0 ? 'Paid' : (paidAmount > 0 ? 'Partial' : 'Due');
    const now = new Date();
    const actorStr = actorName_(actor);
    const computedMon = monQty > 0 ? roundMoney_(monQty) : roundMoney_(milkKg / 40);

    // Reverse previous financial entries, update row, re-post clean entries
    sfUndoMilkPurchaseFinancials_(old, actor, 'Milk purchase edited', now);

    updateRowFields_('FACTORY_MILK_PURCHASES', found.rowIndex, {
      'Date': dateStr,
      'Side': side,
      'Supplier ID': supplierId,
      'Supplier Name': supplierName,
      'Mon Qty': computedMon,
      'Milk Kg': milkKg,
      'Rate Per Kg': roundMoney_(rate),
      'Total Amount': totalAmount,
      'Paid Amount': paidAmount,
      'Due Amount': dueAmount,
      'Payment Status': paymentStatus,
      'Payment Method': paymentMethod,
      'Bank Account ID': bank.id,
      'Bank Account Name': bank.name,
      'Notes': payload.notes !== undefined ? sanitizeInput_(payload.notes) : old['Notes']
    });

    sfPostLinkedExpense_({
      dateStr: dateStr,
      categoryName: side === 'Doi' ? NOBABI_EXPENSE_CATS.MILK_DOI : NOBABI_EXPENSE_CATS.MILK_SWEETS,
      supplierId: supplierId,
      supplierName: supplierName,
      amount: totalAmount,
      paymentMethod: paymentMethod,
      description: side + ' Milk (' + computedMon + ' Mon / ' + milkKg + ' kg @ ' + rate + ') — ' + id,
      referenceId: id,
      notes: sanitizeInput_(payload.notes),
      actor: actorStr,
      bankAccountId: bank.id,
      bankAccountName: bank.name
    });

    if (paidAmount > 0) {
      if (paymentMethod === 'Cash') {
        addCashBookEntry_({
          Type: 'Milk Purchase (' + side + ')',
          Reference: id,
          Description: side + ' Milk ' + milkKg + ' kg from ' + supplierName,
          Debit: paidAmount,
          Credit: '',
          PaymentMethod: 'Cash',
          Date: dateStr
        });
      } else if (isBankLikePaymentMethod_(paymentMethod)) {
        addBankBookEntry_(bank.id, {
          Type: 'Milk Purchase (' + side + ')',
          Reference: id,
          Description: side + ' Milk ' + milkKg + ' kg from ' + supplierName,
          Debit: paidAmount,
          Credit: '',
          Date: dateStr
        });
      }
    }

    if (dueAmount > 0 && supplierRow) {
      const latestSup = activeRows_('SUPPLIERS').filter(function (s) { return s['Supplier ID'] === supplierId; })[0];
      const newDue = roundMoney_((Number(latestSup['Current Due']) || 0) + dueAmount);
      updateRowFields_('SUPPLIERS', latestSup._rowIndex, { 'Current Due': newDue });
      appendRow_('SUPPLIER_LEDGER', {
        'Ledger ID': generateId_('SUPPLIER_LEDGER'),
        'Date': dateStr,
        'Supplier ID': supplierId,
        'Supplier Name': supplierName,
        'Type': 'Milk Purchase (' + side + ')',
        'Reference': id,
        'Debit': dueAmount,
        'Credit': '',
        'Balance': newDue,
        'Notes': 'Edited ' + side + ' Milk ' + milkKg + ' kg (' + id + ')',
        'Payment Method': paymentMethod,
        'Created By': actorStr,
        'Created At': now
      });
    }

    sfRecalcMilkPurchaseUsage_(id);
    return ok_({ id: id });
  } catch (err) {
    logError_('updateMilkPurchase', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function deleteMilkPurchase(token, milkPurchaseId, reason) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const id = sanitizeInput_(milkPurchaseId);
    const found = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Milk purchase not found.');

    const row = found.row;
    const user = requireDeletePermission_(token, 'sweetFactory', row['Date']);
    requireActiveCashSession_();
    const cleanReason = sanitizeInput_(reason) || 'Deleted by user';
    const now = new Date();

    const activeBatches = activeRows_('FACTORY_SWEET_BATCHES').concat(activeRows_('FACTORY_DOI_BATCHES'))
      .filter(function (b) { return String(b['Milk Purchase ID'] || '') === id; });
    if (activeBatches.length) {
      return fail_('Delete the linked production batch(es) first before deleting this milk purchase.');
    }

    // Reverse any linked raw-milk damage logs
    activeRows_('DAMAGE_LOGS').forEach(function (d) {
      if (String(d['Ref ID'] || '') === id && String(d['Damage Stage'] || '') === 'Raw_Milk_Failed') {
        sfVoidLinkedExpenses_(d['Damage ID'], user, cleanReason, now);
        markRowDeleted_('DAMAGE_LOGS', d._rowIndex, user, cleanReason, now);
      }
    });

    sfUndoMilkPurchaseFinancials_(row, user, cleanReason, now);
    markRowDeleted_('FACTORY_MILK_PURCHASES', found.rowIndex, user, cleanReason, now);
    logDeletion_('sweetFactory', id, '', cleanReason, user);
    return ok_({ id: id });
  } catch (err) {
    logError_('deleteMilkPurchase', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// =====================================================================
// 2. SWEETS FACTORY PRODUCTION (Milk -> Chhana -> Misti / Sandesh)
// =====================================================================

function createSweetBatch(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};
    const dateStr = payload.date ? safeDateOnly_(payload.date) : formatDate_(new Date());

    const milkPurchaseId = sanitizeInput_(payload.milkPurchaseId);
    let milkUsedKg = Number(payload.milkUsedKg) || 0;
    let milkCost = Number(payload.milkCost) || 0;
    if (milkPurchaseId) {
      const mFound = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (!mFound || isDeleted_(mFound.row)) return fail_('Linked Sweets Milk purchase not found.');
      if (mFound.row['Side'] !== 'Sweets') return fail_('Selected milk belongs to Doi side, not Sweets side.');
      if (milkUsedKg <= 0) milkUsedKg = Number(mFound.row['Remaining Kg']) || 0;
      const rate = Number(mFound.row['Rate Per Kg']) || 0;
      if (milkCost <= 0) milkCost = roundMoney_(milkUsedKg * rate);
    }

    const chhanaKg = roundMoney_(Number(payload.chhanaKg) || 0);
    const madeKg = roundMoney_(Number(payload.madeKg) || 0);
    if (madeKg <= 0 && chhanaKg <= 0) return fail_('Enter Chhana Kg or Finished Misti Kg made.');

    const product = sfResolveOrCreateProduct_(payload.productId, payload.sweetName, 'Sweets', 'kg', madeKg > 0 ? (milkCost / madeKg) : 0);
    const unitCost = madeKg > 0 ? roundMoney_(milkCost / madeKg) : 0;
    const id = generateId_('FACTORY_SWEET_BATCHES');

    appendRow_('FACTORY_SWEET_BATCHES', {
      'Batch ID': id,
      'Date': dateStr,
      'Milk Purchase ID': milkPurchaseId,
      'Milk Used Kg': roundMoney_(milkUsedKg),
      'Milk Cost': roundMoney_(milkCost),
      'Chhana Kg': chhanaKg,
      'Product ID': product['Product ID'],
      'Sweet Name': product['Product Name'],
      'Made Kg': madeKg,
      'Factory Damage Kg': 0,
      'Dispatched Kg': 0,
      'Factory Stock Kg': madeKg,
      'Unit Cost': unitCost,
      'Karigor Name': sanitizeInput_(payload.karigorName),
      'Notes': sanitizeInput_(payload.notes),
      'Created By': actorName_(actor),
      'Created At': new Date()
    });

    if (milkPurchaseId) sfRecalcMilkPurchaseUsage_(milkPurchaseId);
    return ok_({ batchId: id, productId: product['Product ID'], sweetName: product['Product Name'], factoryStockKg: madeKg, unitCost: unitCost });
  } catch (err) {
    logError_('createSweetBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function updateSweetBatch(token, batchId, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    requirePermission_(token, 'sweetFactory', 'edit');
    const id = sanitizeInput_(batchId);
    const found = findRow_('FACTORY_SWEET_BATCHES', 'Batch ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Sweet batch not found.');

    const old = found.row;
    const oldMilkId = String(old['Milk Purchase ID'] || '');
    const milkPurchaseId = payload.milkPurchaseId !== undefined ? sanitizeInput_(payload.milkPurchaseId) : oldMilkId;
    const milkUsedKg = payload.milkUsedKg !== undefined ? roundMoney_(Number(payload.milkUsedKg) || 0) : (Number(old['Milk Used Kg']) || 0);
    let milkCost = payload.milkCost !== undefined ? roundMoney_(Number(payload.milkCost) || 0) : (Number(old['Milk Cost']) || 0);
    if (milkPurchaseId && payload.milkCost === undefined) {
      const mFound = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (mFound && !isDeleted_(mFound.row)) {
        milkCost = roundMoney_(milkUsedKg * (Number(mFound.row['Rate Per Kg']) || 0));
      }
    }

    const chhanaKg = payload.chhanaKg !== undefined ? roundMoney_(Number(payload.chhanaKg) || 0) : (Number(old['Chhana Kg']) || 0);
    const madeKg = payload.madeKg !== undefined ? roundMoney_(Number(payload.madeKg) || 0) : (Number(old['Made Kg']) || 0);
    const dmgKg = Number(old['Factory Damage Kg']) || 0;
    const dispKg = Number(old['Dispatched Kg']) || 0;
    const factoryStockKg = roundMoney_(madeKg - dmgKg - dispKg);
    if (factoryStockKg < -0.0001) {
      return fail_('Made Kg cannot be less than already Dispatched + Damaged Kg (' + (dispKg + dmgKg) + ' kg).');
    }

    const product = sfResolveOrCreateProduct_(
      payload.productId || old['Product ID'],
      payload.sweetName || old['Sweet Name'],
      'Sweets',
      'kg',
      madeKg > 0 ? (milkCost / madeKg) : 0
    );
    const unitCost = madeKg > 0 ? roundMoney_(milkCost / madeKg) : 0;

    updateRowFields_('FACTORY_SWEET_BATCHES', found.rowIndex, {
      'Date': payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(old['Date']),
      'Milk Purchase ID': milkPurchaseId,
      'Milk Used Kg': milkUsedKg,
      'Milk Cost': milkCost,
      'Chhana Kg': chhanaKg,
      'Product ID': product['Product ID'],
      'Sweet Name': product['Product Name'],
      'Made Kg': madeKg,
      'Factory Stock Kg': factoryStockKg,
      'Unit Cost': unitCost,
      'Karigor Name': payload.karigorName !== undefined ? sanitizeInput_(payload.karigorName) : old['Karigor Name'],
      'Notes': payload.notes !== undefined ? sanitizeInput_(payload.notes) : old['Notes']
    });

    if (oldMilkId) sfRecalcMilkPurchaseUsage_(oldMilkId);
    if (milkPurchaseId && milkPurchaseId !== oldMilkId) sfRecalcMilkPurchaseUsage_(milkPurchaseId);
    return ok_({ batchId: id });
  } catch (err) {
    logError_('updateSweetBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function deleteSweetBatch(token, batchId, reason) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const id = sanitizeInput_(batchId);
    const found = findRow_('FACTORY_SWEET_BATCHES', 'Batch ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Sweet batch not found.');

    const row = found.row;
    const user = requireDeletePermission_(token, 'sweetFactory', row['Date']);
    const cleanReason = sanitizeInput_(reason) || 'Deleted by user';
    const now = new Date();

    const activeDispatches = activeRows_('FACTORY_DISPATCHES').filter(function (d) { return String(d['Batch ID'] || '') === id; });
    if (activeDispatches.length) {
      return fail_('Delete the linked Shop Dispatch record(s) first before deleting this sweet batch.');
    }

    // Reverse any factory finished damage tied to this batch
    activeRows_('DAMAGE_LOGS').forEach(function (d) {
      if (String(d['Ref ID'] || '') === id && String(d['Location']) === 'Factory') {
        sfVoidLinkedExpenses_(d['Damage ID'], user, cleanReason, now);
        markRowDeleted_('DAMAGE_LOGS', d._rowIndex, user, cleanReason, now);
      }
    });

    markRowDeleted_('FACTORY_SWEET_BATCHES', found.rowIndex, user, cleanReason, now);
    if (row['Milk Purchase ID']) sfRecalcMilkPurchaseUsage_(row['Milk Purchase ID']);
    logDeletion_('sweetFactory', id, '', cleanReason, user);
    return ok_({ batchId: id });
  } catch (err) {
    logError_('deleteSweetBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// =====================================================================
// 3. DOI FACTORY PRODUCTION (Evening/Night Karigor 6-Pot Entry)
// =====================================================================

/**
 * Supports either single-pot entry or multi-pot evening/night Karigor entry:
 * payload = {
 *   date, shift: 'Evening' | 'Night', milkPurchaseId, milkUsedKg, milkCost, karigorName, notes,
 *   items: [{ doiType, productId, potsMade }]  // OR single { doiType, productId, potsMade }
 * }
 */
function createDoiBatch(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};
    const dateStr = payload.date ? safeDateOnly_(payload.date) : formatDate_(new Date());
    const shift = sanitizeInput_(payload.shift) || 'Evening';

    const rawItems = Array.isArray(payload.items) && payload.items.length
      ? payload.items
      : [{ doiType: payload.doiType, productId: payload.productId, potsMade: payload.potsMade }];

    const validItems = rawItems.map(function (it) {
      return {
        doiType: sanitizeInput_(it.doiType),
        productId: sanitizeInput_(it.productId),
        potsMade: roundMoney_(Number(it.potsMade) || 0)
      };
    }).filter(function (it) { return it.potsMade > 0 && (it.doiType || it.productId); });

    if (!validItems.length) return fail_('Enter at least one Doi pot type and quantity.');

    const totalPots = validItems.reduce(function (s, it) { return s + it.potsMade; }, 0);
    const milkPurchaseId = sanitizeInput_(payload.milkPurchaseId);
    let totalMilkUsedKg = Number(payload.milkUsedKg) || 0;
    let totalMilkCost = Number(payload.milkCost) || 0;

    if (milkPurchaseId) {
      const mFound = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (!mFound || isDeleted_(mFound.row)) return fail_('Linked Doi Milk purchase not found.');
      if (mFound.row['Side'] !== 'Doi') return fail_('Selected milk belongs to Sweets side, not Doi side.');
      if (totalMilkUsedKg <= 0) totalMilkUsedKg = Number(mFound.row['Remaining Kg']) || 0;
      const rate = Number(mFound.row['Rate Per Kg']) || 0;
      if (totalMilkCost <= 0) totalMilkCost = roundMoney_(totalMilkUsedKg * rate);
    }

    const createdIds = [];
    const now = new Date();
    const actorStr = actorName_(actor);

    validItems.forEach(function (it) {
      const shareRatio = totalPots > 0 ? (it.potsMade / totalPots) : 0;
      const lineMilkKg = roundMoney_(totalMilkUsedKg * shareRatio);
      const lineMilkCost = roundMoney_(totalMilkCost * shareRatio);
      const unitCost = it.potsMade > 0 ? roundMoney_(lineMilkCost / it.potsMade) : 0;
      const product = sfResolveOrCreateProduct_(it.productId, it.doiType, 'Doi', 'pcs', unitCost);
      const id = generateId_('FACTORY_DOI_BATCHES');

      appendRow_('FACTORY_DOI_BATCHES', {
        'Batch ID': id,
        'Date': dateStr,
        'Shift': shift,
        'Milk Purchase ID': milkPurchaseId,
        'Milk Used Kg': lineMilkKg,
        'Milk Cost': lineMilkCost,
        'Product ID': product['Product ID'],
        'Doi Type': product['Product Name'],
        'Pots Made': it.potsMade,
        'Factory Damage Pcs': 0,
        'Dispatched Pcs': 0,
        'Factory Stock Pcs': it.potsMade,
        'Unit Cost': unitCost,
        'Karigor Name': sanitizeInput_(payload.karigorName),
        'Notes': sanitizeInput_(payload.notes),
        'Created By': actorStr,
        'Created At': now
      });
      createdIds.push(id);
    });

    if (milkPurchaseId) sfRecalcMilkPurchaseUsage_(milkPurchaseId);
    return ok_({ batchIds: createdIds, totalPots: totalPots });
  } catch (err) {
    logError_('createDoiBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function updateDoiBatch(token, batchId, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    requirePermission_(token, 'sweetFactory', 'edit');
    const id = sanitizeInput_(batchId);
    const found = findRow_('FACTORY_DOI_BATCHES', 'Batch ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Doi batch not found.');

    const old = found.row;
    const oldMilkId = String(old['Milk Purchase ID'] || '');
    const milkPurchaseId = payload.milkPurchaseId !== undefined ? sanitizeInput_(payload.milkPurchaseId) : oldMilkId;
    const milkUsedKg = payload.milkUsedKg !== undefined ? roundMoney_(Number(payload.milkUsedKg) || 0) : (Number(old['Milk Used Kg']) || 0);
    let milkCost = payload.milkCost !== undefined ? roundMoney_(Number(payload.milkCost) || 0) : (Number(old['Milk Cost']) || 0);
    if (milkPurchaseId && payload.milkCost === undefined) {
      const mFound = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (mFound && !isDeleted_(mFound.row)) {
        milkCost = roundMoney_(milkUsedKg * (Number(mFound.row['Rate Per Kg']) || 0));
      }
    }

    const potsMade = payload.potsMade !== undefined ? roundMoney_(Number(payload.potsMade) || 0) : (Number(old['Pots Made']) || 0);
    const dmgPcs = Number(old['Factory Damage Pcs']) || 0;
    const dispPcs = Number(old['Dispatched Pcs']) || 0;
    const factoryStockPcs = roundMoney_(potsMade - dmgPcs - dispPcs);
    if (factoryStockPcs < -0.0001) {
      return fail_('Pots Made cannot be less than already Dispatched + Damaged (' + (dispPcs + dmgPcs) + ' pcs).');
    }

    const product = sfResolveOrCreateProduct_(
      payload.productId || old['Product ID'],
      payload.doiType || old['Doi Type'],
      'Doi',
      'pcs',
      potsMade > 0 ? (milkCost / potsMade) : 0
    );
    const unitCost = potsMade > 0 ? roundMoney_(milkCost / potsMade) : 0;

    updateRowFields_('FACTORY_DOI_BATCHES', found.rowIndex, {
      'Date': payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(old['Date']),
      'Shift': payload.shift !== undefined ? sanitizeInput_(payload.shift) : old['Shift'],
      'Milk Purchase ID': milkPurchaseId,
      'Milk Used Kg': milkUsedKg,
      'Milk Cost': milkCost,
      'Product ID': product['Product ID'],
      'Doi Type': product['Product Name'],
      'Pots Made': potsMade,
      'Factory Stock Pcs': factoryStockPcs,
      'Unit Cost': unitCost,
      'Karigor Name': payload.karigorName !== undefined ? sanitizeInput_(payload.karigorName) : old['Karigor Name'],
      'Notes': payload.notes !== undefined ? sanitizeInput_(payload.notes) : old['Notes']
    });

    if (oldMilkId) sfRecalcMilkPurchaseUsage_(oldMilkId);
    if (milkPurchaseId && milkPurchaseId !== oldMilkId) sfRecalcMilkPurchaseUsage_(milkPurchaseId);
    return ok_({ batchId: id });
  } catch (err) {
    logError_('updateDoiBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function deleteDoiBatch(token, batchId, reason) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const id = sanitizeInput_(batchId);
    const found = findRow_('FACTORY_DOI_BATCHES', 'Batch ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Doi batch not found.');

    const row = found.row;
    const user = requireDeletePermission_(token, 'sweetFactory', row['Date']);
    const cleanReason = sanitizeInput_(reason) || 'Deleted by user';
    const now = new Date();

    const activeDispatches = activeRows_('FACTORY_DISPATCHES').filter(function (d) { return String(d['Batch ID'] || '') === id; });
    if (activeDispatches.length) {
      return fail_('Delete the linked Shop Dispatch record(s) first before deleting this Doi batch.');
    }

    activeRows_('DAMAGE_LOGS').forEach(function (d) {
      if (String(d['Ref ID'] || '') === id && String(d['Location']) === 'Factory') {
        sfVoidLinkedExpenses_(d['Damage ID'], user, cleanReason, now);
        markRowDeleted_('DAMAGE_LOGS', d._rowIndex, user, cleanReason, now);
      }
    });

    markRowDeleted_('FACTORY_DOI_BATCHES', found.rowIndex, user, cleanReason, now);
    if (row['Milk Purchase ID']) sfRecalcMilkPurchaseUsage_(row['Milk Purchase ID']);
    logDeletion_('sweetFactory', id, '', cleanReason, user);
    return ok_({ batchId: id });
  } catch (err) {
    logError_('deleteDoiBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// =====================================================================
// 4. FACTORY -> SHOP DISPATCH (Moves Stock to POS Sellable FIFO Lots)
// =====================================================================

function dispatchFactoryToShop(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};
    const side = sfNormalizeSide_(payload.side);
    const dateStr = payload.date ? safeDateOnly_(payload.date) : formatDate_(new Date());
    const batchId = sanitizeInput_(payload.batchId);
    const qty = roundMoney_(Number(payload.qty) || 0);
    if (qty <= 0) return fail_('Dispatch quantity must be greater than zero.');

    const sheetKey = side === 'Doi' ? 'FACTORY_DOI_BATCHES' : 'FACTORY_SWEET_BATCHES';
    const stockCol = side === 'Doi' ? 'Factory Stock Pcs' : 'Factory Stock Kg';
    const dispCol = side === 'Doi' ? 'Dispatched Pcs' : 'Dispatched Kg';
    const nameCol = side === 'Doi' ? 'Doi Type' : 'Sweet Name';
    const unit = side === 'Doi' ? 'pcs' : 'kg';

    let batchFound = batchId ? findRow_(sheetKey, 'Batch ID', batchId) : null;
    if (batchId && (!batchFound || isDeleted_(batchFound.row))) {
      return fail_('Selected factory batch not found.');
    }

    let unitCost = Number(payload.unitCost) || 0;
    let itemName = sanitizeInput_(payload.itemName);
    let productId = sanitizeInput_(payload.productId);

    if (batchFound) {
      const b = batchFound.row;
      const avail = Number(b[stockCol]) || 0;
      if (!payload.allowNegativeFactory && qty > avail + 0.0001) {
        return fail_('Only ' + avail + ' ' + unit + ' available in Factory Stock for batch ' + batchId + '.');
      }
      if (unitCost <= 0) unitCost = Number(b['Unit Cost']) || 0;
      if (!itemName) itemName = b[nameCol];
      if (!productId) productId = b['Product ID'];
    }

    const product = sfResolveOrCreateProduct_(productId, itemName, side, unit, unitCost);
    const effectiveCost = unitCost > 0 ? roundMoney_(unitCost) : (Number(product['Purchase Price']) || 0.01);
    const sellPrice = Number(product['Selling Price']) || effectiveCost;
    const totalCost = roundMoney_(qty * effectiveCost);
    const dispatchId = generateId_('FACTORY_DISPATCHES');
    const now = new Date();

    // Mint real Shop FIFO lot via createInboundLot_ (settles any oversold debt first)
    const lotRes = createInboundLot_(
      product['Product ID'],
      product['Product Name'],
      dispatchId,
      dateStr,
      effectiveCost,
      qty,
      '',
      'Nobabi Factory',
      sellPrice
    );
    const newShopStock = adjustProductStock_(product['Product ID'], qty, product['Product Name'], true);
    if (effectiveCost > 0) {
      updateRowFields_('PRODUCTS', findRowIndex_('PRODUCTS', 'Product ID', product['Product ID']), {
        'Purchase Price': effectiveCost,
        'Updated At': now
      });
    }

    appendRow_('STOCK_MOVEMENT', {
      'Movement ID': generateId_('STOCK_MOVEMENT'),
      'Date': now,
      'Product ID': product['Product ID'],
      'Product Name': product['Product Name'],
      'Type': 'Factory Dispatch (' + side + ')',
      'Reference': dispatchId,
      'Quantity In': qty,
      'Quantity Out': '',
      'Balance Stock': newShopStock,
      'Notes': 'Dispatched from Factory' + (batchId ? ' (' + batchId + ')' : ''),
      'Lot ID': lotRes.id
    });

    if (batchFound) {
      const b = batchFound.row;
      updateRowFields_(sheetKey, batchFound.rowIndex, {
        [dispCol]: roundMoney_((Number(b[dispCol]) || 0) + qty),
        [stockCol]: roundMoney_((Number(b[stockCol]) || 0) - qty)
      });
    }

    appendRow_('FACTORY_DISPATCHES', {
      'Dispatch ID': dispatchId,
      'Date': dateStr,
      'Side': side,
      'Batch ID': batchId,
      'Product ID': product['Product ID'],
      'Item Name': product['Product Name'],
      'Quantity': qty,
      'Unit': unit,
      'Unit Cost': effectiveCost,
      'Total Cost': totalCost,
      'Stock Lot ID': lotRes.id,
      'Notes': sanitizeInput_(payload.notes),
      'Created By': actorName_(actor),
      'Created At': now
    });

    return ok_({ dispatchId: dispatchId, stockLotId: lotRes.id, newShopStock: newShopStock });
  } catch (err) {
    logError_('dispatchFactoryToShop', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function deleteFactoryDispatch(token, dispatchId, reason) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const id = sanitizeInput_(dispatchId);
    const found = findRow_('FACTORY_DISPATCHES', 'Dispatch ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Dispatch record not found.');

    const row = found.row;
    const user = requireDeletePermission_(token, 'sweetFactory', row['Date']);
    const cleanReason = sanitizeInput_(reason) || 'Deleted by user';
    const now = new Date();
    const qty = Number(row['Quantity']) || 0;
    const lotId = String(row['Stock Lot ID'] || '');

    // Verify Shop FIFO lot still holds the dispatched quantity
    if (lotId) {
      const lotFound = findRow_('STOCK_LOTS', 'Lot ID', lotId);
      if (lotFound) {
        const lot = lotFound.row;
        const settled = settledQuantityOfLot_(lot);
        const rem = Number(lot['Remaining Quantity']) || 0;
        if (rem + settled + 0.0001 < qty) {
          return fail_('Part of this dispatched stock has already been sold or damaged in the shop; cannot delete dispatch.');
        }
        if (settled > 0) reopenOversoldDebt_(lot, settled);
        updateRowFields_('STOCK_LOTS', lotFound.rowIndex, { 'Remaining Quantity': 0, 'Status': 'Deleted' });
      }
    }

    const newShopStock = adjustProductStock_(row['Product ID'], -qty, row['Item Name'], true);
    logReversalMovement_(
      row['Product ID'],
      row['Item Name'],
      'Factory Dispatch Reversed',
      id,
      '',
      qty,
      newShopStock,
      lotId,
      cleanReason
    );

    if (row['Batch ID']) {
      const sheetKey = row['Side'] === 'Doi' ? 'FACTORY_DOI_BATCHES' : 'FACTORY_SWEET_BATCHES';
      const stockCol = row['Side'] === 'Doi' ? 'Factory Stock Pcs' : 'Factory Stock Kg';
      const dispCol = row['Side'] === 'Doi' ? 'Dispatched Pcs' : 'Dispatched Kg';
      const bFound = findRow_(sheetKey, 'Batch ID', row['Batch ID']);
      if (bFound && !isDeleted_(bFound.row)) {
        updateRowFields_(sheetKey, bFound.rowIndex, {
          [dispCol]: roundMoney_(Math.max(0, (Number(bFound.row[dispCol]) || 0) - qty)),
          [stockCol]: roundMoney_((Number(bFound.row[stockCol]) || 0) + qty)
        });
      }
    }

    markRowDeleted_('FACTORY_DISPATCHES', found.rowIndex, user, cleanReason, now);
    logDeletion_('sweetFactory', id, '', cleanReason, user);
    return ok_({ dispatchId: id });
  } catch (err) {
    logError_('deleteFactoryDispatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// =====================================================================
// 5. 4-WAY DAMAGE ENGINE (Factory Doi/Sweets + Shop Doi/Sweets)
// =====================================================================

/**
 * Records Factory Damage:
 *  - damageStage = 'Raw_Milk_Failed': e.g. 80 kg milk bought for Doi, Doi did not set -> all damaged!
 *    Deducts from Milk Purchase Remaining Kg (sets Batch Status = 'Full_Damage' when 100% lost).
 *    Note: Milk cost was already booked as Milk Purchase Expense, so LossAmount is tracked in DAMAGE_LOGS
 *    for reporting without double-counting P&L expense!
 *  - damageStage = 'Factory_Finished': finished Misti (kg) or Doi pots (pcs) ruined in factory before dispatch.
 *    Deducts Factory Stock on the batch and logs LossAmount in DAMAGE_LOGS.
 */
function recordFactoryDamage(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};
    const side = sfNormalizeSide_(payload.side);
    const dateStr = payload.date ? safeDateOnly_(payload.date) : formatDate_(new Date());
    const stage = sanitizeInput_(payload.damageStage) || 'Raw_Milk_Failed';
    const damageId = generateId_('DAMAGE_LOGS');
    const now = new Date();
    const actorStr = actorName_(actor);

    if (stage === 'Raw_Milk_Failed') {
      const milkPurchaseId = sanitizeInput_(payload.milkPurchaseId || payload.refId);
      const mFound = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (!mFound || isDeleted_(mFound.row)) return fail_('Select the Milk Purchase that failed / spoiled.');
      const m = mFound.row;
      if (m['Side'] !== side) return fail_('Selected milk belongs to ' + m['Side'] + ' side, not ' + side + '.');

      const remKg = Number(m['Remaining Kg']) || 0;
      const qtyKg = payload.fullBatch ? remKg : roundMoney_(Number(payload.qty) || remKg);
      if (qtyKg <= 0) return fail_('No remaining milk kg left on this purchase to mark damaged.');
      if (qtyKg > remKg + 0.0001) return fail_('Damaged kg (' + qtyKg + ') exceeds remaining milk (' + remKg + ' kg).');

      const rate = Number(m['Rate Per Kg']) || 0;
      const lossAmount = roundMoney_(qtyKg * rate);

      appendRow_('DAMAGE_LOGS', {
        'Damage ID': damageId,
        'Date': dateStr,
        'Location': 'Factory',
        'Side': side,
        'Damage Stage': 'Raw_Milk_Failed',
        'Ref ID': milkPurchaseId,
        'Product ID': '',
        'Item Name': side + ' Milk Failed (' + m['Supplier Name'] + ')',
        'Quantity': qtyKg,
        'Unit': 'kg',
        'Unit Cost': rate,
        'Loss Amount': lossAmount,
        'Cost Lots': '',
        'Reason': sanitizeInput_(payload.reason) || (side === 'Doi' ? 'Doi not set — milk damaged' : 'Sweets milk/chhana spoiled'),
        'Notes': sanitizeInput_(payload.notes),
        'Created By': actorStr,
        'Created At': now
      });

      sfRecalcMilkPurchaseUsage_(milkPurchaseId);
      return ok_({ damageId: damageId, qty: qtyKg, lossAmount: lossAmount });
    }

    // Finished Factory Stock Damage (Misti kg or Doi pots pcs)
    const batchId = sanitizeInput_(payload.batchId || payload.refId);
    const sheetKey = side === 'Doi' ? 'FACTORY_DOI_BATCHES' : 'FACTORY_SWEET_BATCHES';
    const stockCol = side === 'Doi' ? 'Factory Stock Pcs' : 'Factory Stock Kg';
    const dmgCol = side === 'Doi' ? 'Factory Damage Pcs' : 'Factory Damage Kg';
    const nameCol = side === 'Doi' ? 'Doi Type' : 'Sweet Name';
    const unit = side === 'Doi' ? 'pcs' : 'kg';

    const bFound = findRow_(sheetKey, 'Batch ID', batchId);
    if (!bFound || isDeleted_(bFound.row)) return fail_('Select a valid factory batch.');
    const b = bFound.row;
    const avail = Number(b[stockCol]) || 0;
    const qty = roundMoney_(Number(payload.qty) || 0);
    if (qty <= 0) return fail_('Enter damaged quantity.');
    if (qty > avail + 0.0001) return fail_('Damaged quantity exceeds Factory Stock (' + avail + ' ' + unit + ').');

    const unitCost = Number(b['Unit Cost']) || 0;
    const lossAmount = roundMoney_(qty * unitCost);

    updateRowFields_(sheetKey, bFound.rowIndex, {
      [dmgCol]: roundMoney_((Number(b[dmgCol]) || 0) + qty),
      [stockCol]: roundMoney_(avail - qty)
    });

    appendRow_('DAMAGE_LOGS', {
      'Damage ID': damageId,
      'Date': dateStr,
      'Location': 'Factory',
      'Side': side,
      'Damage Stage': 'Factory_Finished',
      'Ref ID': batchId,
      'Product ID': b['Product ID'] || '',
      'Item Name': b[nameCol],
      'Quantity': qty,
      'Unit': unit,
      'Unit Cost': unitCost,
      'Loss Amount': lossAmount,
      'Cost Lots': '',
      'Reason': sanitizeInput_(payload.reason) || 'Factory finished product damaged',
      'Notes': sanitizeInput_(payload.notes),
      'Created By': actorStr,
      'Created At': now
    });

    return ok_({ damageId: damageId, qty: qty, lossAmount: lossAmount });
  } catch (err) {
    logError_('recordFactoryDamage', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Records Shop Unsold Damage (Shop Sweets Damage & Shop Doi Damage):
 * Consumes exact Shop FIFO lots via planStockConsumption_/applyStockConsumption_,
 * reduces Products.Current Stock, writes STOCK_MOVEMENT, and books LossAmount into
 * EXPENSES ('Shop Damage - Sweets' or 'Shop Damage - Doi') so P&L & Balance Sheet stay balanced.
 */
function recordShopDamage(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};
    const side = sfNormalizeSide_(payload.side);
    const dateStr = payload.date ? safeDateOnly_(payload.date) : formatDate_(new Date());
    const qty = roundMoney_(Number(payload.qty) || 0);
    if (qty <= 0) return fail_('Damaged quantity must be greater than zero.');

    const product = sfResolveOrCreateProduct_(payload.productId, payload.itemName, side, side === 'Doi' ? 'pcs' : 'kg', 0);
    const productId = product['Product ID'];
    const unit = product['Unit'] || (side === 'Doi' ? 'pcs' : 'kg');

    const plan = planStockConsumption_(productId, qty, null, product);
    const consumption = applyStockConsumption_(plan, dateStr);
    const newShopStock = adjustProductStock_(productId, -qty, product['Product Name'], true);

    let lossAmount = 0;
    const costSlices = [];
    const now = new Date();
    const damageId = generateId_('DAMAGE_LOGS');

    consumption.forEach(function (c) {
      const sliceCost = roundMoney_(c.qty * c.unitCost);
      lossAmount = roundMoney_(lossAmount + sliceCost);
      costSlices.push({ lotId: c.lotId || '', qty: c.qty, unitCost: c.unitCost });
      appendRow_('STOCK_MOVEMENT', {
        'Movement ID': generateId_('STOCK_MOVEMENT'),
        'Date': now,
        'Product ID': productId,
        'Product Name': product['Product Name'],
        'Type': 'Shop Damage (' + side + ')',
        'Reference': damageId,
        'Quantity In': '',
        'Quantity Out': c.qty,
        'Balance Stock': newShopStock,
        'Notes': sanitizeInput_(payload.reason) || 'Unsold shop damage',
        'Lot ID': c.lotId
      });
    });

    const avgUnitCost = qty > 0 ? roundMoney_(lossAmount / qty) : 0;
    const actorStr = actorName_(actor);

    appendRow_('DAMAGE_LOGS', {
      'Damage ID': damageId,
      'Date': dateStr,
      'Location': 'Shop',
      'Side': side,
      'Damage Stage': 'Shop_Unsold',
      'Ref ID': productId,
      'Product ID': productId,
      'Item Name': product['Product Name'],
      'Quantity': qty,
      'Unit': unit,
      'Unit Cost': avgUnitCost,
      'Loss Amount': lossAmount,
      'Cost Lots': sfFormatCostLots_(costSlices),
      'Reason': sanitizeInput_(payload.reason) || ('Unsold ' + side + ' damaged in shop'),
      'Notes': sanitizeInput_(payload.notes),
      'Created By': actorStr,
      'Created At': now
    });

    // Book Shop Inventory write-off as Expense so P&L and Balance Sheet stay balanced
    sfPostLinkedExpense_({
      dateStr: dateStr,
      categoryName: side === 'Doi' ? NOBABI_EXPENSE_CATS.DMG_SHOP_DOI : NOBABI_EXPENSE_CATS.DMG_SHOP_SWEETS,
      supplierId: '',
      supplierName: 'Nobabi Shop',
      amount: lossAmount,
      paymentMethod: 'Inventory Write-Off',
      description: 'Shop Damage: ' + product['Product Name'] + ' (' + qty + ' ' + unit + ') — ' + damageId,
      referenceId: damageId,
      notes: sanitizeInput_(payload.reason),
      actor: actorStr
    });

    return ok_({ damageId: damageId, qty: qty, lossAmount: lossAmount, newShopStock: newShopStock });
  } catch (err) {
    logError_('recordShopDamage', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function deleteDamageLog(token, damageId, reason) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const id = sanitizeInput_(damageId);
    const found = findRow_('DAMAGE_LOGS', 'Damage ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Damage log not found.');

    const row = found.row;
    const user = requireDeletePermission_(token, 'sweetFactory', row['Date']);
    const cleanReason = sanitizeInput_(reason) || 'Deleted by user';
    const now = new Date();
    const qty = Number(row['Quantity']) || 0;

    if (row['Location'] === 'Factory') {
      if (row['Damage Stage'] === 'Raw_Milk_Failed') {
        markRowDeleted_('DAMAGE_LOGS', found.rowIndex, user, cleanReason, now);
        if (row['Ref ID']) sfRecalcMilkPurchaseUsage_(row['Ref ID']);
      } else {
        const sheetKey = row['Side'] === 'Doi' ? 'FACTORY_DOI_BATCHES' : 'FACTORY_SWEET_BATCHES';
        const stockCol = row['Side'] === 'Doi' ? 'Factory Stock Pcs' : 'Factory Stock Kg';
        const dmgCol = row['Side'] === 'Doi' ? 'Factory Damage Pcs' : 'Factory Damage Kg';
        const bFound = findRow_(sheetKey, 'Batch ID', row['Ref ID']);
        if (bFound && !isDeleted_(bFound.row)) {
          updateRowFields_(sheetKey, bFound.rowIndex, {
            [dmgCol]: roundMoney_(Math.max(0, (Number(bFound.row[dmgCol]) || 0) - qty)),
            [stockCol]: roundMoney_((Number(bFound.row[stockCol]) || 0) + qty)
          });
        }
        markRowDeleted_('DAMAGE_LOGS', found.rowIndex, user, cleanReason, now);
      }
    } else {
      // Restore consumed Shop FIFO lots & Products.Current Stock
      const slices = sfParseCostLots_(row['Cost Lots']);
      const restoreList = slices.length ? slices : [{ lotId: '', qty: qty, unitCost: Number(row['Unit Cost']) || 0 }];
      const newShopStock = adjustProductStock_(row['Product ID'], qty, row['Item Name'], true);
      restoreList.forEach(function (s) {
        const lotId = createInboundLot_(
          row['Product ID'],
          row['Item Name'],
          id + '-REVERSAL',
          formatDate_(now),
          Number(s.unitCost) || 0,
          Number(s.qty) || 0
        ).id;
        logReversalMovement_(
          row['Product ID'],
          row['Item Name'],
          'Shop Damage Reversed',
          id,
          s.qty,
          '',
          newShopStock,
          lotId,
          cleanReason
        );
      });
      sfVoidLinkedExpenses_(id, user, cleanReason, now);
      markRowDeleted_('DAMAGE_LOGS', found.rowIndex, user, cleanReason, now);
    }

    logDeletion_('sweetFactory', id, '', cleanReason, user);
    return ok_({ damageId: id });
  } catch (err) {
    logError_('deleteDamageLog', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// =====================================================================
// 6. BOOTSTRAP & DASHBOARD SNAPSHOT FOR UI
// =====================================================================

function getSweetFactoryBootstrap(token, filters) {
  try {
    requirePermission_(token, 'sweetFactory', 'view');
    filters = filters || {};
    const dateFrom = sanitizeInput_(filters.dateFrom);
    const dateTo = sanitizeInput_(filters.dateTo);
    const inDates = function (d) {
      const ds = safeDateOnly_(d);
      if (dateFrom && ds < dateFrom) return false;
      if (dateTo && ds > dateTo) return false;
      return true;
    };

    const milkPurchases = activeRows_('FACTORY_MILK_PURCHASES').filter(function (r) { return inDates(r['Date']); });
    const sweetBatches = activeRows_('FACTORY_SWEET_BATCHES').filter(function (r) { return inDates(r['Date']); });
    const doiBatches = activeRows_('FACTORY_DOI_BATCHES').filter(function (r) { return inDates(r['Date']); });
    const dispatches = activeRows_('FACTORY_DISPATCHES').filter(function (r) { return inDates(r['Date']); });
    const damageLogs = activeRows_('DAMAGE_LOGS').filter(function (r) { return inDates(r['Date']); });

    const products = activeRows_('PRODUCTS').filter(function (p) {
      return p['Status'] !== 'Inactive' && (p['Category'] === 'Sweets' || p['Category'] === 'Doi');
    });
    const suppliers = activeRows_('SUPPLIERS').filter(function (s) { return s['Status'] !== 'Inactive'; });
    const bankAccounts = getActiveBankAccountsForUI_();
    const settings = getSettingsMap_();

    const summary = {
      sweetMilkKg: 0, sweetMilkAmount: 0, sweetMilkDamagedKg: 0,
      chhanaKg: 0, sweetMadeKg: 0, sweetFactoryDamageKg: 0, sweetDispatchedKg: 0, sweetFactoryStockKg: 0,
      doiMilkKg: 0, doiMilkAmount: 0, doiMilkDamagedKg: 0,
      doiPotsMade: 0, doiFactoryDamagePcs: 0, doiDispatchedPcs: 0, doiFactoryStockPcs: 0,
      factoryDamageLoss: 0, shopDamageLoss: 0
    };

    milkPurchases.forEach(function (m) {
      if (m['Side'] === 'Doi') {
        summary.doiMilkKg = roundMoney_(summary.doiMilkKg + (Number(m['Milk Kg']) || 0));
        summary.doiMilkAmount = roundMoney_(summary.doiMilkAmount + (Number(m['Total Amount']) || 0));
        summary.doiMilkDamagedKg = roundMoney_(summary.doiMilkDamagedKg + (Number(m['Damaged Kg']) || 0));
      } else {
        summary.sweetMilkKg = roundMoney_(summary.sweetMilkKg + (Number(m['Milk Kg']) || 0));
        summary.sweetMilkAmount = roundMoney_(summary.sweetMilkAmount + (Number(m['Total Amount']) || 0));
        summary.sweetMilkDamagedKg = roundMoney_(summary.sweetMilkDamagedKg + (Number(m['Damaged Kg']) || 0));
      }
    });

    sweetBatches.forEach(function (b) {
      summary.chhanaKg = roundMoney_(summary.chhanaKg + (Number(b['Chhana Kg']) || 0));
      summary.sweetMadeKg = roundMoney_(summary.sweetMadeKg + (Number(b['Made Kg']) || 0));
      summary.sweetFactoryDamageKg = roundMoney_(summary.sweetFactoryDamageKg + (Number(b['Factory Damage Kg']) || 0));
      summary.sweetDispatchedKg = roundMoney_(summary.sweetDispatchedKg + (Number(b['Dispatched Kg']) || 0));
      summary.sweetFactoryStockKg = roundMoney_(summary.sweetFactoryStockKg + (Number(b['Factory Stock Kg']) || 0));
    });

    doiBatches.forEach(function (b) {
      summary.doiPotsMade = roundMoney_(summary.doiPotsMade + (Number(b['Pots Made']) || 0));
      summary.doiFactoryDamagePcs = roundMoney_(summary.doiFactoryDamagePcs + (Number(b['Factory Damage Pcs']) || 0));
      summary.doiDispatchedPcs = roundMoney_(summary.doiDispatchedPcs + (Number(b['Dispatched Pcs']) || 0));
      summary.doiFactoryStockPcs = roundMoney_(summary.doiFactoryStockPcs + (Number(b['Factory Stock Pcs']) || 0));
    });

    damageLogs.forEach(function (d) {
      const loss = Number(d['Loss Amount']) || 0;
      if (d['Location'] === 'Factory') summary.factoryDamageLoss = roundMoney_(summary.factoryDamageLoss + loss);
      else summary.shopDamageLoss = roundMoney_(summary.shopDamageLoss + loss);
    });

    return ok_({
      currencySymbol: settings['Currency Symbol'] || '৳',
      doiPotTypes: NOBABI_DOI_POT_TYPES,
      defaultSweets: NOBABI_DEFAULT_SWEETS,
      summary: summary,
      milkPurchases: milkPurchases.reverse(),
      sweetBatches: sweetBatches.reverse(),
      doiBatches: doiBatches.reverse(),
      dispatches: dispatches.reverse(),
      damageLogs: damageLogs.reverse(),
      products: products,
      suppliers: suppliers,
      bankAccounts: bankAccounts
    });
  } catch (err) {
    logError_('getSweetFactoryBootstrap', err);
    return fail_(err.message);
  }
}
