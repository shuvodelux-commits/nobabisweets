/**
 * SweetFactory.js
 * ---------------------------------------------------------------------
 * Core KISS backend module for Nobabi Sweets (নবাবী সুইটস):
 *   1. Separate Milk Buying:
 *        - Sweets Milk (মিষ্টির দুধ): Mon x 40 = Kg (or direct Kg)
 *        - Doi Milk (দইয়ের দুধ): Mon x 40 = Kg (or direct Kg)
 *      Paid via Cash, Bank, Mobile Banking, or Supplier (Gwala) Due.
 *   2. Separate Factory Production:
 *        - Sweets Side: Milk -> Chhana (ছানা) -> Misti / Sandesh (মিষ্টি / সন্দেশ)
 *        - Doi Side: Evening / Night Karigor entry across 6 pot types:
 *            2 kg Doi, 1 kg Doi, Sara Doi, Bati Doi, Tok Doi, Shahi Doi
 *   3. Factory -> Shop Dispatch:
 *        - Keeps Factory Stock separate from Shop Sellable Stock.
 *        - Dispatching mints real Shop FIFO lots (StockLots.js) so
 *          existing POS (posv2.html / Sales.js) sells immediately.
 *   4. 4-Way Damage Tracking:
 *        - Factory Doi Damage (e.g. 80 kg Doi milk not set = full damage,
 *          or broken/spoiled pots in factory)
 *        - Factory Sweets Damage (curdled milk / Chhana / ruined sweets)
 *        - Shop Sweets Damage (unsold/expired sweets in shop -> FIFO out)
 *        - Shop Doi Damage (unsold/soured/broken Doi in shop -> FIFO out)
 * ---------------------------------------------------------------------
 */

const NOBABI_MON_TO_KG = 40;

const NOBABI_DOI_TYPES = [
  { key: '2 kg Doi', label: '2 kg Doi (২ কেজি দই)', weightFactor: 2.0 },
  { key: '1 kg Doi', label: '1 kg Doi (১ কেজি দই)', weightFactor: 1.0 },
  { key: 'Sara Doi', label: 'Sara Doi (সারা দই)', weightFactor: 1.0 },
  { key: 'Bati Doi', label: 'Bati Doi (বাটি দই)', weightFactor: 0.5 },
  { key: 'Tok Doi', label: 'Tok Doi (টক দই)', weightFactor: 1.0 },
  { key: 'Shahi Doi', label: 'Shahi Doi (শাহী দই)', weightFactor: 1.5 }
];

const NOBABI_DEFAULT_PRODUCTS = [
  // 6 Doi pot types (sold per pot / pcs)
  { name: '2 kg Doi (২ কেজি দই)', category: 'Doi', unit: 'pcs', sellPrice: 600 },
  { name: '1 kg Doi (১ কেজি দই)', category: 'Doi', unit: 'pcs', sellPrice: 320 },
  { name: 'Sara Doi (সারা দই)', category: 'Doi', unit: 'pcs', sellPrice: 280 },
  { name: 'Bati Doi (বাটি দই)', category: 'Doi', unit: 'pcs', sellPrice: 120 },
  { name: 'Tok Doi (টক দই)', category: 'Doi', unit: 'pcs', sellPrice: 240 },
  { name: 'Shahi Doi (শাহী দই)', category: 'Doi', unit: 'pcs', sellPrice: 450 },
  // Starter Sweets (sold per kg)
  { name: 'Rosogolla (রসগোল্লা)', category: 'Sweets', unit: 'kg', sellPrice: 320 },
  { name: 'Chomchom (চমচম)', category: 'Sweets', unit: 'kg', sellPrice: 360 },
  { name: 'Kalojam (কালোজাম)', category: 'Sweets', unit: 'kg', sellPrice: 340 },
  { name: 'Sandesh (সন্দেশ)', category: 'Sweets', unit: 'kg', sellPrice: 520 }
];

function sfNormalizeSide_(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'sweets' || s === 'sweet' || s === 'misti') return 'Sweets';
  if (s === 'doi' || s === 'yogurt') return 'Doi';
  throw new Error('Side must be either "Sweets" or "Doi".');
}

function sfDoiWeightFactor_(doiType, explicitFactor) {
  if (isValidNonNegativeNumber_(explicitFactor) && Number(explicitFactor) > 0) {
    return Number(explicitFactor);
  }
  const clean = String(doiType || '').trim().toLowerCase();
  for (let i = 0; i < NOBABI_DOI_TYPES.length; i++) {
    const t = NOBABI_DOI_TYPES[i];
    if (clean === t.key.toLowerCase() || clean === t.label.toLowerCase() || clean.indexOf(t.key.toLowerCase()) === 0) {
      return t.weightFactor;
    }
  }
  return 1.0;
}

function sfMilkBatchStatus_(usedKg, damagedKg, remainingKg) {
  const rem = sfRoundQty_(remainingKg);
  const used = sfRoundQty_(usedKg);
  const dmg = sfRoundQty_(damagedKg);
  if (rem <= 0.0001) {
    if (used <= 0.0001 && dmg > 0) return 'Full_Damage';
    return 'Completed';
  }
  if (used > 0 || dmg > 0) return 'Partial';
  return 'Open';
}

/**
 * Ensures Sweets / Doi categories and kg / pcs units exist in master tables.
 * Safe to call repeatedly inside setupSystem_().
 */
function seedSweetFactoryMasterData_() {
  const existingCats = {};
  getAllRows_('PRODUCT_CATEGORIES').forEach(function (c) {
    existingCats[String(c['Category Name'] || '').trim().toLowerCase()] = true;
  });
  ['Sweets', 'Doi'].forEach(function (cat) {
    if (!existingCats[cat.toLowerCase()]) {
      appendRow_('PRODUCT_CATEGORIES', {
        'Category ID': generateId_('PRODUCT_CATEGORIES'),
        'Category Name': cat,
        'Status': 'Active',
        'Created At': new Date()
      });
    }
  });

  const existingUnits = {};
  getAllRows_('PRODUCT_UNITS').forEach(function (u) {
    existingUnits[String(u['Unit Name'] || '').trim().toLowerCase()] = true;
  });
  ['kg', 'pcs'].forEach(function (unit) {
    if (!existingUnits[unit.toLowerCase()]) {
      appendRow_('PRODUCT_UNITS', {
        'Unit ID': generateId_('PRODUCT_UNITS'),
        'Unit Name': unit,
        'Status': 'Active',
        'Created At': new Date()
      });
    }
  });
}

