/**
 * SweetFactoryDeleteEngine.js
 * ---------------------------------------------------------------------
 * Full Edit, Update, and Delete Freedom with exact accounting & stock
 * reversals for every Nobabi Sweets Factory & Damage entity:
 *   - Factory Milk Purchases (Cash / Bank / Supplier Due reversal)
 *   - Factory Sweet Batches (restores milk remaining kg)
 *   - Factory Doi Batches (restores milk remaining kg)
 *   - Factory -> Shop Dispatches (unwinds Shop FIFO lot & restores Factory Stock)
 *   - Factory & Shop Damage Logs (restores Milk / Factory Stock / Shop FIFO lots)
 *
 * Reuses existing DeleteEngine.js primitives:
 *   reverseCashBookEntriesForDelete_, voidBankEntriesFor_, adjustSupplierDue_,
 *   markRowDeleted_, markMatchingDeleted_, logDeletion_.
 * ---------------------------------------------------------------------
 */

function sfReverseMilkPurchaseMoney_(milkRow, user, reason, when) {
  const milkId = String(milkRow['Milk Purchase ID'] || '');
  const paid = roundMoney_(Number(milkRow['Paid Amount']) || 0);
  const due = roundMoney_(Number(milkRow['Due Amount']) || 0);
  const supplierId = String(milkRow['Supplier ID'] || '');

  if (paid > 0) {
    reverseCashBookEntriesForDelete_(
      function (c) { return String(c['Reference'] || '') === milkId && c['Type'] === 'Factory Milk Purchase'; },
      user,
      reason,
      when,
      'Factory Milk Purchase Reversal'
    );
    voidBankEntriesFor_(milkId, user, reason);
  }

  if (due > 0.004 && supplierId) {
    adjustSupplierDue_(supplierId, -due);
    markMatchingDeleted_(
      'SUPPLIER_LEDGER',
      function (l) { return String(l['Reference'] || '') === milkId && l['Type'] === 'Factory Milk Purchase'; },
      user,
      reason,
      when
    );
  }
}

/**
 * Full Edit/Update for a Factory Milk Purchase (reverses prior Cash/Bank/Due
 * cleanly and reposts updated payment and quantities).
 */
