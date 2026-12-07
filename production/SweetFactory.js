/**
 * SweetFactory.js
 * ---------------------------------------------------------------------
 * Nobabi Sweets (নবাবী সুইটস) — Integrated Factory, Dispatch & 4-Way
 * Damage + Rework Accounting Engine.
 *
 * Rework & Quantity Editing Rules (Phase 8):
 *  - Every Damage entry can be recorded or edited as:
 *      1) 'Write_Off' (pure spoilage loss -> books 100% into P&L Damage Expense)
 *      2) 'Rework' (e.g., unsold Sandesh/Misti or failed Doi milk reworked into
 *         a new Factory Sweet Batch such as Kalojam / Chhanar Misti; the
 *         reworked input's cost is capitalized into the new Factory Batch's
 *         Milk Cost / Factory Inventory, and only unrecovered write-off value
 *         hits P&L Damage Expense — keeping Balance Sheet at 0.00 variance).
 *  - updateDamageLog(token, damageId, payload) supports editing Quantity,
 *    Date, Reason, Notes, and switching between Write_Off <-> Rework cleanly.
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

function sfNormalizeResolution_(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'rework') return 'Rework';
  return 'Write_Off';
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

function seedSweetFactoryMasterData_() {
  sfEnsureCategory_('Sweets');
  sfEnsureCategory_('Doi');
  sfEnsureUnit_('kg');
  sfEnsureUnit_('pcs');

  Object.keys(NOBABI_EXPENSE_CATS).forEach(function (k) {
    sfEnsureExpenseCategory_(NOBABI_EXPENSE_CATS[k], 'Nobabi Sweets Factory & Shop Damage Accounting');
  });

  const existingProducts = getAllRows_('PRODUCTS');
  const byName = {};
  existingProducts.forEach(function (p) {
    if (!isDeleted_(p)) byName[String(p['Product Name'] || '').trim().toLowerCase()] = p;
  });

  let created = 0;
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
    created++;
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
    created++;
  });
  return { created: created };
}

function seedSweetFactoryProducts(token) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    requirePermission_(token, 'sweetFactory', 'add');
    const res = seedSweetFactoryMasterData_();
    return ok_(res);
  } catch (err) {
    logError_('seedSweetFactoryProducts', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function seedSweetFactoryProductsMenu_() {
  const ui = SpreadsheetApp.getUi();
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const res = seedSweetFactoryMasterData_();
    SpreadsheetApp.flush();
    ui.alert('Nobabi Sweets Ready', 'Added ' + res.created + ' default Sweets & 6 Doi products (existing items kept).', ui.ButtonSet.OK);
    return ok_(res);
  } catch (err) {
    logError_('seedSweetFactoryProductsMenu_', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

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
    'Payment Method': opts.paymentMethod || 'Write-Off',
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
// 0. EXACT FACTORY INVENTORY VALUATION (Balance Sheet Asset)
// =====================================================================

function sfGetMilkPurchaseRemainingValue_(milkPurchaseId, preloaded) {
  const id = String(milkPurchaseId || '');
  if (!id) return 0;
  const milks = (preloaded && preloaded.milks) || activeRows_('FACTORY_MILK_PURCHASES');
  const m = milks.filter(function (r) { return String(r['Milk Purchase ID']) === id; })[0];
  if (!m) return 0;
  const sweetBatches = (preloaded && preloaded.sweetBatches) || activeRows_('FACTORY_SWEET_BATCHES');
  const doiBatches = (preloaded && preloaded.doiBatches) || activeRows_('FACTORY_DOI_BATCHES');
  const damages = (preloaded && preloaded.damages) || activeRows_('DAMAGE_LOGS');

  let usedCost = 0;
  sweetBatches.forEach(function (b) {
    if (String(b['Milk Purchase ID'] || '') === id) usedCost = roundMoney_(usedCost + (Number(b['Milk Cost']) || 0));
  });
  doiBatches.forEach(function (b) {
    if (String(b['Milk Purchase ID'] || '') === id) usedCost = roundMoney_(usedCost + (Number(b['Milk Cost']) || 0));
  });
  let dmgTotalCost = 0;
  damages.forEach(function (d) {
    if (String(d['Ref ID'] || '') === id && String(d['Damage Stage'] || '') === 'Raw_Milk_Failed') {
      // Total milk value removed = Write-Off LossAmount + ReworkRecoveryValue
      const rowTotalRemoved = roundMoney_((Number(d['Loss Amount']) || 0) + (Number(d['Rework Recovery Value']) || 0));
      dmgTotalCost = roundMoney_(dmgTotalCost + rowTotalRemoved);
    }
  });
  return roundMoney_((Number(m['Total Amount']) || 0) - usedCost - dmgTotalCost);
}

function sfGetBatchRemainingValue_(sheetKey, batchId, preloaded) {
  const id = String(batchId || '');
  if (!id) return 0;
  const rows = (preloaded && preloaded[sheetKey]) || activeRows_(sheetKey);
  const b = rows.filter(function (r) { return String(r['Batch ID']) === id; })[0];
  if (!b) return 0;
  const dispatches = (preloaded && preloaded.dispatches) || activeRows_('FACTORY_DISPATCHES');
  const damages = (preloaded && preloaded.damages) || activeRows_('DAMAGE_LOGS');

  let dispCost = 0;
  dispatches.forEach(function (d) {
    if (String(d['Batch ID'] || '') === id) dispCost = roundMoney_(dispCost + (Number(d['Total Cost']) || 0));
  });
  let dmgTotalCost = 0;
  damages.forEach(function (d) {
    if (String(d['Ref ID'] || '') === id && String(d['Damage Stage'] || '') === 'Factory_Finished') {
      const rowTotalRemoved = roundMoney_((Number(d['Loss Amount']) || 0) + (Number(d['Rework Recovery Value']) || 0));
      dmgTotalCost = roundMoney_(dmgTotalCost + rowTotalRemoved);
    }
  });
  return roundMoney_((Number(b['Milk Cost']) || 0) - dispCost - dmgTotalCost);
}

function getFactoryInventoryBreakdown_() {
  const milks = activeRows_('FACTORY_MILK_PURCHASES');
  const sweetBatches = activeRows_('FACTORY_SWEET_BATCHES');
  const doiBatches = activeRows_('FACTORY_DOI_BATCHES');
  const dispatches = activeRows_('FACTORY_DISPATCHES');
  const damages = activeRows_('DAMAGE_LOGS');
  const preloaded = {
    milks: milks,
    sweetBatches: sweetBatches,
    doiBatches: doiBatches,
    FACTORY_SWEET_BATCHES: sweetBatches,
    FACTORY_DOI_BATCHES: doiBatches,
    dispatches: dispatches,
    damages: damages
  };

  let rawMilkValue = 0;
  milks.forEach(function (m) {
    rawMilkValue = roundMoney_(rawMilkValue + sfGetMilkPurchaseRemainingValue_(m['Milk Purchase ID'], preloaded));
  });

  let sweetFactoryValue = 0;
  sweetBatches.forEach(function (b) {
    sweetFactoryValue = roundMoney_(sweetFactoryValue + sfGetBatchRemainingValue_('FACTORY_SWEET_BATCHES', b['Batch ID'], preloaded));
  });

  let doiFactoryValue = 0;
  doiBatches.forEach(function (b) {
    doiFactoryValue = roundMoney_(doiFactoryValue + sfGetBatchRemainingValue_('FACTORY_DOI_BATCHES', b['Batch ID'], preloaded));
  });

  return {
    rawMilkValue: rawMilkValue,
    sweetFactoryValue: sweetFactoryValue,
    doiFactoryValue: doiFactoryValue,
    total: roundMoney_(rawMilkValue + sweetFactoryValue + doiFactoryValue)
  };
}

function getFactoryInventoryValue_() {
  return getFactoryInventoryBreakdown_().total;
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
    const usedOrDamagedKg = (Number(old['Used Kg']) || 0) + (Number(old['Damaged Kg']) || 0);
    const side = payload.side ? sfNormalizeSide_(payload.side) : old['Side'];
    if (usedOrDamagedKg > 0 && side !== old['Side']) {
      return fail_('Cannot switch Sweets/Doi side after milk has already been used in production or damaged.');
    }
    const dateStr = payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(old['Date']);
    const monQty = Number(payload.monQty) || 0;
    const milkKg = (Number(payload.milkKg) || 0) > 0 ? roundMoney_(Number(payload.milkKg)) : roundMoney_(monQty * 40);
    if (milkKg <= 0) return fail_('Enter valid Milk quantity.');
    if (milkKg + 0.0001 < usedOrDamagedKg) {
      return fail_('Milk Kg cannot be less than already used/damaged (' + usedOrDamagedKg + ' kg).');
    }

    const rate = Number(payload.ratePerKg);
    if (!isValidNonNegativeNumber_(payload.ratePerKg) || rate <= 0) return fail_('Enter a valid rate per kg.');
    if (usedOrDamagedKg > 0 && Math.abs(rate - (Number(old['Rate Per Kg']) || 0)) > 0.001) {
      return fail_('Rate per kg cannot be changed after milk has been converted into batches or marked damaged.');
    }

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

    const activeDamages = activeRows_('DAMAGE_LOGS').filter(function (d) {
      return String(d['Ref ID'] || '') === id && String(d['Damage Stage'] || '') === 'Raw_Milk_Failed';
    });
    for (let i = 0; i < activeDamages.length; i++) {
      if (String(activeDamages[i]['Resolution'] || '') === 'Rework') {
        return fail_('Delete or edit the reworked damage entry (' + activeDamages[i]['Damage ID'] + ') first before deleting this milk purchase.');
      }
    }
    activeDamages.forEach(function (d) {
      sfVoidLinkedExpenses_(d['Damage ID'], user, cleanReason, now);
      markRowDeleted_('DAMAGE_LOGS', d._rowIndex, user, cleanReason, now);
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
    let milkCost = payload.milkCost !== undefined && payload.milkCost !== '' ? roundMoney_(Number(payload.milkCost) || 0) : 0;

    if (milkPurchaseId) {
      const mFound = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (!mFound || isDeleted_(mFound.row)) return fail_('Linked Sweets Milk purchase not found.');
      if (mFound.row['Side'] !== 'Sweets') return fail_('Selected milk belongs to Doi side, not Sweets side.');
      const remKg = Number(mFound.row['Remaining Kg']) || 0;
      if (milkUsedKg <= 0) milkUsedKg = remKg;
      if (milkUsedKg > remKg + 0.0001) {
        return fail_('Milk Used (' + milkUsedKg + ' kg) exceeds Remaining Milk (' + remKg + ' kg) on ' + milkPurchaseId + '.');
      }
      const remVal = sfGetMilkPurchaseRemainingValue_(milkPurchaseId);
      if (Math.abs(milkUsedKg - remKg) < 0.0001) {
        milkCost = remVal;
      } else {
        const rate = Number(mFound.row['Rate Per Kg']) || 0;
        milkCost = Math.min(remVal, roundMoney_(milkUsedKg * rate));
      }
    }

    const chhanaKg = roundMoney_(Number(payload.chhanaKg) || 0);
    const madeKg = roundMoney_(Number(payload.madeKg) || 0);
    if (madeKg <= 0 && chhanaKg <= 0) return fail_('Enter Chhana Kg or Finished Misti Kg made.');

    const unitCost = madeKg > 0 ? roundMoney_(milkCost / madeKg) : 0;
    const product = sfResolveOrCreateProduct_(payload.productId, payload.sweetName, 'Sweets', 'kg', unitCost);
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
    return ok_({
      batchId: id,
      productId: product['Product ID'],
      sweetName: product['Product Name'],
      factoryStockKg: madeKg,
      milkCost: roundMoney_(milkCost),
      unitCost: unitCost
    });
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
    const dmgKg = Number(old['Factory Damage Kg']) || 0;
    const dispKg = Number(old['Dispatched Kg']) || 0;
    const oldMilkId = String(old['Milk Purchase ID'] || '');
    const milkPurchaseId = payload.milkPurchaseId !== undefined ? sanitizeInput_(payload.milkPurchaseId) : oldMilkId;
    const milkUsedKg = payload.milkUsedKg !== undefined ? roundMoney_(Number(payload.milkUsedKg) || 0) : (Number(old['Milk Used Kg']) || 0);

    let milkCost = Number(old['Milk Cost']) || 0;
    if (milkPurchaseId) {
      const mFound = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (!mFound || isDeleted_(mFound.row)) return fail_('Linked Sweets Milk purchase not found.');
      const rate = Number(mFound.row['Rate Per Kg']) || 0;
      if (milkPurchaseId !== oldMilkId || Math.abs(milkUsedKg - (Number(old['Milk Used Kg']) || 0)) > 0.0001) {
        if (dispKg > 0 || dmgKg > 0) {
          return fail_('Delete linked dispatches/damages first before changing milk allocation on this batch.');
        }
        milkCost = roundMoney_(milkUsedKg * rate);
      }
    } else if (payload.milkCost !== undefined) {
      milkCost = roundMoney_(Number(payload.milkCost) || 0);
    } else if (oldMilkId && !milkPurchaseId) {
      milkCost = 0;
    }

    const chhanaKg = payload.chhanaKg !== undefined ? roundMoney_(Number(payload.chhanaKg) || 0) : (Number(old['Chhana Kg']) || 0);
    const madeKg = payload.madeKg !== undefined ? roundMoney_(Number(payload.madeKg) || 0) : (Number(old['Made Kg']) || 0);
    const factoryStockKg = roundMoney_(madeKg - dmgKg - dispKg);
    if (factoryStockKg < -0.0001) {
      return fail_('Made Kg cannot be less than already Dispatched + Damaged Kg (' + (dispKg + dmgKg) + ' kg).');
    }

    const unitCost = madeKg > 0 ? roundMoney_(milkCost / madeKg) : 0;
    const product = sfResolveOrCreateProduct_(
      payload.productId || old['Product ID'],
      payload.sweetName || old['Sweet Name'],
      'Sweets',
      'kg',
      unitCost
    );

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

    const linkedReworkSource = activeRows_('DAMAGE_LOGS').filter(function (d) {
      return String(d['Rework Output Batch ID'] || '') === id;
    })[0];
    if (linkedReworkSource) {
      return fail_('This batch was created by Rework from damage ' + linkedReworkSource['Damage ID'] + '. Delete or edit that damage entry instead.');
    }

    const activeDamages = activeRows_('DAMAGE_LOGS').filter(function (d) {
      return String(d['Ref ID'] || '') === id && String(d['Location']) === 'Factory';
    });
    for (let i = 0; i < activeDamages.length; i++) {
      if (String(activeDamages[i]['Resolution'] || '') === 'Rework') {
        return fail_('Delete or edit the reworked damage entry (' + activeDamages[i]['Damage ID'] + ') first before deleting this batch.');
      }
    }
    activeDamages.forEach(function (d) {
      sfVoidLinkedExpenses_(d['Damage ID'], user, cleanReason, now);
      markRowDeleted_('DAMAGE_LOGS', d._rowIndex, user, cleanReason, now);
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
    let totalMilkCost = 0;

    if (milkPurchaseId) {
      const mFound = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (!mFound || isDeleted_(mFound.row)) return fail_('Linked Doi Milk purchase not found.');
      if (mFound.row['Side'] !== 'Doi') return fail_('Selected milk belongs to Sweets side, not Doi side.');
      const remKg = Number(mFound.row['Remaining Kg']) || 0;
      if (totalMilkUsedKg <= 0) totalMilkUsedKg = remKg;
      if (totalMilkUsedKg > remKg + 0.0001) {
        return fail_('Milk Used (' + totalMilkUsedKg + ' kg) exceeds Remaining Milk (' + remKg + ' kg) on ' + milkPurchaseId + '.');
      }
      const remVal = sfGetMilkPurchaseRemainingValue_(milkPurchaseId);
      if (Math.abs(totalMilkUsedKg - remKg) < 0.0001) {
        totalMilkCost = remVal;
      } else {
        const rate = Number(mFound.row['Rate Per Kg']) || 0;
        totalMilkCost = Math.min(remVal, roundMoney_(totalMilkUsedKg * rate));
      }
    }

    const createdIds = [];
    const now = new Date();
    const actorStr = actorName_(actor);
    let allocatedKg = 0;
    let allocatedCost = 0;

    validItems.forEach(function (it, idx) {
      const isLast = idx === validItems.length - 1;
      const shareRatio = totalPots > 0 ? (it.potsMade / totalPots) : 0;
      const lineMilkKg = isLast
        ? roundMoney_(totalMilkUsedKg - allocatedKg)
        : roundMoney_(totalMilkUsedKg * shareRatio);
      const lineMilkCost = isLast
        ? roundMoney_(totalMilkCost - allocatedCost)
        : roundMoney_(totalMilkCost * shareRatio);
      allocatedKg = roundMoney_(allocatedKg + lineMilkKg);
      allocatedCost = roundMoney_(allocatedCost + lineMilkCost);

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
    return ok_({ batchIds: createdIds, totalPots: totalPots, totalMilkCost: totalMilkCost });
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
    const dmgPcs = Number(old['Factory Damage Pcs']) || 0;
    const dispPcs = Number(old['Dispatched Pcs']) || 0;
    const oldMilkId = String(old['Milk Purchase ID'] || '');
    const milkPurchaseId = payload.milkPurchaseId !== undefined ? sanitizeInput_(payload.milkPurchaseId) : oldMilkId;
    const milkUsedKg = payload.milkUsedKg !== undefined ? roundMoney_(Number(payload.milkUsedKg) || 0) : (Number(old['Milk Used Kg']) || 0);

    let milkCost = Number(old['Milk Cost']) || 0;
    if (milkPurchaseId) {
      const mFound = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (!mFound || isDeleted_(mFound.row)) return fail_('Linked Doi Milk purchase not found.');
      const rate = Number(mFound.row['Rate Per Kg']) || 0;
      if (milkPurchaseId !== oldMilkId || Math.abs(milkUsedKg - (Number(old['Milk Used Kg']) || 0)) > 0.0001) {
        if (dispPcs > 0 || dmgPcs > 0) {
          return fail_('Delete linked dispatches/damages first before changing milk allocation on this batch.');
        }
        milkCost = roundMoney_(milkUsedKg * rate);
      }
    } else {
      milkCost = 0;
    }

    const potsMade = payload.potsMade !== undefined ? roundMoney_(Number(payload.potsMade) || 0) : (Number(old['Pots Made']) || 0);
    const factoryStockPcs = roundMoney_(potsMade - dmgPcs - dispPcs);
    if (factoryStockPcs < -0.0001) {
      return fail_('Pots Made cannot be less than already Dispatched + Damaged (' + (dispPcs + dmgPcs) + ' pcs).');
    }

    const unitCost = potsMade > 0 ? roundMoney_(milkCost / potsMade) : 0;
    const product = sfResolveOrCreateProduct_(
      payload.productId || old['Product ID'],
      payload.doiType || old['Doi Type'],
      'Doi',
      'pcs',
      unitCost
    );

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

    const activeDamages = activeRows_('DAMAGE_LOGS').filter(function (d) {
      return String(d['Ref ID'] || '') === id && String(d['Location']) === 'Factory';
    });
    for (let i = 0; i < activeDamages.length; i++) {
      if (String(activeDamages[i]['Resolution'] || '') === 'Rework') {
        return fail_('Delete or edit the reworked damage entry (' + activeDamages[i]['Damage ID'] + ') first before deleting this batch.');
      }
    }
    activeDamages.forEach(function (d) {
      sfVoidLinkedExpenses_(d['Damage ID'], user, cleanReason, now);
      markRowDeleted_('DAMAGE_LOGS', d._rowIndex, user, cleanReason, now);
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

    let itemName = sanitizeInput_(payload.itemName);
    let productId = sanitizeInput_(payload.productId);
    let totalCost = 0;
    let lotUnitCost = 0;

    if (batchFound) {
      const b = batchFound.row;
      const avail = Number(b[stockCol]) || 0;
      if (qty > avail + 0.0001) {
        return fail_('Only ' + avail + ' ' + unit + ' available in Factory Stock for batch ' + batchId + '.');
      }
      if (!itemName) itemName = b[nameCol];
      if (!productId) productId = b['Product ID'];

      const remBatchVal = sfGetBatchRemainingValue_(sheetKey, batchId);
      if (Math.abs(qty - avail) < 0.0001) {
        totalCost = remBatchVal;
        lotUnitCost = qty > 0 ? (totalCost / qty) : 0;
      } else {
        const batchUnit = avail > 0 ? (remBatchVal / avail) : (Number(b['Unit Cost']) || 0);
        totalCost = roundMoney_(qty * batchUnit);
        lotUnitCost = qty > 0 ? (totalCost / qty) : 0;
      }
    } else {
      const manualUnit = Number(payload.unitCost) || 0;
      lotUnitCost = manualUnit > 0 ? manualUnit : 0;
      totalCost = roundMoney_(qty * lotUnitCost);
    }

    const product = sfResolveOrCreateProduct_(productId, itemName, side, unit, lotUnitCost);
    if (!batchFound && lotUnitCost <= 0) {
      lotUnitCost = Number(product['Purchase Price']) || 0.01;
      totalCost = roundMoney_(qty * lotUnitCost);
    }
    const sellPrice = Number(product['Selling Price']) || roundMoney_(lotUnitCost);
    const dispatchId = generateId_('FACTORY_DISPATCHES');
    const now = new Date();
    const lotSourceId = batchFound ? dispatchId : ('ADJUSTMENT-' + dispatchId);

    const lotRes = createInboundLot_(
      product['Product ID'],
      product['Product Name'],
      lotSourceId,
      dateStr,
      lotUnitCost,
      qty,
      '',
      'Nobabi Factory',
      sellPrice
    );
    const newShopStock = adjustProductStock_(product['Product ID'], qty, product['Product Name'], true);
    if (lotUnitCost > 0) {
      updateRowFields_('PRODUCTS', findRowIndex_('PRODUCTS', 'Product ID', product['Product ID']), {
        'Purchase Price': roundMoney_(lotUnitCost),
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
      'Unit Cost': roundMoney_(lotUnitCost),
      'Total Cost': totalCost,
      'Stock Lot ID': lotRes.id,
      'Notes': sanitizeInput_(payload.notes),
      'Created By': actorName_(actor),
      'Created At': now
    });

    return ok_({
      dispatchId: dispatchId,
      stockLotId: lotRes.id,
      newShopStock: newShopStock,
      totalCost: totalCost
    });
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
// 5. 4-WAY DAMAGE + REWORK ENGINE (Factory & Shop, Full Edit & Delete)
// =====================================================================

/**
 * Helper: creates the reworked Factory Sweet Batch when resolution === 'Rework'.
 * Reworked value (`recoveryValue`) transfers from damaged milk/sweets/doi into
 * Factory Inventory (new Sweet Batch) instead of P&L Expense.
 */