/**
 * Google Sheet menu helper: idempotently creates the 6 standard Doi pot types
 * and starter Sweets in PRODUCTS with 0 opening stock so Factory Dispatch and
 * POS can link to them immediately.
 */
function seedSweetFactoryProductsMenu_() {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    seedSweetFactoryMasterData_();
    const existing = {};
    activeRows_('PRODUCTS').forEach(function (p) {
      existing[String(p['Product Name'] || '').trim().toLowerCase()] = true;
    });
    let created = 0;
    const now = new Date();
    NOBABI_DEFAULT_PRODUCTS.forEach(function (item) {
      if (existing[item.name.toLowerCase()]) return;
      appendRow_('PRODUCTS', {
        'Product ID': generateId_('PRODUCTS'),
        'Product Name': item.name,
        'Brand': 'Nobabi Sweets',
        'Category': item.category,
        'Unit': item.unit,
        'Barcode': '',
        'Purchase Price': 0,
        'Selling Price': item.sellPrice,
        'Current Stock': 0,
        'Minimum Stock': 0,
        'Status': 'Active',
        'Created At': now,
        'Updated At': now,
        'Product Type': 'Standard',
        'Bundle Revision': ''
      });
      created++;
    });
    SpreadsheetApp.flush();
    try {
      SpreadsheetApp.getUi().alert(
        'Nobabi Sweets Products',
        created + ' default Sweets & Doi product(s) added with 0 stock.',
        SpreadsheetApp.getUi().ButtonSet.OK
      );
    } catch (e) {}
    return ok_({ created: created });
  } catch (err) {
    logError_('seedSweetFactoryProductsMenu_', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------
// 1. MILK BUYING (Separate Sweets Milk vs. Doi Milk)
// ---------------------------------------------------------------------

/**
 * payload = {
 *   date, backdatedReason, side ('Sweets' | 'Doi'),
 *   monQty (optional, 1 Mon = 40 Kg), milkKg (optional if monQty supplied),
 *   ratePerKg, totalAmount (optional override),
 *   paidAmount, paymentMethod ('Cash'|'Bank'|'Mobile Banking'|''), bankAccountId,
 *   supplierId (required if dueAmount > 0, optional otherwise), notes
 * }
 */
function recordFactoryMilkPurchase(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actingUser = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};

    const side = sfNormalizeSide_(payload.side);
    const txDate = resolveTransactionDate_(token, 'sweetFactory', payload.date, payload.backdatedReason, 'Milk Purchase');
    const dateStr = txDate.dateStr;

    const rawMon = payload.monQty !== undefined && payload.monQty !== '' ? Number(payload.monQty) : 0;
    const rawKg = payload.milkKg !== undefined && payload.milkKg !== '' ? Number(payload.milkKg) : 0;
    let milkKg = 0;
    let monQty = 0;
    if (rawKg > 0) {
      milkKg = sfRoundQty_(rawKg);
      monQty = rawMon > 0 ? sfRoundQty_(rawMon) : sfRoundQty_(milkKg / NOBABI_MON_TO_KG);
    } else if (rawMon > 0) {
      monQty = sfRoundQty_(rawMon);
      milkKg = sfRoundQty_(monQty * NOBABI_MON_TO_KG);
    }
    if (!isFinite(milkKg) || milkKg <= 0) {
      return fail_('Enter a valid milk quantity in Mon (×40 = Kg) or Kg.');
    }

    const ratePerKg = isValidNonNegativeNumber_(payload.ratePerKg) ? Number(payload.ratePerKg) : 0;
    const explicitTotal = payload.totalAmount !== undefined && payload.totalAmount !== '' && isValidNonNegativeNumber_(payload.totalAmount)
      ? roundMoney_(Number(payload.totalAmount))
      : null;
    const totalAmount = explicitTotal !== null ? explicitTotal : roundMoney_(milkKg * ratePerKg);
    const effectiveRate = milkKg > 0 ? (totalAmount / milkKg) : ratePerKg;

    let paidAmount = isValidNonNegativeNumber_(payload.paidAmount) ? roundMoney_(Number(payload.paidAmount)) : 0;
    if (paidAmount > totalAmount) paidAmount = totalAmount;
    const dueAmount = roundMoney_(Math.max(0, totalAmount - paidAmount));
    const paymentStatus = dueAmount <= 0.004 ? 'Paid' : (paidAmount > 0 ? 'Partial' : 'Due');

    if (paidAmount > 0) {
      requireActiveCashSession_();
    }

    const paymentMethod = paidAmount > 0 ? (sanitizeInput_(payload.paymentMethod) || 'Cash') : '';
    if (paidAmount > 0 && ['Cash', 'Bank', 'Mobile Banking'].indexOf(paymentMethod) === -1) {
      return fail_('Choose Cash, Bank, or Mobile Banking for paid milk purchases.');
    }
    const resolvedBank = paidAmount > 0 ? resolveBankAccount_(paymentMethod, payload.bankAccountId) : { id: '', name: '' };

    const supplierId = sanitizeInput_(payload.supplierId);
    let supplierRow = null;
    if (supplierId) {
      supplierRow = activeRows_('SUPPLIERS').filter(function (s) { return s['Supplier ID'] === supplierId; })[0];
      if (!supplierRow || supplierRow['Status'] === 'Inactive') {
        return fail_('Selected milk supplier (Gwala) was not found or is inactive.');
      }
    }
    if (dueAmount > 0.004 && !supplierRow) {
      return fail_('Select a milk supplier (Gwala) when buying milk on Due.');
    }

    const milkId = generateId_('FACTORY_MILK_PURCHASES');
    const now = new Date();
    const supplierName = supplierRow ? supplierRow['Supplier Name'] : (sanitizeInput_(payload.supplierName) || 'Cash Milk Purchase');
    const notes = sanitizeInput_(payload.notes);

    appendRow_('FACTORY_MILK_PURCHASES', {
      'Milk Purchase ID': milkId,
      'Date': dateStr,
      'Side': side,
      'Supplier ID': supplierRow ? supplierRow['Supplier ID'] : '',
      'Supplier Name': supplierName,
      'Mon Qty': monQty,
      'Milk Kg': milkKg,
      'Rate Per Kg': roundMoney_(effectiveRate),
      'Total Amount': totalAmount,
      'Paid Amount': paidAmount,
      'Due Amount': dueAmount,
      'Payment Status': paymentStatus,
      'Payment Method': paymentMethod,
      'Bank Account ID': resolvedBank.id,
      'Bank Account Name': resolvedBank.name,
      'Used Kg': 0,
      'Damaged Kg': 0,
      'Remaining Kg': milkKg,
      'Batch Status': 'Open',
      'Notes': notes,
      'Created By': actorName_(actingUser),
      'Created At': now,
      'Is Backdated': txDate.isBackdated,
      'Backdated Days': txDate.backdatedDays,
      'Backdated Reason': txDate.reason
    });

    if (paidAmount > 0) {
      const desc = side + ' Milk Purchase (' + milkKg + ' kg) — ' + supplierName;
      if (paymentMethod === 'Cash') {
        addCashBookEntry_({
          Type: 'Factory Milk Purchase',
          Reference: milkId,
          Description: desc,
          Debit: paidAmount,
          Credit: '',
          PaymentMethod: 'Cash',
          Date: dateStr
        });
      } else if (isBankLikePaymentMethod_(paymentMethod)) {
        addBankBookEntry_(resolvedBank.id, {
          Type: 'Factory Milk Purchase',
          Reference: milkId,
          Description: desc,
          Debit: paidAmount,
          Credit: '',
          Date: dateStr,
          CreatedBy: actorName_(actingUser)
        });
      }
    }

    if (dueAmount > 0.004 && supplierRow) {
      const newDue = roundMoney_((Number(supplierRow['Current Due']) || 0) + dueAmount);
      updateRowFields_('SUPPLIERS', supplierRow._rowIndex, { 'Current Due': newDue });
      appendRow_('SUPPLIER_LEDGER', {
        'Ledger ID': generateId_('SUPPLIER_LEDGER'),
        'Date': dateStr,
        'Supplier ID': supplierRow['Supplier ID'],
        'Supplier Name': supplierRow['Supplier Name'],
        'Type': 'Factory Milk Purchase',
        'Reference': milkId,
        'Debit': dueAmount,
        'Credit': '',
        'Balance': newDue,
        'Notes': side + ' milk ' + milkKg + ' kg' + (notes ? ' — ' + notes : ''),
        'Payment Method': paymentMethod,
        'Is Backdated': txDate.isBackdated,
        'Backdated Days': txDate.backdatedDays,
        'Backdated Reason': txDate.reason,
        'Created By': actorName_(actingUser),
        'Created At': now
      });
    }

    return ok_({
      milkPurchaseId: milkId,
      side: side,
      monQty: monQty,
      milkKg: milkKg,
      totalAmount: totalAmount,
      paidAmount: paidAmount,
      dueAmount: dueAmount
    });
  } catch (err) {
    logError_('recordFactoryMilkPurchase', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------
// 2. SWEETS PRODUCTION (Milk -> Chhana -> Misti / Sandesh)
// ---------------------------------------------------------------------

/**
 * payload = {
 *   date, milkPurchaseId (optional if zero-milk batch, recommended),
 *   milkUsedKg (defaults to milk purchase Remaining Kg),
 *   chhanaKg, productId, madeKg, karigorName, notes
 * }
 */
function recordSweetProductionBatch(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actingUser = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};

    const txDate = resolveTransactionDate_(token, 'sweetFactory', payload.date, payload.backdatedReason, 'Sweets Production');
    const dateStr = txDate.dateStr;

    const productId = sanitizeInput_(payload.productId);
    const product = productId ? findFirstRow_('PRODUCTS', 'Product ID', productId) : null;
    if (!product || isDeleted_(product)) {
      return fail_('Select an active Sweet / Sandesh product.');
    }

    const madeKg = sfRoundQty_(payload.madeKg);
    if (madeKg <= 0) return fail_('Enter a valid Misti / Sandesh quantity made (Kg).');
    const chhanaKg = isValidNonNegativeNumber_(payload.chhanaKg) ? sfRoundQty_(payload.chhanaKg) : 0;

    let milkPurchase = null;
    let milkUsedKg = 0;
    let milkCost = 0;
    const milkPurchaseId = sanitizeInput_(payload.milkPurchaseId);
    if (milkPurchaseId) {
      milkPurchase = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (!milkPurchase || isDeleted_(milkPurchase)) return fail_('Sweets milk purchase not found.');
      if (milkPurchase['Side'] !== 'Sweets') {
        return fail_('Milk purchase ' + milkPurchaseId + ' belongs to the Doi side, not Sweets.');
      }
      const remKg = sfRoundQty_(milkPurchase['Remaining Kg']);
      milkUsedKg = (payload.milkUsedKg !== undefined && payload.milkUsedKg !== '')
        ? sfRoundQty_(payload.milkUsedKg)
        : remKg;
      if (milkUsedKg <= 0) return fail_('Milk used (Kg) must be greater than zero.');
      if (milkUsedKg > remKg + 1e-6) {
        return fail_('Only ' + remKg + ' kg remains in Sweets milk purchase ' + milkPurchaseId + '.');
      }
      milkCost = sfComputeMilkSliceCost_(milkPurchase, milkUsedKg);
    } else if (isValidNonNegativeNumber_(payload.milkCost)) {
      milkCost = roundMoney_(Number(payload.milkCost));
      milkUsedKg = isValidNonNegativeNumber_(payload.milkUsedKg) ? sfRoundQty_(payload.milkUsedKg) : 0;
    }

    const unitCost = madeKg > 0 ? roundMoney_(milkCost / madeKg) : 0;
    const batchId = generateId_('FACTORY_SWEET_BATCHES');
    const now = new Date();

    if (milkPurchase) {
      const nextUsed = sfRoundQty_((Number(milkPurchase['Used Kg']) || 0) + milkUsedKg);
      const nextRem = sfRoundQty_((Number(milkPurchase['Remaining Kg']) || 0) - milkUsedKg);
      const dmgKg = sfRoundQty_(milkPurchase['Damaged Kg']);
      updateRowFields_('FACTORY_MILK_PURCHASES', milkPurchase._rowIndex, {
        'Used Kg': nextUsed,
        'Remaining Kg': Math.max(0, nextRem),
        'Batch Status': sfMilkBatchStatus_(nextUsed, dmgKg, nextRem)
      });
    }

    appendRow_('FACTORY_SWEET_BATCHES', {
      'Batch ID': batchId,
      'Date': dateStr,
      'Milk Purchase ID': milkPurchaseId,
      'Milk Used Kg': milkUsedKg,
      'Milk Cost': milkCost,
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
      'Created By': actorName_(actingUser),
      'Created At': now
    });

    return ok_({
      batchId: batchId,
      milkPurchaseId: milkPurchaseId,
      milkUsedKg: milkUsedKg,
      milkCost: milkCost,
      chhanaKg: chhanaKg,
      madeKg: madeKg,
      unitCost: unitCost
    });
  } catch (err) {
    logError_('recordSweetProductionBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------
// 3. DOI PRODUCTION (Evening / Night Karigor Multi-Pot Entry)
// ---------------------------------------------------------------------

/**
 * Supports either single-pot payload ({ productId, doiType, potsMade })
 * OR multi-pot evening/night Karigor batch ({ items: [{ productId, doiType, potsMade, weightFactor }, ...] })
 * drawing from ONE Doi Milk Purchase (e.g. 4 Mon = 160 kg).
 */
function recordDoiProductionBatch(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actingUser = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};

    const txDate = resolveTransactionDate_(token, 'sweetFactory', payload.date, payload.backdatedReason, 'Doi Production');
    const dateStr = txDate.dateStr;
    const shift = sanitizeInput_(payload.shift) || 'Evening';
    const karigorName = sanitizeInput_(payload.karigorName);
    const notes = sanitizeInput_(payload.notes);

    const rawItems = Array.isArray(payload.items) && payload.items.length
      ? payload.items
      : [{ productId: payload.productId, doiType: payload.doiType, potsMade: payload.potsMade, weightFactor: payload.weightFactor }];

    const productsById = {};
    activeRows_('PRODUCTS').forEach(function (p) { productsById[p['Product ID']] = p; });

    const validatedLines = [];
    let totalWeightUnits = 0;
    rawItems.forEach(function (item, idx) {
      const pots = sfRoundQty_(item && item.potsMade);
      if (pots <= 0) return;
      const pid = sanitizeInput_(item.productId);
      const prod = pid ? productsById[pid] : null;
      if (!prod) throw new Error('Line ' + (idx + 1) + ': select an active Doi product.');
      const doiType = sanitizeInput_(item.doiType) || prod['Product Name'];
      const factor = sfDoiWeightFactor_(doiType, item.weightFactor);
      const lineWeight = pots * factor;
      totalWeightUnits += lineWeight;
      validatedLines.push({
        productId: prod['Product ID'],
        productName: prod['Product Name'],
        doiType: doiType,
        potsMade: pots,
        lineWeight: lineWeight
      });
    });

    if (!validatedLines.length) {
      return fail_('Enter at least one Doi pot count greater than zero.');
    }

    const milkPurchaseId = sanitizeInput_(payload.milkPurchaseId);
    let milkPurchase = null;
    let totalMilkUsedKg = 0;
    let totalMilkCost = 0;
    if (milkPurchaseId) {
      milkPurchase = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (!milkPurchase || isDeleted_(milkPurchase)) return fail_('Doi milk purchase not found.');
      if (milkPurchase['Side'] !== 'Doi') {
        return fail_('Milk purchase ' + milkPurchaseId + ' belongs to the Sweets side, not Doi.');
      }
      const remKg = sfRoundQty_(milkPurchase['Remaining Kg']);
      totalMilkUsedKg = (payload.milkUsedKg !== undefined && payload.milkUsedKg !== '')
        ? sfRoundQty_(payload.milkUsedKg)
        : remKg;
      if (totalMilkUsedKg <= 0) return fail_('Doi milk used (Kg) must be greater than zero.');
      if (totalMilkUsedKg > remKg + 1e-6) {
        return fail_('Only ' + remKg + ' kg remains in Doi milk purchase ' + milkPurchaseId + '.');
      }
      totalMilkCost = sfComputeMilkSliceCost_(milkPurchase, totalMilkUsedKg);
    } else if (isValidNonNegativeNumber_(payload.milkCost)) {
      totalMilkCost = roundMoney_(Number(payload.milkCost));
      totalMilkUsedKg = isValidNonNegativeNumber_(payload.milkUsedKg) ? sfRoundQty_(payload.milkUsedKg) : 0;
    }

    if (milkPurchase) {
      const nextUsed = sfRoundQty_((Number(milkPurchase['Used Kg']) || 0) + totalMilkUsedKg);
      const nextRem = sfRoundQty_((Number(milkPurchase['Remaining Kg']) || 0) - totalMilkUsedKg);
      const dmgKg = sfRoundQty_(milkPurchase['Damaged Kg']);
      updateRowFields_('FACTORY_MILK_PURCHASES', milkPurchase._rowIndex, {
        'Used Kg': nextUsed,
        'Remaining Kg': Math.max(0, nextRem),
        'Batch Status': sfMilkBatchStatus_(nextUsed, dmgKg, nextRem)
      });
    }

    const now = new Date();
    const createdBatchIds = [];
    let allocatedMilkKg = 0;
    let allocatedMilkCost = 0;

    validatedLines.forEach(function (line, idx) {
      const isLast = idx === validatedLines.length - 1;
      const ratio = totalWeightUnits > 0 ? (line.lineWeight / totalWeightUnits) : (1 / validatedLines.length);
      const lineMilkKg = isLast
        ? sfRoundQty_(Math.max(0, totalMilkUsedKg - allocatedMilkKg))
        : sfRoundQty_(totalMilkUsedKg * ratio);
      const lineMilkCost = isLast
        ? roundMoney_(Math.max(0, totalMilkCost - allocatedMilkCost))
        : roundMoney_(totalMilkCost * ratio);
      allocatedMilkKg = sfRoundQty_(allocatedMilkKg + lineMilkKg);
      allocatedMilkCost = roundMoney_(allocatedMilkCost + lineMilkCost);

      const unitCost = line.potsMade > 0 ? roundMoney_(lineMilkCost / line.potsMade) : 0;
      const batchId = generateId_('FACTORY_DOI_BATCHES');
      createdBatchIds.push(batchId);

      appendRow_('FACTORY_DOI_BATCHES', {
        'Batch ID': batchId,
        'Date': dateStr,
        'Shift': shift,
        'Milk Purchase ID': milkPurchaseId,
        'Milk Used Kg': lineMilkKg,
        'Milk Cost': lineMilkCost,
        'Product ID': line.productId,
        'Doi Type': line.doiType,
        'Pots Made': line.potsMade,
        'Factory Damage Pcs': 0,
        'Dispatched Pcs': 0,
        'Factory Stock Pcs': line.potsMade,
        'Unit Cost': unitCost,
        'Karigor Name': karigorName,
        'Notes': notes,
        'Created By': actorName_(actingUser),
        'Created At': now
      });
    });

    return ok_({
      batchIds: createdBatchIds,
      milkPurchaseId: milkPurchaseId,
      milkUsedKg: totalMilkUsedKg,
      milkCost: totalMilkCost,
      lineCount: validatedLines.length
    });
  } catch (err) {
    logError_('recordDoiProductionBatch', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Exact cost of taking `takeKg` from a milk purchase. When taking the entire
 * remaining milk, absorbs the exact unallocated balance so rounding pennies
 * never leak out of Factory Inventory.
 */
function sfComputeMilkSliceCost_(milkPurchase, takeKg) {
  const totalKg = sfRoundQty_(milkPurchase['Milk Kg']);
  const totalAmt = roundMoney_(Number(milkPurchase['Total Amount']) || 0);
  const remKg = sfRoundQty_(milkPurchase['Remaining Kg']);
  if (totalKg <= 0 || totalAmt <= 0) return 0;

  if (Math.abs(sfRoundQty_(takeKg) - remKg) < 0.0001) {
    const milkId = String(milkPurchase['Milk Purchase ID'] || '');
    let alreadyBooked = 0;
    activeRows_('FACTORY_SWEET_BATCHES').forEach(function (b) {
      if (String(b['Milk Purchase ID'] || '') === milkId) alreadyBooked = roundMoney_(alreadyBooked + (Number(b['Milk Cost']) || 0));
    });
    activeRows_('FACTORY_DOI_BATCHES').forEach(function (b) {
      if (String(b['Milk Purchase ID'] || '') === milkId) alreadyBooked = roundMoney_(alreadyBooked + (Number(b['Milk Cost']) || 0));
    });
    activeRows_('DAMAGE_LOGS').forEach(function (d) {
      if (d['Damage Stage'] === 'Raw_Milk_Failed' && String(d['Ref ID'] || '') === milkId) {
        alreadyBooked = roundMoney_(alreadyBooked + (Number(d['Loss Amount']) || 0));
      }
    });
    return roundMoney_(Math.max(0, totalAmt - alreadyBooked));
  }

  return roundMoney_((sfRoundQty_(takeKg) / totalKg) * totalAmt);
}

// ---------------------------------------------------------------------
// 4. FACTORY -> SHOP DISPATCH (Ready for Shop POS Sales)
// ---------------------------------------------------------------------

/**
 * payload = { date, side ('Sweets'|'Doi'), batchId, qty, sellPrice (optional), notes }
 */
function dispatchFactoryToShop(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actingUser = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};

    const side = sfNormalizeSide_(payload.side);
    const txDate = resolveTransactionDate_(token, 'sweetFactory', payload.date, payload.backdatedReason, 'Factory Dispatch');
    const dateStr = txDate.dateStr;
    const batchId = sanitizeInput_(payload.batchId);
    const qty = sfRoundQty_(payload.qty);
    if (!batchId) return fail_('Select a factory batch to dispatch.');
    if (qty <= 0) return fail_('Enter a dispatch quantity greater than zero.');

    const sheetKey = side === 'Sweets' ? 'FACTORY_SWEET_BATCHES' : 'FACTORY_DOI_BATCHES';
    const stockCol = side === 'Sweets' ? 'Factory Stock Kg' : 'Factory Stock Pcs';
    const dispCol = side === 'Sweets' ? 'Dispatched Kg' : 'Dispatched Pcs';
    const nameCol = side === 'Sweets' ? 'Sweet Name' : 'Doi Type';
    const unit = side === 'Sweets' ? 'kg' : 'pcs';

    const batch = findFirstRow_(sheetKey, 'Batch ID', batchId);
    if (!batch || isDeleted_(batch)) return fail_('Factory batch not found.');

    const avail = sfRoundQty_(batch[stockCol]);
    if (qty > avail + 1e-6) {
      return fail_('Only ' + avail + ' ' + unit + ' available in Factory Stock for batch ' + batchId + '.');
    }

    const productId = String(batch['Product ID'] || '');
    const itemName = String(batch[nameCol] || '');
    const unitCost = Number(batch['Unit Cost']) || 0;
    const totalCost = roundMoney_(qty * unitCost);
    const dispatchId = generateId_('FACTORY_DISPATCHES');
    const now = new Date();

    const lotResult = addFactoryDispatchLot_(
      productId,
      itemName,
      dispatchId,
      dateStr,
      unitCost,
      qty,
      payload.sellPrice
    );

    const nextDispatched = sfRoundQty_((Number(batch[dispCol]) || 0) + qty);
    const nextFactoryStock = sfRoundQty_(Math.max(0, avail - qty));
    const batchUpdate = {};
    batchUpdate[dispCol] = nextDispatched;
    batchUpdate[stockCol] = nextFactoryStock;
    updateRowFields_(sheetKey, batch._rowIndex, batchUpdate);

    appendRow_('FACTORY_DISPATCHES', {
      'Dispatch ID': dispatchId,
      'Date': dateStr,
      'Side': side,
      'Batch ID': batchId,
      'Product ID': productId,
      'Item Name': itemName,
      'Quantity': qty,
      'Unit': unit,
      'Unit Cost': unitCost,
      'Total Cost': totalCost,
      'Stock Lot ID': lotResult.lotId,
      'Notes': sanitizeInput_(payload.notes),
      'Created By': actorName_(actingUser),
      'Created At': now
    });

    return ok_({
      dispatchId: dispatchId,
      side: side,
      batchId: batchId,
      productId: productId,
      qty: qty,
      unit: unit,
      unitCost: unitCost,
      totalCost: totalCost,
      stockLotId: lotResult.lotId,
      shopNewStock: lotResult.newStock,
      factoryStockRemaining: nextFactoryStock
    });
  } catch (err) {
    logError_('dispatchFactoryToShop', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------
// 5. 4-WAY DAMAGE ENGINE (Factory Sweets/Doi + Shop Sweets/Doi)
// ---------------------------------------------------------------------

/**
 * Records Factory Damage:
 *   - stage = 'Raw_Milk_Failed' (e.g. 80 kg Doi milk bought, Doi not set ->
 *     100% milk cost loss; or Sweets milk curdled/spoiled)
 *   - stage = 'Chhana_Failed' or 'Factory_Finished' (finished Sweets kg or
 *     Doi pots ruined/broken in the factory before dispatch)
 */
function recordFactoryDamage(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actingUser = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};

    const txDate = resolveTransactionDate_(token, 'sweetFactory', payload.date, payload.backdatedReason, 'Factory Damage');
    const dateStr = txDate.dateStr;
    const stage = sanitizeInput_(payload.damageStage) || 'Raw_Milk_Failed';
    const reason = sanitizeInput_(payload.reason) || (stage === 'Raw_Milk_Failed' ? 'Milk / Doi failed to set' : 'Factory production damage');
    const notes = sanitizeInput_(payload.notes);
    const now = new Date();
    const damageId = generateId_('DAMAGE_LOGS');

    if (stage === 'Raw_Milk_Failed') {
      const milkPurchaseId = sanitizeInput_(payload.milkPurchaseId || payload.refId);
      if (!milkPurchaseId) return fail_('Select the Milk Purchase that was damaged.');
      const milk = findFirstRow_('FACTORY_MILK_PURCHASES', 'Milk Purchase ID', milkPurchaseId);
      if (!milk || isDeleted_(milk)) return fail_('Milk purchase not found.');

      const remKg = sfRoundQty_(milk['Remaining Kg']);
      if (remKg <= 0) return fail_('No remaining milk left in ' + milkPurchaseId + ' to mark damaged.');

      const qty = (payload.qty !== undefined && payload.qty !== '')
        ? sfRoundQty_(payload.qty)
        : remKg; // default: full remaining batch failed (e.g. entire 80 kg Doi milk did not set)
      if (qty <= 0 || qty > remKg + 1e-6) {
        return fail_('Damage quantity must be between 0 and ' + remKg + ' kg.');
      }

      const lossAmount = sfComputeMilkSliceCost_(milk, qty);
      const unitCost = qty > 0 ? roundMoney_(lossAmount / qty) : 0;
      const nextDamaged = sfRoundQty_((Number(milk['Damaged Kg']) || 0) + qty);
      const nextRem = sfRoundQty_(Math.max(0, remKg - qty));
      const usedKg = sfRoundQty_(milk['Used Kg']);

      updateRowFields_('FACTORY_MILK_PURCHASES', milk._rowIndex, {
        'Damaged Kg': nextDamaged,
        'Remaining Kg': nextRem,
        'Batch Status': sfMilkBatchStatus_(usedKg, nextDamaged, nextRem)
      });

      appendRow_('DAMAGE_LOGS', {
        'Damage ID': damageId,
        'Date': dateStr,
        'Location': 'Factory',
        'Side': milk['Side'],
        'Damage Stage': 'Raw_Milk_Failed',
        'Ref ID': milkPurchaseId,
        'Product ID': '',
        'Item Name': milk['Side'] + ' Raw Milk (' + milkPurchaseId + ')',
        'Quantity': qty,
        'Unit': 'kg',
        'Unit Cost': unitCost,
        'Loss Amount': lossAmount,
        'Cost Lots': '',
        'Reason': reason,
        'Notes': notes,
        'Created By': actorName_(actingUser),
        'Created At': now
      });

      return ok_({
        damageId: damageId,
        location: 'Factory',
        side: milk['Side'],
        damageStage: 'Raw_Milk_Failed',
        qty: qty,
        unit: 'kg',
        lossAmount: lossAmount
      });
    }

    // Finished Factory Sweets / Doi or Chhana batch damage
    const side = sfNormalizeSide_(payload.side);
    const batchId = sanitizeInput_(payload.batchId || payload.refId);
    if (!batchId) return fail_('Select the Factory batch that was damaged.');

    const sheetKey = side === 'Sweets' ? 'FACTORY_SWEET_BATCHES' : 'FACTORY_DOI_BATCHES';
    const stockCol = side === 'Sweets' ? 'Factory Stock Kg' : 'Factory Stock Pcs';
    const dmgCol = side === 'Sweets' ? 'Factory Damage Kg' : 'Factory Damage Pcs';
    const nameCol = side === 'Sweets' ? 'Sweet Name' : 'Doi Type';
    const unit = side === 'Sweets' ? 'kg' : 'pcs';

    const batch = findFirstRow_(sheetKey, 'Batch ID', batchId);
    if (!batch || isDeleted_(batch)) return fail_('Factory batch not found.');

    const avail = sfRoundQty_(batch[stockCol]);
    const qty = (payload.qty !== undefined && payload.qty !== '') ? sfRoundQty_(payload.qty) : avail;
    if (qty <= 0 || qty > avail + 1e-6) {
      return fail_('Factory damage quantity must be between 0 and ' + avail + ' ' + unit + '.');
    }

    const unitCost = Number(batch['Unit Cost']) || 0;
    const lossAmount = roundMoney_(qty * unitCost);
    const nextDmg = sfRoundQty_((Number(batch[dmgCol]) || 0) + qty);
    const nextStock = sfRoundQty_(Math.max(0, avail - qty));
    const batchUpdate = {};
    batchUpdate[dmgCol] = nextDmg;
    batchUpdate[stockCol] = nextStock;
    updateRowFields_(sheetKey, batch._rowIndex, batchUpdate);

    appendRow_('DAMAGE_LOGS', {
      'Damage ID': damageId,
      'Date': dateStr,
      'Location': 'Factory',
      'Side': side,
      'Damage Stage': stage === 'Chhana_Failed' ? 'Chhana_Failed' : 'Factory_Finished',
      'Ref ID': batchId,
      'Product ID': batch['Product ID'] || '',
      'Item Name': batch[nameCol] || '',
      'Quantity': qty,
      'Unit': unit,
      'Unit Cost': unitCost,
      'Loss Amount': lossAmount,
      'Cost Lots': '',
      'Reason': reason,
      'Notes': notes,
      'Created By': actorName_(actingUser),
      'Created At': now
    });

    return ok_({
      damageId: damageId,
      location: 'Factory',
      side: side,
      damageStage: stage === 'Chhana_Failed' ? 'Chhana_Failed' : 'Factory_Finished',
      qty: qty,
      unit: unit,
      lossAmount: lossAmount
    });
  } catch (err) {
    logError_('recordFactoryDamage', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Records Shop Damage (unsold/expired Sweets kg or unsold/soured/broken Doi pcs).
 * Consumes exact Shop FIFO lots via consumeLotsForShopDamage_() and logs exact loss.
 */
function recordShopDamage(token, payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    const actingUser = requirePermission_(token, 'sweetFactory', 'add');
    payload = payload || {};

    const side = sfNormalizeSide_(payload.side);
    const txDate = resolveTransactionDate_(token, 'sweetFactory', payload.date, payload.backdatedReason, 'Shop Damage');
    const dateStr = txDate.dateStr;
    const productId = sanitizeInput_(payload.productId);
    const qty = sfRoundQty_(payload.qty);
    if (!productId) return fail_('Select the damaged Shop product.');
    if (qty <= 0) return fail_('Enter a valid damaged quantity greater than zero.');

    const reason = sanitizeInput_(payload.reason) || 'Unsold / expired in shop';
    const notes = sanitizeInput_(payload.notes);
    const damageId = generateId_('DAMAGE_LOGS');
    const now = new Date();

    const fifoResult = consumeLotsForShopDamage_(productId, qty, damageId, dateStr, reason);
    const unit = fifoResult.product['Unit'] || (side === 'Sweets' ? 'kg' : 'pcs');

    appendRow_('DAMAGE_LOGS', {
      'Damage ID': damageId,
      'Date': dateStr,
      'Location': 'Shop',
      'Side': side,
      'Damage Stage': 'Shop_Unsold',
      'Ref ID': productId,
      'Product ID': productId,
      'Item Name': fifoResult.product['Product Name'],
      'Quantity': qty,
      'Unit': unit,
      'Unit Cost': fifoResult.avgUnitCost,
      'Loss Amount': fifoResult.totalCost,
      'Cost Lots': fifoResult.costLotsText,
      'Reason': reason,
      'Notes': notes,
      'Created By': actorName_(actingUser),
      'Created At': now
    });

    return ok_({
      damageId: damageId,
      location: 'Shop',
      side: side,
      productId: productId,
      qty: qty,
      unit: unit,
      unitCost: fifoResult.avgUnitCost,
      lossAmount: fifoResult.totalCost,
      shopNewStock: fifoResult.newStock
    });
  } catch (err) {
    logError_('recordShopDamage', err);
    return fail_(err.message);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------
// 6. ANALYTICS, VALUATION & BOOTSTRAP
// ---------------------------------------------------------------------

/**
 * Exact asset valuation currently sitting inside the Factory (not yet
 * dispatched to Shop and not yet damaged). Ready for Balance Sheet integration.
 */
function getFactoryInventoryValuation_() {
  const milks = activeRows_('FACTORY_MILK_PURCHASES');
  const sweets = activeRows_('FACTORY_SWEET_BATCHES');
  const dois = activeRows_('FACTORY_DOI_BATCHES');
  const damages = activeRows_('DAMAGE_LOGS');

  const allocatedByMilk = {};
  sweets.forEach(function (b) {
    const mid = String(b['Milk Purchase ID'] || '');
    if (mid) allocatedByMilk[mid] = roundMoney_((allocatedByMilk[mid] || 0) + (Number(b['Milk Cost']) || 0));
  });
  dois.forEach(function (b) {
    const mid = String(b['Milk Purchase ID'] || '');
    if (mid) allocatedByMilk[mid] = roundMoney_((allocatedByMilk[mid] || 0) + (Number(b['Milk Cost']) || 0));
  });
  damages.forEach(function (d) {
    if (d['Damage Stage'] === 'Raw_Milk_Failed') {
      const mid = String(d['Ref ID'] || '');
      if (mid) allocatedByMilk[mid] = roundMoney_((allocatedByMilk[mid] || 0) + (Number(d['Loss Amount']) || 0));
    }
  });

  let rawMilkValue = 0;
  milks.forEach(function (m) {
    if (sfRoundQty_(m['Remaining Kg']) <= 0) return;
    const remVal = roundMoney_(Math.max(0, (Number(m['Total Amount']) || 0) - (allocatedByMilk[m['Milk Purchase ID']] || 0)));
    rawMilkValue = roundMoney_(rawMilkValue + remVal);
  });

  let factorySweetsValue = 0;
  sweets.forEach(function (b) {
    const stock = sfRoundQty_(b['Factory Stock Kg']);
    if (stock <= 0) return;
    factorySweetsValue = roundMoney_(factorySweetsValue + stock * (Number(b['Unit Cost']) || 0));
  });

  let factoryDoiValue = 0;
  dois.forEach(function (b) {
    const stock = sfRoundQty_(b['Factory Stock Pcs']);
    if (stock <= 0) return;
    factoryDoiValue = roundMoney_(factoryDoiValue + stock * (Number(b['Unit Cost']) || 0));
  });

  return {
    rawMilkValue: rawMilkValue,
    factorySweetsValue: factorySweetsValue,
    factoryDoiValue: factoryDoiValue,
    totalFactoryInventory: roundMoney_(rawMilkValue + factorySweetsValue + factoryDoiValue)
  };
}

/**
 * Damage loss summary for Profit & Loss and Dashboard reporting.
 */
function getSweetFactoryDamageSummary_(range) {
  let factorySweetsDamage = 0;
  let factoryDoiDamage = 0;
  let shopSweetsDamage = 0;
  let shopDoiDamage = 0;

  activeRows_('DAMAGE_LOGS').forEach(function (d) {
    if (range && typeof inRange_ === 'function' && !inRange_(safeDateOnly_(d['Date']), range)) return;
    const loss = roundMoney_(Number(d['Loss Amount']) || 0);
    if (d['Location'] === 'Factory') {
      if (d['Side'] === 'Doi') factoryDoiDamage = roundMoney_(factoryDoiDamage + loss);
      else factorySweetsDamage = roundMoney_(factorySweetsDamage + loss);
    } else {
      if (d['Side'] === 'Doi') shopDoiDamage = roundMoney_(shopDoiDamage + loss);
      else shopSweetsDamage = roundMoney_(shopSweetsDamage + loss);
    }
  });

  const totalFactoryDamage = roundMoney_(factorySweetsDamage + factoryDoiDamage);
  const totalShopDamage = roundMoney_(shopSweetsDamage + shopDoiDamage);
  return {
    factorySweetsDamage: factorySweetsDamage,
    factoryDoiDamage: factoryDoiDamage,
    shopSweetsDamage: shopSweetsDamage,
    shopDoiDamage: shopDoiDamage,
    totalFactoryDamage: totalFactoryDamage,
    totalShopDamage: totalShopDamage,
    totalDamageLoss: roundMoney_(totalFactoryDamage + totalShopDamage)
  };
}

/**
 * Complete read bootstrap for the Sweet Factory & Damage UI screen.
 */
function getSweetFactoryBootstrap(token) {
  try {
    requirePermission_(token, 'sweetFactory', 'view');

    const milks = activeRows_('FACTORY_MILK_PURCHASES').reverse();
    const sweetBatches = activeRows_('FACTORY_SWEET_BATCHES').reverse();
    const doiBatches = activeRows_('FACTORY_DOI_BATCHES').reverse();
    const dispatches = activeRows_('FACTORY_DISPATCHES').reverse();
    const damages = activeRows_('DAMAGE_LOGS').reverse();

    const products = activeRows_('PRODUCTS').filter(function (p) {
      return p['Status'] !== 'Inactive' && bundleProductType_(p) !== 'Bundle';
    });
    const suppliers = activeRows_('SUPPLIERS').filter(function (s) {
      return s['Status'] !== 'Inactive';
    });
    const bankAccounts = getActiveBankAccountsForUI_();
    const settings = getSettingsMap_();

    let sweetMilkKg = 0, sweetMilkAmount = 0, sweetMilkRemainingKg = 0;
    let doiMilkKg = 0, doiMilkAmount = 0, doiMilkRemainingKg = 0;
    milks.forEach(function (m) {
      if (m['Side'] === 'Doi') {
        doiMilkKg = sfRoundQty_(doiMilkKg + (Number(m['Milk Kg']) || 0));
        doiMilkAmount = roundMoney_(doiMilkAmount + (Number(m['Total Amount']) || 0));
        doiMilkRemainingKg = sfRoundQty_(doiMilkRemainingKg + (Number(m['Remaining Kg']) || 0));
      } else {
        sweetMilkKg = sfRoundQty_(sweetMilkKg + (Number(m['Milk Kg']) || 0));
        sweetMilkAmount = roundMoney_(sweetMilkAmount + (Number(m['Total Amount']) || 0));
        sweetMilkRemainingKg = sfRoundQty_(sweetMilkRemainingKg + (Number(m['Remaining Kg']) || 0));
      }
    });

    let sweetChhanaKg = 0, sweetMadeKg = 0, sweetFactoryStockKg = 0, sweetDispatchedKg = 0;
    sweetBatches.forEach(function (b) {
      sweetChhanaKg = sfRoundQty_(sweetChhanaKg + (Number(b['Chhana Kg']) || 0));
      sweetMadeKg = sfRoundQty_(sweetMadeKg + (Number(b['Made Kg']) || 0));
      sweetFactoryStockKg = sfRoundQty_(sweetFactoryStockKg + (Number(b['Factory Stock Kg']) || 0));
      sweetDispatchedKg = sfRoundQty_(sweetDispatchedKg + (Number(b['Dispatched Kg']) || 0));
    });

    let doiPotsMade = 0, doiFactoryStockPcs = 0, doiDispatchedPcs = 0;
    const doiByType = {};
    doiBatches.forEach(function (b) {
      const pots = sfRoundQty_(b['Pots Made']);
      const fStock = sfRoundQty_(b['Factory Stock Pcs']);
      const disp = sfRoundQty_(b['Dispatched Pcs']);
      doiPotsMade = sfRoundQty_(doiPotsMade + pots);
      doiFactoryStockPcs = sfRoundQty_(doiFactoryStockPcs + fStock);
      doiDispatchedPcs = sfRoundQty_(doiDispatchedPcs + disp);
      const t = String(b['Doi Type'] || 'Other');
      if (!doiByType[t]) doiByType[t] = { made: 0, factoryStock: 0, dispatched: 0 };
      doiByType[t].made = sfRoundQty_(doiByType[t].made + pots);
      doiByType[t].factoryStock = sfRoundQty_(doiByType[t].factoryStock + fStock);
      doiByType[t].dispatched = sfRoundQty_(doiByType[t].dispatched + disp);
    });

    const valuation = getFactoryInventoryValuation_();
    const damageSummary = getSweetFactoryDamageSummary_(null);

    return ok_({
      currencySymbol: settings['Currency Symbol'] || '\u09F3',
      businessDate: formatDate_(new Date()),
      doiTypes: NOBABI_DOI_TYPES,
      summary: {
        sweetMilkKg: sweetMilkKg,
        sweetMilkMon: sfRoundQty_(sweetMilkKg / NOBABI_MON_TO_KG),
        sweetMilkAmount: sweetMilkAmount,
        sweetMilkRemainingKg: sweetMilkRemainingKg,
        sweetChhanaKg: sweetChhanaKg,
        sweetMadeKg: sweetMadeKg,
        sweetFactoryStockKg: sweetFactoryStockKg,
        sweetDispatchedKg: sweetDispatchedKg,
        doiMilkKg: doiMilkKg,
        doiMilkMon: sfRoundQty_(doiMilkKg / NOBABI_MON_TO_KG),
        doiMilkAmount: doiMilkAmount,
        doiMilkRemainingKg: doiMilkRemainingKg,
        doiPotsMade: doiPotsMade,
        doiFactoryStockPcs: doiFactoryStockPcs,
        doiDispatchedPcs: doiDispatchedPcs,
        doiByType: doiByType,
        valuation: valuation,
        damage: damageSummary
      },
      milkPurchases: milks,
      sweetBatches: sweetBatches,
      doiBatches: doiBatches,
      dispatches: dispatches,
      damageLogs: damages,
      products: products,
      suppliers: suppliers,
      bankAccounts: bankAccounts
    });
  } catch (err) {
    logError_('getSweetFactoryBootstrap', err);
    return fail_(err.message);
  }
}