function updateFactoryMilkPurchase(token, milkPurchaseId, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actingUser = requirePermission_(token, 'sweetFactory', 'edit');
    payload = payload || {};
    const id = sanitizeInput_(milkPurchaseId);
    const existing = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', id);
    if (!existing || isDeleted_(existing)) return fail_('Milk purchase not found.');

    const usedKg = sfRoundQty_(existing['Used Kg']);
    const damagedKg = sfRoundQty_(existing['Damaged Kg']);
    const committedKg = sfRoundQty_(usedKg + damagedKg);

    const rawMon = payload.monQty !== undefined && payload.monQty !== '' ? Number(payload.monQty) : 0;
    const rawKg = payload.milkKg !== undefined && payload.milkKg !== '' ? Number(payload.milkKg) : 0;
    let milkKg = sfRoundQty_(existing['Milk Kg']);
    let monQty = sfRoundQty_(existing['Mon Qty']);
    if (rawKg > 0) {
      milkKg = sfRoundQty_(rawKg);
      monQty = rawMon > 0 ? sfRoundQty_(rawMon) : sfRoundQty_(milkKg / NOBABI_MON_TO_KG);
    } else if (rawMon > 0) {
      monQty = sfRoundQty_(rawMon);
      milkKg = sfRoundQty_(monQty * NOBABI_MON_TO_KG);
    }

    if (milkKg < committedKg - 1e-6) {
      return fail_('Cannot reduce milk below ' + committedKg + ' kg already used/damaged in batches.');
    }

    const ratePerKg = payload.ratePerKg !== undefined && payload.ratePerKg !== ''
      ? Number(payload.ratePerKg)
      : Number(existing['Rate Per Kg']);
    if (!isValidNonNegativeNumber_(ratePerKg)) return fail_('Invalid rate per kg.');

    const totalAmount = (payload.totalAmount !== undefined && payload.totalAmount !== '' && isValidNonNegativeNumber_(payload.totalAmount))
      ? roundMoney_(Number(payload.totalAmount))
      : roundMoney_(milkKg * ratePerKg);

    if (committedKg > 0 && Math.abs(totalAmount - (Number(existing['Total Amount']) || 0)) > 0.005) {
      return fail_('Delete or edit linked production/damage batches before changing the milk purchase price.');
    }

    let paidAmount = payload.paidAmount !== undefined && payload.paidAmount !== ''
      ? roundMoney_(Number(payload.paidAmount))
      : roundMoney_(Number(existing['Paid Amount']) || 0);
    if (!isValidNonNegativeNumber_(paidAmount)) return fail_('Invalid paid amount.');
    if (paidAmount > totalAmount) paidAmount = totalAmount;
    const dueAmount = roundMoney_(Math.max(0, totalAmount - paidAmount));
    const paymentStatus = dueAmount <= 0.004 ? 'Paid' : (paidAmount > 0 ? 'Partial' : 'Due');

    const oldPaid = roundMoney_(Number(existing['Paid Amount']) || 0);
    if (paidAmount > 0 || oldPaid > 0) {
      requireActiveCashSession_();
    }

    const paymentMethod = paidAmount > 0
      ? (sanitizeInput_(payload.paymentMethod) || sanitizeInput_(existing['Payment Method']) || 'Cash')
      : '';
    if (paidAmount > 0 && ['Cash', 'Bank', 'Mobile Banking'].indexOf(paymentMethod) === -1) {
      return fail_('Choose Cash, Bank, or Mobile Banking.');
    }
    const resolvedBank = paidAmount > 0
      ? resolveBankAccount_(paymentMethod, payload.bankAccountId !== undefined ? payload.bankAccountId : existing['Bank Account ID'])
      : { id: '', name: '' };

    const supplierId = payload.supplierId !== undefined ? sanitizeInput_(payload.supplierId) : String(existing['Supplier ID'] || '');
    let supplierRow = null;
    if (supplierId) {
      supplierRow = activeRows_('SUPPLIERS').filter(function (s) { return s['Supplier ID'] === supplierId; })[0];
      if (!supplierRow || supplierRow['Status'] === 'Inactive') return fail_('Selected supplier is missing or inactive.');
    }
    if (dueAmount > 0.004 && !supplierRow) {
      return fail_('Select a milk supplier (Gwala) when a due amount remains.');
    }

    const dateStr = payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(existing['Date']);
    const notes = payload.notes !== undefined ? sanitizeInput_(payload.notes) : String(existing['Notes'] || '');
    const now = new Date();
    const supplierName = supplierRow ? supplierRow['Supplier Name'] : (sanitizeInput_(payload.supplierName) || existing['Supplier Name'] || 'Cash Milk Purchase');

    // Reverse old money/due legs, then write updated row & new legs
    sfReverseMilkPurchaseMoney_(existing, actingUser, 'Milk purchase edited', now);

    const nextRem = sfRoundQty_(Math.max(0, milkKg - committedKg));
    updateRowFields_('FACTORY_MILK_PURCHASES', existing._rowIndex, {
      'Date': dateStr,
      'Supplier ID': supplierRow ? supplierRow['Supplier ID'] : '',
      'Supplier Name': supplierName,
      'Mon Qty': monQty,
      'Milk Kg': milkKg,
      'Rate Per Kg': milkKg > 0 ? roundMoney_(totalAmount / milkKg) : roundMoney_(ratePerKg),
      'Total Amount': totalAmount,
      'Paid Amount': paidAmount,
      'Due Amount': dueAmount,
      'Payment Status': paymentStatus,
      'Payment Method': paymentMethod,
      'Bank Account ID': resolvedBank.id,
      'Bank Account Name': resolvedBank.name,
      'Remaining Kg': nextRem,
      'Batch Status': sfMilkBatchStatus_(usedKg, damagedKg, nextRem),
      'Notes': notes
    });

    if (paidAmount > 0) {
      const desc = existing['Side'] + ' Milk Purchase (' + milkKg + ' kg) — ' + supplierName;
      if (paymentMethod === 'Cash') {
        addCashBookEntry_({
          Type: 'Factory Milk Purchase',
          Reference: id,
          Description: desc,
          Debit: paidAmount,
          Credit: '',
          PaymentMethod: 'Cash',
          Date: dateStr
        });
      } else if (isBankLikePaymentMethod_(paymentMethod)) {
        addBankBookEntry_(resolvedBank.id, {
          Type: 'Factory Milk Purchase',
          Reference: id,
          Description: desc,
          Debit: paidAmount,
          Credit: '',
          Date: dateStr,
          CreatedBy: actorName_(actingUser)
        });
      }
    }

    if (dueAmount > 0.004 && supplierRow) {
      const freshSupplier = findFirstRow_('SUPPLIERS', 'Supplier ID', supplierRow['Supplier ID']);
      const newDue = roundMoney_((Number(freshSupplier['Current Due']) || 0) + dueAmount);
      updateRowFields_('SUPPLIERS', freshSupplier._rowIndex, { 'Current Due': newDue });
      appendRow_('SUPPLIER_LEDGER', {
        'Ledger ID': generateId_('SUPPLIER_LEDGER'),
        'Date': dateStr,
        'Supplier ID': supplierRow['Supplier ID'],
        'Supplier Name': supplierRow['Supplier Name'],
        'Type': 'Factory Milk Purchase',
        'Reference': id,
        'Debit': dueAmount,
        'Credit': '',
        'Balance': newDue,
        'Notes': existing['Side'] + ' milk ' + milkKg + ' kg (edited)' + (notes ? ' — ' + notes : ''),
        'Payment Method': paymentMethod,
        'Created By': actorName_(actingUser),
        'Created At': now
      });
    }

    return ok_({ milkPurchaseId: id, milkKg: milkKg, totalAmount: totalAmount, paidAmount: paidAmount, dueAmount: dueAmount });
  } catch (err) {
    logError_('updateFactoryMilkPurchase', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function deleteFactoryMilkPurchase(token, milkPurchaseId, reason) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const id = sanitizeInput_(milkPurchaseId);
    const existing = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', id);
    if (!existing || isDeleted_(existing)) return fail_('Milk purchase not found or already deleted.');

    const actingUser = requireDeletePermission_(token, 'sweetFactory', existing['Date']);
    if ((Number(existing['Paid Amount']) || 0) > 0) {
      requireActiveCashSession_();
    }

    const linkedSweets = activeRows_('FACTORY_SWEET_BATCHES').filter(function (b) { return String(b['Milk Purchase ID'] || '') === id; });
    const linkedDois = activeRows_('FACTORY_DOI_BATCHES').filter(function (b) { return String(b['Milk Purchase ID'] || '') === id; });
    const linkedDamages = activeRows_('DAMAGE_LOGS').filter(function (d) {
      return d['Damage Stage'] === 'Raw_Milk_Failed' && String(d['Ref ID'] || '') === id;
    });
    if (linkedSweets.length || linkedDois.length || linkedDamages.length) {
      return fail_('Delete linked production batches or milk damage entries before deleting milk purchase ' + id + '.');
    }

    const cleanReason = sanitizeInput_(reason) || 'Deleted via Sweet Factory';
    const now = new Date();
    sfReverseMilkPurchaseMoney_(existing, actingUser, cleanReason, now);
    markRowDeleted_('FACTORY_MILK_PURCHASES', existing._rowIndex, actingUser, cleanReason, now);
    logDeletion_('sweetFactory', id, '', cleanReason, actingUser);

    return ok_({ milkPurchaseId: id, deleted: true });
  } catch (err) {
    logError_('deleteFactoryMilkPurchase', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------
// SWEET BATCH EDIT & DELETE
// ---------------------------------------------------------------------

function updateFactorySweetBatch(token, batchId, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    requirePermission_(token, 'sweetFactory', 'edit');
    payload = payload || {};
    const id = sanitizeInput_(batchId);
    const existing = findFirstRow_('FACTORY_SWEET_BATCHES', 'Batch ID', id);
    if (!existing || isDeleted_(existing)) return fail_('Sweet batch not found.');

    const dispatched = sfRoundQty_(existing['Dispatched Kg']);
    const dmg = sfRoundQty_(existing['Factory Damage Kg']);
    const minMade = sfRoundQty_(dispatched + dmg);
    const nextMade = payload.madeKg !== undefined && payload.madeKg !== '' ? sfRoundQty_(payload.madeKg) : sfRoundQty_(existing['Made Kg']);
    if (nextMade <= 0 || nextMade < minMade - 1e-6) {
      return fail_('Made Kg cannot be less than ' + minMade + ' kg already dispatched or damaged.');
    }

    const oldMilkUsed = sfRoundQty_(existing['Milk Used Kg']);
    const nextMilkUsed = payload.milkUsedKg !== undefined && payload.milkUsedKg !== '' ? sfRoundQty_(payload.milkUsedKg) : oldMilkUsed;
    let nextMilkCost = Number(existing['Milk Cost']) || 0;
    const milkId = String(existing['Milk Purchase ID'] || '');

    if (milkId && Math.abs(nextMilkUsed - oldMilkUsed) > 1e-6) {
      const milk = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkId);
      if (!milk || isDeleted_(milk)) return fail_('Linked milk purchase not found.');
      const delta = sfRoundQty_(nextMilkUsed - oldMilkUsed);
      const rem = sfRoundQty_(milk['Remaining Kg']);
      if (delta > rem + 1e-6) return fail_('Only ' + rem + ' kg more is available in milk purchase ' + milkId + '.');

      const nextUsed = sfRoundQty_((Number(milk['Used Kg']) || 0) + delta);
      const nextRem = sfRoundQty_(Math.max(0, rem - delta));
      updateRowFields_('FACTORY_MILK_PURCHASES', milk._rowIndex, {
        'Used Kg': nextUsed,
        'Remaining Kg': nextRem,
        'Batch Status': sfMilkBatchStatus_(nextUsed, milk['Damaged Kg'], nextRem)
      });
      nextMilkCost = roundMoney_((nextMilkUsed / (Number(milk['Milk Kg']) || 1)) * (Number(milk['Total Amount']) || 0));
    }

    const nextUnitCost = nextMade > 0 ? roundMoney_(nextMilkCost / nextMade) : 0;
    if ((dispatched > 0 || dmg > 0) && Math.abs(nextUnitCost - (Number(existing['Unit Cost']) || 0)) > 0.005) {
      return fail_('Cannot change unit cost after units were already dispatched or damaged. Delete/edit those entries first.');
    }

    const nextFactoryStock = sfRoundQty_(Math.max(0, nextMade - minMade));
    updateRowFields_('FACTORY_SWEET_BATCHES', existing._rowIndex, {
      'Date': payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(existing['Date']),
      'Milk Used Kg': nextMilkUsed,
      'Milk Cost': nextMilkCost,
      'Chhana Kg': payload.chhanaKg !== undefined && payload.chhanaKg !== '' ? sfRoundQty_(payload.chhanaKg) : sfRoundQty_(existing['Chhana Kg']),
      'Made Kg': nextMade,
      'Factory Stock Kg': nextFactoryStock,
      'Unit Cost': nextUnitCost,
      'Karigor Name': payload.karigorName !== undefined ? sanitizeInput_(payload.karigorName) : existing['Karigor Name'],
      'Notes': payload.notes !== undefined ? sanitizeInput_(payload.notes) : existing['Notes']
    });

    return ok_({ batchId: id, madeKg: nextMade, factoryStockKg: nextFactoryStock, unitCost: nextUnitCost });
  } catch (err) {
    logError_('updateFactorySweetBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function deleteFactorySweetBatch(token, batchId, reason) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const id = sanitizeInput_(batchId);
    const existing = findFirstRow_('FACTORY_SWEET_BATCHES', 'Batch ID', id);
    if (!existing || isDeleted_(existing)) return fail_('Sweet batch not found or already deleted.');

    const actingUser = requireDeletePermission_(token, 'sweetFactory', existing['Date']);
    const hasDispatches = activeRows_('FACTORY_DISPATCHES').some(function (d) { return String(d['Batch ID'] || '') === id; });
    const hasDamages = activeRows_('DAMAGE_LOGS').some(function (d) { return d['Location'] === 'Factory' && String(d['Ref ID'] || '') === id; });
    if (hasDispatches || hasDamages) {
      return fail_('Delete linked dispatches or factory damage logs before deleting Sweet batch ' + id + '.');
    }

    const milkId = String(existing['Milk Purchase ID'] || '');
    const milkUsed = sfRoundQty_(existing['Milk Used Kg']);
    if (milkId && milkUsed > 0) {
      const milk = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkId);
      if (milk && !isDeleted_(milk)) {
        const nextUsed = sfRoundQty_(Math.max(0, (Number(milk['Used Kg']) || 0) - milkUsed));
        const nextRem = sfRoundQty_((Number(milk['Remaining Kg']) || 0) + milkUsed);
        updateRowFields_('FACTORY_MILK_PURCHASES', milk._rowIndex, {
          'Used Kg': nextUsed,
          'Remaining Kg': nextRem,
          'Batch Status': sfMilkBatchStatus_(nextUsed, milk['Damaged Kg'], nextRem)
        });
      }
    }

    const cleanReason = sanitizeInput_(reason) || 'Sweet batch deleted';
    const now = new Date();
    markRowDeleted_('FACTORY_SWEET_BATCHES', existing._rowIndex, actingUser, cleanReason, now);
    logDeletion_('sweetFactory', id, '', cleanReason, actingUser);
    return ok_({ batchId: id, deleted: true });
  } catch (err) {
    logError_('deleteFactorySweetBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------
// DOI BATCH EDIT & DELETE
// ---------------------------------------------------------------------

function updateFactoryDoiBatch(token, batchId, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    requirePermission_(token, 'sweetFactory', 'edit');
    payload = payload || {};
    const id = sanitizeInput_(batchId);
    const existing = findFirstRow_('FACTORY_DOI_BATCHES', 'Batch ID', id);
    if (!existing || isDeleted_(existing)) return fail_('Doi batch not found.');

    const dispatched = sfRoundQty_(existing['Dispatched Pcs']);
    const dmg = sfRoundQty_(existing['Factory Damage Pcs']);
    const minPots = sfRoundQty_(dispatched + dmg);
    const nextPots = payload.potsMade !== undefined && payload.potsMade !== '' ? sfRoundQty_(payload.potsMade) : sfRoundQty_(existing['Pots Made']);
    if (nextPots <= 0 || nextPots < minPots - 1e-6) {
      return fail_('Pots Made cannot be less than ' + minPots + ' pot(s) already dispatched or damaged.');
    }

    const oldMilkUsed = sfRoundQty_(existing['Milk Used Kg']);
    const nextMilkUsed = payload.milkUsedKg !== undefined && payload.milkUsedKg !== '' ? sfRoundQty_(payload.milkUsedKg) : oldMilkUsed;
    let nextMilkCost = Number(existing['Milk Cost']) || 0;
    const milkId = String(existing['Milk Purchase ID'] || '');

    if (milkId && Math.abs(nextMilkUsed - oldMilkUsed) > 1e-6) {
      const milk = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkId);
      if (!milk || isDeleted_(milk)) return fail_('Linked Doi milk purchase not found.');
      const delta = sfRoundQty_(nextMilkUsed - oldMilkUsed);
      const rem = sfRoundQty_(milk['Remaining Kg']);
      if (delta > rem + 1e-6) return fail_('Only ' + rem + ' kg more is available in Doi milk purchase ' + milkId + '.');

      const nextUsed = sfRoundQty_((Number(milk['Used Kg']) || 0) + delta);
      const nextRem = sfRoundQty_(Math.max(0, rem - delta));
      updateRowFields_('FACTORY_MILK_PURCHASES', milk._rowIndex, {
        'Used Kg': nextUsed,
        'Remaining Kg': nextRem,
        'Batch Status': sfMilkBatchStatus_(nextUsed, milk['Damaged Kg'], nextRem)
      });
      nextMilkCost = roundMoney_((nextMilkUsed / (Number(milk['Milk Kg']) || 1)) * (Number(milk['Total Amount']) || 0));
    }

    const nextUnitCost = nextPots > 0 ? roundMoney_(nextMilkCost / nextPots) : 0;
    if ((dispatched > 0 || dmg > 0) && Math.abs(nextUnitCost - (Number(existing['Unit Cost']) || 0)) > 0.005) {
      return fail_('Cannot change pot unit cost after pots were already dispatched or damaged.');
    }

    const nextFactoryStock = sfRoundQty_(Math.max(0, nextPots - minPots));
    updateRowFields_('FACTORY_DOI_BATCHES', existing._rowIndex, {
      'Date': payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(existing['Date']),
      'Shift': payload.shift !== undefined ? sanitizeInput_(payload.shift) : existing['Shift'],
      'Milk Used Kg': nextMilkUsed,
      'Milk Cost': nextMilkCost,
      'Pots Made': nextPots,
      'Factory Stock Pcs': nextFactoryStock,
      'Unit Cost': nextUnitCost,
      'Karigor Name': payload.karigorName !== undefined ? sanitizeInput_(payload.karigorName) : existing['Karigor Name'],
      'Notes': payload.notes !== undefined ? sanitizeInput_(payload.notes) : existing['Notes']
    });

    return ok_({ batchId: id, potsMade: nextPots, factoryStockPcs: nextFactoryStock, unitCost: nextUnitCost });
  } catch (err) {
    logError_('updateFactoryDoiBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

function deleteFactoryDoiBatch(token, batchId, reason) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const id = sanitizeInput_(batchId);
    const existing = findFirstRow_('FACTORY_DOI_BATCHES', 'Batch ID', id);
    if (!existing || isDeleted_(existing)) return fail_('Doi batch not found or already deleted.');

    const actingUser = requireDeletePermission_(token, 'sweetFactory', existing['Date']);
    const hasDispatches = activeRows_('FACTORY_DISPATCHES').some(function (d) { return String(d['Batch ID'] || '') === id; });
    const hasDamages = activeRows_('DAMAGE_LOGS').some(function (d) { return d['Location'] === 'Factory' && String(d['Ref ID'] || '') === id; });
    if (hasDispatches || hasDamages) {
      return fail_('Delete linked dispatches or factory damage logs before deleting Doi batch ' + id + '.');
    }

    const milkId = String(existing['Milk Purchase ID'] || '');
    const milkUsed = sfRoundQty_(existing['Milk Used Kg']);
    if (milkId && milkUsed > 0) {
      const milk = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkId);
      if (milk && !isDeleted_(milk)) {
        const nextUsed = sfRoundQty_(Math.max(0, (Number(milk['Used Kg']) || 0) - milkUsed));
        const nextRem = sfRoundQty_((Number(milk['Remaining Kg']) || 0) + milkUsed);
        updateRowFields_('FACTORY_MILK_PURCHASES', milk._rowIndex, {
          'Used Kg': nextUsed,
          'Remaining Kg': nextRem,
          'Batch Status': sfMilkBatchStatus_(nextUsed, milk['Damaged Kg'], nextRem)
        });
      }
    }

    const cleanReason = sanitizeInput_(reason) || 'Doi batch deleted';
    const now = new Date();
    markRowDeleted_('FACTORY_DOI_BATCHES', existing._rowIndex, actingUser, cleanReason, now);
    logDeletion_('sweetFactory', id, '', cleanReason, actingUser);
    return ok_({ batchId: id, deleted: true });
  } catch (err) {
    logError_('deleteFactoryDoiBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------
// DISPATCH EDIT & DELETE (Unwinds Shop FIFO Lot & Restores Factory Stock)
// ---------------------------------------------------------------------

function updateFactoryDispatch(token, dispatchId, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actingUser = requirePermission_(token, 'sweetFactory', 'edit');
    payload = payload || {};
    const id = sanitizeInput_(dispatchId);
    const existing = findFirstRow_('FACTORY_DISPATCHES', 'Dispatch ID', id);
    if (!existing || isDeleted_(existing)) return fail_('Dispatch record not found.');

    const nextQty = payload.qty !== undefined && payload.qty !== '' ? sfRoundQty_(payload.qty) : sfRoundQty_(existing['Quantity']);
    if (nextQty <= 0) return fail_('Dispatch quantity must be greater than zero.');

    const side = existing['Side'];
    const batchId = String(existing['Batch ID'] || '');
    const sheetKey = side === 'Sweets' ? 'FACTORY_SWEET_BATCHES' : 'FACTORY_DOI_BATCHES';
    const stockCol = side === 'Sweets' ? 'Factory Stock Kg' : 'Factory Stock Pcs';
    const dispCol = side === 'Sweets' ? 'Dispatched Kg' : 'Dispatched Pcs';
    const batch = findFirstRow_(sheetKey, 'Batch ID', batchId);
    if (!batch || isDeleted_(batch)) return fail_('Source factory batch not found.');

    const oldQty = sfRoundQty_(existing['Quantity']);
    const availAfterUndo = sfRoundQty_((Number(batch[stockCol]) || 0) + oldQty);
    if (nextQty > availAfterUndo + 1e-6) {
      return fail_('Only ' + availAfterUndo + ' ' + existing['Unit'] + ' available in factory batch ' + batchId + '.');
    }

    const now = new Date();
    const dateStr = payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(existing['Date']);
    const unitCost = Number(existing['Unit Cost']) || 0;

    // Reverse old Shop FIFO lot, then mint replacement lot cleanly
    reverseFactoryDispatchLot_(existing, actingUser, 'Dispatch edited', now);
    const newLot = addFactoryDispatchLot_(
      existing['Product ID'],
      existing['Item Name'],
      id,
      dateStr,
      unitCost,
      nextQty,
      payload.sellPrice
    );

    const nextDispatched = sfRoundQty_(Math.max(0, (Number(batch[dispCol]) || 0) - oldQty + nextQty));
    const nextFactoryStock = sfRoundQty_(Math.max(0, availAfterUndo - nextQty));
    const batchUpdate = {};
    batchUpdate[dispCol] = nextDispatched;
    batchUpdate[stockCol] = nextFactoryStock;
    updateRowFields_(sheetKey, batch._rowIndex, batchUpdate);

    const totalCost = roundMoney_(nextQty * unitCost);
    updateRowFields_('FACTORY_DISPATCHES', existing._rowIndex, {
      'Date': dateStr,
      'Quantity': nextQty,
      'Total Cost': totalCost,
      'Stock Lot ID': newLot.lotId,
      'Notes': payload.notes !== undefined ? sanitizeInput_(payload.notes) : existing['Notes']
    });

    return ok_({
      dispatchId: id,
      qty: nextQty,
      totalCost: totalCost,
      stockLotId: newLot.lotId,
      shopNewStock: newLot.newStock,
      factoryStockRemaining: nextFactoryStock
    });
  } catch (err) {
    logError_('updateFactoryDispatch', err);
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
    const existing = findFirstRow_('FACTORY_DISPATCHES', 'Dispatch ID', id);
    if (!existing || isDeleted_(existing)) return fail_('Dispatch record not found or already deleted.');

    const actingUser = requireDeletePermission_(token, 'sweetFactory', existing['Date']);
    const cleanReason = sanitizeInput_(reason) || 'Dispatch deleted';
    const now = new Date();

    const rev = reverseFactoryDispatchLot_(existing, actingUser, cleanReason, now);

    const side = existing['Side'];
    const batchId = String(existing['Batch ID'] || '');
    const sheetKey = side === 'Sweets' ? 'FACTORY_SWEET_BATCHES' : 'FACTORY_DOI_BATCHES';
    const stockCol = side === 'Sweets' ? 'Factory Stock Kg' : 'Factory Stock Pcs';
    const dispCol = side === 'Sweets' ? 'Dispatched Kg' : 'Dispatched Pcs';
    const qty = sfRoundQty_(existing['Quantity']);
    const batch = findFirstRow_(sheetKey, 'Batch ID', batchId);
    if (batch && !isDeleted_(batch)) {
      const batchUpdate = {};
      batchUpdate[dispCol] = sfRoundQty_(Math.max(0, (Number(batch[dispCol]) || 0) - qty));
      batchUpdate[stockCol] = sfRoundQty_((Number(batch[stockCol]) || 0) + qty);
      updateRowFields_(sheetKey, batch._rowIndex, batchUpdate);
    }

    markRowDeleted_('FACTORY_DISPATCHES', existing._rowIndex, actingUser, cleanReason, now);
    logDeletion_('sweetFactory', id, '', cleanReason, actingUser);

    return ok_({ dispatchId: id, deleted: true, shopNewStock: rev.newStock });
  } catch (err) {
    logError_('deleteFactoryDispatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------
// DAMAGE LOG EDIT & DELETE (Factory Raw Milk, Factory Finished, Shop FIFO)
// ---------------------------------------------------------------------

function sfReverseDamageEffects_(damageRow, user, reason, when) {
  const loc = String(damageRow['Location'] || '');
  const stage = String(damageRow['Damage Stage'] || '');
  const refId = String(damageRow['Ref ID'] || '');
  const qty = sfRoundQty_(damageRow['Quantity']);

  if (loc === 'Shop') {
    return restoreShopDamageLots_(damageRow, user, reason, when);
  }

  if (stage === 'Raw_Milk_Failed') {
    const milk = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', refId);
    if (milk && !isDeleted_(milk)) {
      const nextDmg = sfRoundQty_(Math.max(0, (Number(milk['Damaged Kg']) || 0) - qty));
      const nextRem = sfRoundQty_((Number(milk['Remaining Kg']) || 0) + qty);
      updateRowFields_('FACTORY_MILK_PURCHASES', milk._rowIndex, {
        'Damaged Kg': nextDmg,
        'Remaining Kg': nextRem,
        'Batch Status': sfMilkBatchStatus_(milk['Used Kg'], nextDmg, nextRem)
      });
    }
    return { restoredLocation: 'FactoryMilk' };
  }

  const side = String(damageRow['Side'] || 'Sweets');
  const sheetKey = side === 'Sweets' ? 'FACTORY_SWEET_BATCHES' : 'FACTORY_DOI_BATCHES';
  const stockCol = side === 'Sweets' ? 'Factory Stock Kg' : 'Factory Stock Pcs';
  const dmgCol = side === 'Sweets' ? 'Factory Damage Kg' : 'Factory Damage Pcs';
  const batch = findFirstRow_(sheetKey, 'Batch ID', refId);
  if (batch && !isDeleted_(batch)) {
    const update = {};
    update[dmgCol] = sfRoundQty_(Math.max(0, (Number(batch[dmgCol]) || 0) - qty));
    update[stockCol] = sfRoundQty_((Number(batch[stockCol]) || 0) + qty);
    updateRowFields_(sheetKey, batch._rowIndex, update);
  }
  return { restoredLocation: 'FactoryBatch' };
}

function updateDamageLog(token, damageId, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actingUser = requirePermission_(token, 'sweetFactory', 'edit');
    payload = payload || {};
    const id = sanitizeInput_(damageId);
    const existing = findFirstRow_('DAMAGE_LOGS', 'Damage ID', id);
    if (!existing || isDeleted_(existing)) return fail_('Damage log not found.');

    const nextQty = payload.qty !== undefined && payload.qty !== '' ? sfRoundQty_(payload.qty) : sfRoundQty_(existing['Quantity']);
    if (nextQty <= 0) return fail_('Damage quantity must be greater than zero.');

    const dateStr = payload.date ? safeDateOnly_(payload.date) : safeDateOnly_(existing['Date']);
    const nextReason = payload.reason !== undefined ? sanitizeInput_(payload.reason) : String(existing['Reason'] || '');
    const nextNotes = payload.notes !== undefined ? sanitizeInput_(payload.notes) : String(existing['Notes'] || '');
    const now = new Date();

    // Step 1: Reverse old damage impact cleanly
    sfReverseDamageEffects_(existing, actingUser, 'Damage log edited', now);

    // Step 2: Re-apply with new quantity
    let nextUnitCost = Number(existing['Unit Cost']) || 0;
    let nextLossAmount = roundMoney_(nextQty * nextUnitCost);
    let nextCostLots = String(existing['Cost Lots'] || '');

    if (existing['Location'] === 'Shop') {
      const fifo = consumeLotsForShopDamage_(existing['Product ID'], nextQty, id, dateStr, nextReason);
      nextUnitCost = fifo.avgUnitCost;
      nextLossAmount = fifo.totalCost;
      nextCostLots = fifo.costLotsText;
    } else if (existing['Damage Stage'] === 'Raw_Milk_Failed') {
      const milk = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', existing['Ref ID']);
      if (!milk || isDeleted_(milk)) throw new Error('Linked milk purchase not found.');
      const rem = sfRoundQty_(milk['Remaining Kg']);
      if (nextQty > rem + 1e-6) throw new Error('Only ' + rem + ' kg available in milk purchase ' + existing['Ref ID'] + '.');
      // Temporarily ignore this damage row's own old Loss Amount when computing exact slice cost
      nextLossAmount = roundMoney_((nextQty / (Number(milk['Milk Kg']) || 1)) * (Number(milk['Total Amount']) || 0));
      nextUnitCost = nextQty > 0 ? roundMoney_(nextLossAmount / nextQty) : 0;
      const nextDmg = sfRoundQty_((Number(milk['Damaged Kg']) || 0) + nextQty);
      const nextRem = sfRoundQty_(Math.max(0, rem - nextQty));
      updateRowFields_('FACTORY_MILK_PURCHASES', milk._rowIndex, {
        'Damaged Kg': nextDmg,
        'Remaining Kg': nextRem,
        'Batch Status': sfMilkBatchStatus_(milk['Used Kg'], nextDmg, nextRem)
      });
    } else {
      const side = existing['Side'];
      const sheetKey = side === 'Sweets' ? 'FACTORY_SWEET_BATCHES' : 'FACTORY_DOI_BATCHES';
      const stockCol = side === 'Sweets' ? 'Factory Stock Kg' : 'Factory Stock Pcs';
      const dmgCol = side === 'Sweets' ? 'Factory Damage Kg' : 'Factory Damage Pcs';
      const batch = findFirstRow_(sheetKey, 'Batch ID', existing['Ref ID']);
      if (!batch || isDeleted_(batch)) throw new Error('Linked factory batch not found.');
      const avail = sfRoundQty_(batch[stockCol]);
      if (nextQty > avail + 1e-6) throw new Error('Only ' + avail + ' ' + existing['Unit'] + ' available in factory batch.');
      nextUnitCost = Number(batch['Unit Cost']) || 0;
      nextLossAmount = roundMoney_(nextQty * nextUnitCost);
      const update = {};
      update[dmgCol] = sfRoundQty_((Number(batch[dmgCol]) || 0) + nextQty);
      update[stockCol] = sfRoundQty_(Math.max(0, avail - nextQty));
      updateRowFields_(sheetKey, batch._rowIndex, update);
    }

    updateRowFields_('DAMAGE_LOGS', existing._rowIndex, {
      'Date': dateStr,
      'Quantity': nextQty,
      'Unit Cost': nextUnitCost,
      'Loss Amount': nextLossAmount,
      'Cost Lots': nextCostLots,
      'Reason': nextReason,
      'Notes': nextNotes
    });

    return ok_({
      damageId: id,
      qty: nextQty,
      unitCost: nextUnitCost,
      lossAmount: nextLossAmount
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
    const existing = findFirstRow_('DAMAGE_LOGS', 'Damage ID', id);
    if (!existing || isDeleted_(existing)) return fail_('Damage log not found or already deleted.');

    const actingUser = requireDeletePermission_(token, 'sweetFactory', existing['Date']);
    const cleanReason = sanitizeInput_(reason) || 'Damage log deleted';
    const now = new Date();

    sfReverseDamageEffects_(existing, actingUser, cleanReason, now);
    markRowDeleted_('DAMAGE_LOGS', existing._rowIndex, actingUser, cleanReason, now);
    logDeletion_('sweetFactory', id, '', cleanReason, actingUser);

    return ok_({ damageId: id, deleted: true });
  } catch (err) {
    logError_('deleteDamageLog', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}