function sfCreateReworkOutputBatch_(opts) {
  const recoveryValue = roundMoney_(Number(opts.recoveryValue) || 0);
  const outMadeKg = roundMoney_(Number(opts.reworkOutputQty) || 0);
  if (outMadeKg <= 0) {
    throw new Error('Enter Rework Output Qty (Kg of reworked sweet/sandesh produced).');
  }
  const outName = sanitizeInput_(opts.reworkOutputSweetName) || 'Kalojam (কালোজাম)';
  const unitCost = outMadeKg > 0 ? roundMoney_(recoveryValue / outMadeKg) : 0;
  const outProduct = sfResolveOrCreateProduct_(opts.reworkOutputProductId, outName, 'Sweets', 'kg', unitCost);
  const batchId = generateId_('FACTORY_SWEET_BATCHES');

  appendRow_('FACTORY_SWEET_BATCHES', {
    'Batch ID': batchId,
    'Date': opts.dateStr,
    'Milk Purchase ID': '',
    'Milk Used Kg': 0,
    'Milk Cost': recoveryValue,
    'Chhana Kg': 0,
    'Product ID': outProduct['Product ID'],
    'Sweet Name': outProduct['Product Name'],
    'Made Kg': outMadeKg,
    'Factory Damage Kg': 0,
    'Dispatched Kg': 0,
    'Factory Stock Kg': outMadeKg,
    'Unit Cost': unitCost,
    'Karigor Name': sanitizeInput_(opts.karigorName),
    'Notes': 'Reworked from ' + opts.damageId + (opts.reason ? ' — ' + opts.reason : ''),
    'Created By': opts.actorStr,
    'Created At': opts.now
  });

  return {
    batchId: batchId,
    productId: outProduct['Product ID'],
    itemName: outProduct['Product Name'],
    outputQty: outMadeKg,
    outputUnit: 'kg',
    recoveryValue: recoveryValue,
    unitCost: unitCost
  };
}

/**
 * Helper: unwinds a damage log's inventory, lot, rework batch, and expense effects
 * (used by both updateDamageLog and deleteDamageLog).
 */
function sfUnwindDamageLogEffects_(row, user, reason, when) {
  const id = String(row['Damage ID'] || '');
  const qty = Number(row['Quantity']) || 0;
  const reworkBatchId = String(row['Rework Output Batch ID'] || '');

  // 1. If this damage produced a Rework Sweet Batch, validate & soft-delete it
  if (reworkBatchId) {
    const rwFound = findRow_('FACTORY_SWEET_BATCHES', 'Batch ID', reworkBatchId);
    if (rwFound && !isDeleted_(rwFound.row)) {
      const rw = rwFound.row;
      if ((Number(rw['Dispatched Kg']) || 0) > 0 || (Number(rw['Factory Damage Kg']) || 0) > 0) {
        throw new Error('Reworked output batch ' + reworkBatchId + ' has already been dispatched or damaged; reverse that first.');
      }
      markRowDeleted_('FACTORY_SWEET_BATCHES', rwFound.rowIndex, user, reason, when);
    }
  }

  // 2. Void any linked P&L write-off expense
  sfVoidLinkedExpenses_(id, user, reason, when);

  // 3. Restore source Milk / Factory Batch / Shop FIFO Lots
  if (row['Location'] === 'Factory') {
    if (row['Damage Stage'] === 'Raw_Milk_Failed') {
      // Milk usage will be recomputed by caller after row update/delete
      return;
    }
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
    return;
  }

  // Shop damage unwind: restore exact Shop FIFO lots & Products.Current Stock
  const slices = sfParseCostLots_(row['Cost Lots']);
  const restoreList = slices.length ? slices : [{ lotId: '', qty: qty, unitCost: Number(row['Unit Cost']) || 0 }];
  const newShopStock = adjustProductStock_(row['Product ID'], qty, row['Item Name'], true);
  const allLots = getAllRows_('STOCK_LOTS');
  const lotsById = {};
  allLots.forEach(function (l) { lotsById[String(l['Lot ID'] || '')] = l; });
  const hasUnrelatedOversold = function (targetLotId) {
    return allLots.some(function (l) {
      return String(l['Product ID'] || '') === String(row['Product ID']) &&
        String(l['Status'] || '').toLowerCase() !== 'deleted' &&
        String(l['Lot ID'] || '') !== String(targetLotId || '') &&
        (Number(l['Remaining Quantity']) || 0) < 0;
    });
  };

  restoreList.forEach(function (s) {
    const sQty = Number(s.qty) || 0;
    if (sQty <= 0) return;
    const origLot = s.lotId ? lotsById[String(s.lotId)] : null;
    let restoredLotId = '';
    if (origLot && String(origLot['Status'] || '').toLowerCase() !== 'deleted' && !hasUnrelatedOversold(s.lotId)) {
      const isOversold = String(origLot['Purchase ID'] || '').toUpperCase() === 'OVERSOLD';
      const prevRem = Number(origLot['Remaining Quantity']) || 0;
      const nextRem = prevRem + sQty;
      const nextStatus = nextRem < 0 ? 'Oversold' : (nextRem === 0 && isOversold ? 'Settled' : 'Active');
      updateRowFields_('STOCK_LOTS', origLot._rowIndex, {
        'Remaining Quantity': nextRem,
        'Status': nextStatus
      });
      origLot['Remaining Quantity'] = nextRem;
      origLot['Status'] = nextStatus;
      restoredLotId = origLot['Lot ID'];
    } else {
      restoredLotId = createInboundLot_(
        row['Product ID'],
        row['Item Name'],
        id + '-REVERSAL',
        formatDate_(when),
        Number(s.unitCost) || 0,
        sQty
      ).id;
    }
    logReversalMovement_(
      row['Product ID'],
      row['Item Name'],
      'Shop Damage Reversed',
      id,
      sQty,
      '',
      newShopStock,
      restoredLotId,
      reason
    );
  });
}

function recordFactoryDamage(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};
    const side = sfNormalizeSide_(payload.side);
    const dateStr = payload.date ? safeDateOnly_(payload.date) : formatDate_(new Date());
    const stage = sanitizeInput_(payload.damageStage) || 'Raw_Milk_Failed';
    const resolution = sfNormalizeResolution_(payload.resolution);
    const damageId = generateId_('DAMAGE_LOGS');
    const now = new Date();
    const actorStr = actorName_(actor);
    const expCat = side === 'Doi' ? NOBABI_EXPENSE_CATS.DMG_FACTORY_DOI : NOBABI_EXPENSE_CATS.DMG_FACTORY_SWEETS;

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

      const remVal = sfGetMilkPurchaseRemainingValue_(milkPurchaseId);
      const rate = Number(m['Rate Per Kg']) || 0;
      const totalCostRemoved = Math.abs(qtyKg - remKg) < 0.0001
        ? remVal
        : Math.min(remVal, roundMoney_(qtyKg * rate));
      const reasonText = sanitizeInput_(payload.reason) || (side === 'Doi' ? 'Doi not set — milk batch damaged' : 'Sweets milk/chhana spoiled in factory');

      let reworkInfo = { batchId: '', productId: '', itemName: '', outputQty: 0, outputUnit: '', recoveryValue: 0 };
      let netLossAmount = totalCostRemoved;
      let reworkInputQty = 0;

      if (resolution === 'Rework') {
        reworkInputQty = qtyKg;
        reworkInfo = sfCreateReworkOutputBatch_({
          damageId: damageId,
          dateStr: dateStr,
          recoveryValue: totalCostRemoved,
          reworkOutputQty: payload.reworkOutputQty,
          reworkOutputSweetName: payload.reworkOutputSweetName || payload.reworkItemName,
          reworkOutputProductId: payload.reworkOutputProductId,
          karigorName: payload.karigorName,
          reason: reasonText,
          actorStr: actorStr,
          now: now
        });
        netLossAmount = 0;
      }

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
        'Loss Amount': netLossAmount,
        'Cost Lots': '',
        'Reason': reasonText,
        'Notes': sanitizeInput_(payload.notes),
        'Created By': actorStr,
        'Created At': now,
        'Resolution': resolution,
        'Rework Qty': reworkInputQty,
        'Rework Output Batch ID': reworkInfo.batchId,
        'Rework Output Product ID': reworkInfo.productId,
        'Rework Output Item Name': reworkInfo.itemName,
        'Rework Output Qty': reworkInfo.outputQty,
        'Rework Output Unit': reworkInfo.outputUnit,
        'Rework Recovery Value': reworkInfo.recoveryValue
      });

      if (netLossAmount > 0) {
        sfPostLinkedExpense_({
          dateStr: dateStr,
          categoryName: expCat,
          supplierId: m['Supplier ID'] || '',
          supplierName: m['Supplier Name'] || 'Nobabi Factory',
          amount: netLossAmount,
          paymentMethod: 'Factory Write-Off',
          description: 'Factory Damage (' + side + ' Milk): ' + qtyKg + ' kg — ' + reasonText,
          referenceId: damageId,
          notes: sanitizeInput_(payload.notes),
          actor: actorStr
        });
      }

      sfRecalcMilkPurchaseUsage_(milkPurchaseId);
      return ok_({
        damageId: damageId,
        qty: qtyKg,
        lossAmount: netLossAmount,
        resolution: resolution,
        reworkBatchId: reworkInfo.batchId,
        reworkRecoveryValue: reworkInfo.recoveryValue
      });
    }

    // Finished Factory Stock Damage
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

    const remBatchVal = sfGetBatchRemainingValue_(sheetKey, batchId);
    const totalCostRemoved = Math.abs(qty - avail) < 0.0001
      ? remBatchVal
      : Math.min(remBatchVal, roundMoney_(qty * (avail > 0 ? (remBatchVal / avail) : (Number(b['Unit Cost']) || 0))));
    const unitCost = qty > 0 ? roundMoney_(totalCostRemoved / qty) : 0;
    const reasonText = sanitizeInput_(payload.reason) || ('Factory finished ' + side + ' damaged');

    let reworkInfo = { batchId: '', productId: '', itemName: '', outputQty: 0, outputUnit: '', recoveryValue: 0 };
    let netLossAmount = totalCostRemoved;
    let reworkInputQty = 0;

    if (resolution === 'Rework') {
      reworkInputQty = qty;
      reworkInfo = sfCreateReworkOutputBatch_({
        damageId: damageId,
        dateStr: dateStr,
        recoveryValue: totalCostRemoved,
        reworkOutputQty: payload.reworkOutputQty,
        reworkOutputSweetName: payload.reworkOutputSweetName || payload.reworkItemName,
        reworkOutputProductId: payload.reworkOutputProductId,
        karigorName: payload.karigorName,
        reason: reasonText,
        actorStr: actorStr,
        now: now
      });
      netLossAmount = 0;
    }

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
      'Loss Amount': netLossAmount,
      'Cost Lots': '',
      'Reason': reasonText,
      'Notes': sanitizeInput_(payload.notes),
      'Created By': actorStr,
      'Created At': now,
      'Resolution': resolution,
      'Rework Qty': reworkInputQty,
      'Rework Output Batch ID': reworkInfo.batchId,
      'Rework Output Product ID': reworkInfo.productId,
      'Rework Output Item Name': reworkInfo.itemName,
      'Rework Output Qty': reworkInfo.outputQty,
      'Rework Output Unit': reworkInfo.outputUnit,
      'Rework Recovery Value': reworkInfo.recoveryValue
    });

    if (netLossAmount > 0) {
      sfPostLinkedExpense_({
        dateStr: dateStr,
        categoryName: expCat,
        supplierId: '',
        supplierName: 'Nobabi Factory',
        amount: netLossAmount,
        paymentMethod: 'Factory Write-Off',
        description: 'Factory Damage: ' + b[nameCol] + ' (' + qty + ' ' + unit + ') — ' + reasonText,
        referenceId: damageId,
        notes: sanitizeInput_(payload.notes),
        actor: actorStr
      });
    }

    return ok_({
      damageId: damageId,
      qty: qty,
      lossAmount: netLossAmount,
      resolution: resolution,
      reworkBatchId: reworkInfo.batchId,
      reworkRecoveryValue: reworkInfo.recoveryValue
    });
  } catch (err) {
    logError_('recordFactoryDamage', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function recordShopDamage(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};
    const side = sfNormalizeSide_(payload.side);
    const dateStr = payload.date ? safeDateOnly_(payload.date) : formatDate_(new Date());
    const resolution = sfNormalizeResolution_(payload.resolution);
    const qty = roundMoney_(Number(payload.qty) || 0);
    if (qty <= 0) return fail_('Damaged quantity must be greater than zero.');

    const product = sfResolveOrCreateProduct_(payload.productId, payload.itemName, side, side === 'Doi' ? 'pcs' : 'kg', 0);
    const productId = product['Product ID'];
    const unit = product['Unit'] || (side === 'Doi' ? 'pcs' : 'kg');

    const plan = planStockConsumption_(productId, qty, null, product);
    const consumption = applyStockConsumption_(plan, dateStr);
    const newShopStock = adjustProductStock_(productId, -qty, product['Product Name'], true);

    let rawCost = 0;
    const costSlices = [];
    const now = new Date();
    const damageId = generateId_('DAMAGE_LOGS');
    const reasonText = sanitizeInput_(payload.reason) || ('Unsold ' + side + ' damaged in shop');

    consumption.forEach(function (c) {
      rawCost += (Number(c.qty) || 0) * (Number(c.unitCost) || 0);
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
        'Notes': reasonText + (resolution === 'Rework' ? ' [Rework]' : ''),
        'Lot ID': c.lotId
      });
    });

    const totalCostRemoved = roundMoney_(rawCost);
    const avgUnitCost = qty > 0 ? roundMoney_(totalCostRemoved / qty) : 0;
    const actorStr = actorName_(actor);

    let reworkInfo = { batchId: '', productId: '', itemName: '', outputQty: 0, outputUnit: '', recoveryValue: 0 };
    let netLossAmount = totalCostRemoved;
    let reworkInputQty = 0;

    if (resolution === 'Rework') {
      reworkInputQty = qty;
      reworkInfo = sfCreateReworkOutputBatch_({
        damageId: damageId,
        dateStr: dateStr,
        recoveryValue: totalCostRemoved,
        reworkOutputQty: payload.reworkOutputQty,
        reworkOutputSweetName: payload.reworkOutputSweetName || payload.reworkItemName,
        reworkOutputProductId: payload.reworkOutputProductId,
        karigorName: payload.karigorName,
        reason: reasonText,
        actorStr: actorStr,
        now: now
      });
      netLossAmount = 0;
    }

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
      'Loss Amount': netLossAmount,
      'Cost Lots': sfFormatCostLots_(costSlices),
      'Reason': reasonText,
      'Notes': sanitizeInput_(payload.notes),
      'Created By': actorStr,
      'Created At': now,
      'Resolution': resolution,
      'Rework Qty': reworkInputQty,
      'Rework Output Batch ID': reworkInfo.batchId,
      'Rework Output Product ID': reworkInfo.productId,
      'Rework Output Item Name': reworkInfo.itemName,
      'Rework Output Qty': reworkInfo.outputQty,
      'Rework Output Unit': reworkInfo.outputUnit,
      'Rework Recovery Value': reworkInfo.recoveryValue
    });

    if (netLossAmount > 0) {
      sfPostLinkedExpense_({
        dateStr: dateStr,
        categoryName: side === 'Doi' ? NOBABI_EXPENSE_CATS.DMG_SHOP_DOI : NOBABI_EXPENSE_CATS.DMG_SHOP_SWEETS,
        supplierId: '',
        supplierName: 'Nobabi Shop',
        amount: netLossAmount,
        paymentMethod: 'Inventory Write-Off',
        description: 'Shop Damage: ' + product['Product Name'] + ' (' + qty + ' ' + unit + ') — ' + reasonText,
        referenceId: damageId,
        notes: sanitizeInput_(payload.notes),
        actor: actorStr
      });
    }

    return ok_({
      damageId: damageId,
      qty: qty,
      lossAmount: netLossAmount,
      newShopStock: newShopStock,
      resolution: resolution,
      reworkBatchId: reworkInfo.batchId,
      reworkRecoveryValue: reworkInfo.recoveryValue
    });
  } catch (err) {
    logError_('recordShopDamage', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Full Edit/Update for any Factory or Shop Damage entry:
 * Supports changing Quantity, Date, Reason, Notes, and switching Resolution
 * between 'Write_Off' and 'Rework' (creating/replacing/unwinding the linked
 * rework Sweet Batch and adjusting P&L write-off expenses cleanly).
 */
function updateDamageLog(token, damageId, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actor = requirePermission_(token, 'sweetFactory', 'edit');
    const id = sanitizeInput_(damageId);
    const found = findRow_('DAMAGE_LOGS', 'Damage ID', id);
    if (!found || isDeleted_(found.row)) return fail_('Damage log not found.');
    payload = payload || {};

    const old = found.row;
    const loc = old['Location'] === 'Shop' ? 'Shop' : 'Factory';
    const side = old['Side'] === 'Doi' ? 'Doi' : 'Sweets';
    const stage = String(old['Damage Stage'] || '');
    const nextDate = payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(old['Date']);
    const nextQty = payload.qty !== undefined && payload.qty !== ''
      ? roundMoney_(Number(payload.qty) || 0)
      : roundMoney_(Number(old['Quantity']) || 0);
    if (nextQty <= 0) return fail_('Damaged quantity must be greater than zero.');

    const nextResolution = payload.resolution !== undefined
      ? sfNormalizeResolution_(payload.resolution)
      : sfNormalizeResolution_(old['Resolution']);
    const nextReason = payload.reason !== undefined ? sanitizeInput_(payload.reason) : String(old['Reason'] || '');
    const nextNotes = payload.notes !== undefined ? sanitizeInput_(payload.notes) : String(old['Notes'] || '');
    const now = new Date();
    const actorStr = actorName_(actor);

    // 1. Unwind previous inventory / lots / rework batch / expense
    sfUnwindDamageLogEffects_(old, actor, 'Damage log edited', now);
    if (loc === 'Factory' && stage === 'Raw_Milk_Failed' && old['Ref ID']) {
      // Temporarily zero out this row's quantity before recalculating milk availability
      updateRowFields_('DAMAGE_LOGS', found.rowIndex, { 'Quantity': 0, 'Loss Amount': 0, 'Rework Recovery Value': 0 });
      sfRecalcMilkPurchaseUsage_(old['Ref ID']);
    }

    // 2. Re-apply with updated quantity & resolution
    let totalCostRemoved = 0;
    let avgUnitCost = 0;
    let costLotsText = '';
    let newShopStock = null;

    if (loc === 'Factory' && stage === 'Raw_Milk_Failed') {
      const mFound = findRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', old['Ref ID']);
      if (!mFound || isDeleted_(mFound.row)) return fail_('Linked milk purchase not found.');
      const m = mFound.row;
      const remKg = Number(m['Remaining Kg']) || 0;
      if (nextQty > remKg + 0.0001) {
        return fail_('Damaged kg (' + nextQty + ') exceeds remaining milk (' + remKg + ' kg).');
      }
      const remVal = sfGetMilkPurchaseRemainingValue_(old['Ref ID']);
      const rate = Number(m['Rate Per Kg']) || 0;
      totalCostRemoved = Math.abs(nextQty - remKg) < 0.0001
        ? remVal
        : Math.min(remVal, roundMoney_(nextQty * rate));
      avgUnitCost = rate;
    } else if (loc === 'Factory') {
      const sheetKey = side === 'Doi' ? 'FACTORY_DOI_BATCHES' : 'FACTORY_SWEET_BATCHES';
      const stockCol = side === 'Doi' ? 'Factory Stock Pcs' : 'Factory Stock Kg';
      const dmgCol = side === 'Doi' ? 'Factory Damage Pcs' : 'Factory Damage Kg';
      const unit = side === 'Doi' ? 'pcs' : 'kg';
      const bFound = findRow_(sheetKey, 'Batch ID', old['Ref ID']);
      if (!bFound || isDeleted_(bFound.row)) return fail_('Linked factory batch not found.');
      const b = bFound.row;
      const avail = Number(b[stockCol]) || 0;
      if (nextQty > avail + 0.0001) {
        return fail_('Damaged quantity (' + nextQty + ') exceeds Factory Stock (' + avail + ' ' + unit + ').');
      }
      const remBatchVal = sfGetBatchRemainingValue_(sheetKey, old['Ref ID']);
      totalCostRemoved = Math.abs(nextQty - avail) < 0.0001
        ? remBatchVal
        : Math.min(remBatchVal, roundMoney_(nextQty * (avail > 0 ? (remBatchVal / avail) : (Number(b['Unit Cost']) || 0))));
      avgUnitCost = nextQty > 0 ? roundMoney_(totalCostRemoved / nextQty) : 0;

      updateRowFields_(sheetKey, bFound.rowIndex, {
        [dmgCol]: roundMoney_((Number(b[dmgCol]) || 0) + nextQty),
        [stockCol]: roundMoney_(avail - nextQty)
      });
    } else {
      const productId = String(old['Product ID'] || old['Ref ID']);
      const product = findFirstRow_('PRODUCTS', 'Product ID', productId);
      if (!product || isDeleted_(product)) return fail_('Shop product not found.');

      const plan = planStockConsumption_(productId, nextQty, null, product);
      const consumption = applyStockConsumption_(plan, nextDate);
      newShopStock = adjustProductStock_(productId, -nextQty, product['Product Name'], true);

      let rawCost = 0;
      const costSlices = [];
      consumption.forEach(function (c) {
        rawCost += (Number(c.qty) || 0) * (Number(c.unitCost) || 0);
        costSlices.push({ lotId: c.lotId || '', qty: c.qty, unitCost: c.unitCost });
        appendRow_('STOCK_MOVEMENT', {
          'Movement ID': generateId_('STOCK_MOVEMENT'),
          'Date': now,
          'Product ID': productId,
          'Product Name': product['Product Name'],
          'Type': 'Shop Damage (' + side + ')',
          'Reference': id,
          'Quantity In': '',
          'Quantity Out': c.qty,
          'Balance Stock': newShopStock,
          'Notes': nextReason + (nextResolution === 'Rework' ? ' [Rework]' : ''),
          'Lot ID': c.lotId
        });
      });
      totalCostRemoved = roundMoney_(rawCost);
      avgUnitCost = nextQty > 0 ? roundMoney_(totalCostRemoved / nextQty) : 0;
      costLotsText = sfFormatCostLots_(costSlices);
    }

    let reworkInfo = { batchId: '', productId: '', itemName: '', outputQty: 0, outputUnit: '', recoveryValue: 0 };
    let netLossAmount = totalCostRemoved;
    let reworkInputQty = 0;

    if (nextResolution === 'Rework') {
      const outQty = payload.reworkOutputQty !== undefined && payload.reworkOutputQty !== ''
        ? Number(payload.reworkOutputQty)
        : (Number(old['Rework Output Qty']) || 0);
      const outName = payload.reworkOutputSweetName || payload.reworkItemName || old['Rework Output Item Name'] || 'Kalojam (কালোজাম)';
      reworkInputQty = nextQty;
      reworkInfo = sfCreateReworkOutputBatch_({
        damageId: id,
        dateStr: nextDate,
        recoveryValue: totalCostRemoved,
        reworkOutputQty: outQty,
        reworkOutputSweetName: outName,
        reworkOutputProductId: payload.reworkOutputProductId || old['Rework Output Product ID'],
        karigorName: payload.karigorName,
        reason: nextReason,
        actorStr: actorStr,
        now: now
      });
      netLossAmount = 0;
    }

    updateRowFields_('DAMAGE_LOGS', found.rowIndex, {
      'Date': nextDate,
      'Quantity': nextQty,
      'Unit Cost': avgUnitCost,
      'Loss Amount': netLossAmount,
      'Cost Lots': costLotsText,
      'Reason': nextReason,
      'Notes': nextNotes,
      'Resolution': nextResolution,
      'Rework Qty': reworkInputQty,
      'Rework Output Batch ID': reworkInfo.batchId,
      'Rework Output Product ID': reworkInfo.productId,
      'Rework Output Item Name': reworkInfo.itemName,
      'Rework Output Qty': reworkInfo.outputQty,
      'Rework Output Unit': reworkInfo.outputUnit,
      'Rework Recovery Value': reworkInfo.recoveryValue
    });

    if (loc === 'Factory' && stage === 'Raw_Milk_Failed' && old['Ref ID']) {
      sfRecalcMilkPurchaseUsage_(old['Ref ID']);
    }

    if (netLossAmount > 0) {
      const expCat = loc === 'Shop'
        ? (side === 'Doi' ? NOBABI_EXPENSE_CATS.DMG_SHOP_DOI : NOBABI_EXPENSE_CATS.DMG_SHOP_SWEETS)
        : (side === 'Doi' ? NOBABI_EXPENSE_CATS.DMG_FACTORY_DOI : NOBABI_EXPENSE_CATS.DMG_FACTORY_SWEETS);
      sfPostLinkedExpense_({
        dateStr: nextDate,
        categoryName: expCat,
        supplierId: '',
        supplierName: loc === 'Shop' ? 'Nobabi Shop' : 'Nobabi Factory',
        amount: netLossAmount,
        paymentMethod: loc === 'Shop' ? 'Inventory Write-Off' : 'Factory Write-Off',
        description: loc + ' Damage: ' + old['Item Name'] + ' (' + nextQty + ' ' + old['Unit'] + ') — ' + nextReason,
        referenceId: id,
        notes: nextNotes || nextReason,
        actor: actorStr
      });
    }

    return ok_({
      damageId: id,
      qty: nextQty,
      lossAmount: netLossAmount,
      resolution: nextResolution,
      reworkBatchId: reworkInfo.batchId,
      reworkRecoveryValue: reworkInfo.recoveryValue,
      newShopStock: newShopStock
    });
  } catch (err) {
    logError_('updateDamageLog', err);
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

    sfUnwindDamageLogEffects_(row, user, cleanReason, now);
    markRowDeleted_('DAMAGE_LOGS', found.rowIndex, user, cleanReason, now);
    if (row['Location'] === 'Factory' && row['Damage Stage'] === 'Raw_Milk_Failed' && row['Ref ID']) {
      sfRecalcMilkPurchaseUsage_(row['Ref ID']);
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

    const allMilks = activeRows_('FACTORY_MILK_PURCHASES');
    const allSweets = activeRows_('FACTORY_SWEET_BATCHES');
    const allDois = activeRows_('FACTORY_DOI_BATCHES');
    const allDispatches = activeRows_('FACTORY_DISPATCHES');
    const allDamages = activeRows_('DAMAGE_LOGS');

    const milkPurchases = allMilks.filter(function (r) { return inDates(r['Date']); });
    const sweetBatches = allSweets.filter(function (r) { return inDates(r['Date']); });
    const doiBatches = allDois.filter(function (r) { return inDates(r['Date']); });
    const dispatches = allDispatches.filter(function (r) { return inDates(r['Date']); });
    const damageLogs = allDamages.filter(function (r) { return inDates(r['Date']); });

    const products = activeRows_('PRODUCTS').filter(function (p) {
      return p['Status'] !== 'Inactive';
    });
    const suppliers = activeRows_('SUPPLIERS').filter(function (s) { return s['Status'] !== 'Inactive'; });
    const bankAccounts = getActiveBankAccountsForUI_();
    const settings = getSettingsMap_();
    const factoryInv = getFactoryInventoryBreakdown_();

    const summary = {
      sweetMilkKg: 0, sweetMilkAmount: 0, sweetMilkDamagedKg: 0,
      chhanaKg: 0, sweetMadeKg: 0, sweetFactoryDamageKg: 0, sweetDispatchedKg: 0, sweetFactoryStockKg: 0,
      doiMilkKg: 0, doiMilkAmount: 0, doiMilkDamagedKg: 0,
      doiPotsMade: 0, doiFactoryDamagePcs: 0, doiDispatchedPcs: 0, doiFactoryStockPcs: 0,
      factoryDamageLoss: 0, shopDamageLoss: 0, reworkRecoveredValue: 0,
      factoryInventoryValue: factoryInv.total,
      rawMilkInventoryValue: factoryInv.rawMilkValue,
      sweetFactoryInventoryValue: factoryInv.sweetFactoryValue,
      doiFactoryInventoryValue: factoryInv.doiFactoryValue,
      doiByType: {}
    };

    NOBABI_DOI_POT_TYPES.forEach(function (t) {
      summary.doiByType[t.name] = { made: 0, damaged: 0, dispatched: 0, factoryStock: 0 };
    });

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
      const made = Number(b['Pots Made']) || 0;
      const dmg = Number(b['Factory Damage Pcs']) || 0;
      const disp = Number(b['Dispatched Pcs']) || 0;
      const stock = Number(b['Factory Stock Pcs']) || 0;
      summary.doiPotsMade = roundMoney_(summary.doiPotsMade + made);
      summary.doiFactoryDamagePcs = roundMoney_(summary.doiFactoryDamagePcs + dmg);
      summary.doiDispatchedPcs = roundMoney_(summary.doiDispatchedPcs + disp);
      summary.doiFactoryStockPcs = roundMoney_(summary.doiFactoryStockPcs + stock);
      const dt = String(b['Doi Type'] || 'Other Doi');
      if (!summary.doiByType[dt]) summary.doiByType[dt] = { made: 0, damaged: 0, dispatched: 0, factoryStock: 0 };
      summary.doiByType[dt].made = roundMoney_(summary.doiByType[dt].made + made);
      summary.doiByType[dt].damaged = roundMoney_(summary.doiByType[dt].damaged + dmg);
      summary.doiByType[dt].dispatched = roundMoney_(summary.doiByType[dt].dispatched + disp);
      summary.doiByType[dt].factoryStock = roundMoney_(summary.doiByType[dt].factoryStock + stock);
    });

    damageLogs.forEach(function (d) {
      const loss = Number(d['Loss Amount']) || 0;
      const rec = Number(d['Rework Recovery Value']) || 0;
      if (d['Location'] === 'Factory') summary.factoryDamageLoss = roundMoney_(summary.factoryDamageLoss + loss);
      else summary.shopDamageLoss = roundMoney_(summary.shopDamageLoss + loss);
      summary.reworkRecoveredValue = roundMoney_(summary.reworkRecoveredValue + rec);
    });

    const openMilkPurchases = allMilks.filter(function (m) { return (Number(m['Remaining Kg']) || 0) > 0.0001; }).reverse();
    const openSweetBatches = allSweets.filter(function (b) { return (Number(b['Factory Stock Kg']) || 0) > 0.0001; }).reverse();
    const openDoiBatches = allDois.filter(function (b) { return (Number(b['Factory Stock Pcs']) || 0) > 0.0001; }).reverse();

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
      openMilkPurchases: openMilkPurchases,
      openSweetBatches: openSweetBatches,
      openDoiBatches: openDoiBatches,
      products: products,
      suppliers: suppliers,
      bankAccounts: bankAccounts
    });
  } catch (err) {
    logError_('getSweetFactoryBootstrap', err);
    return fail_(err.message);
  }
}
