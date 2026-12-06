/**
 * SweetFactoryStockBridge.js
 * ---------------------------------------------------------------------
 * FIFO StockLots bridge connecting Nobabi Sweets Factory operations to
 * the existing Shop inventory ledger (PRODUCTS, STOCK_LOTS, STOCK_MOVEMENT).
 *
 * Keeps Factory Stock and Shop Stock cleanly separated:
 *   1. Factory -> Shop Dispatch mints a real Shop FIFO lot via
 *      createInboundLot_() (settling any oversold shop stock first) so
 *      existing POS (posv2.html / Sales.js) can sell immediately.
 *   2. Reversing/deleting a Dispatch unwinds the exact Shop FIFO lot and
 *      re-opens any settled oversold debt cleanly.
 *   3. Shop Damage (unsold/expired Sweets or Doi) consumes exact Shop
 *      FIFO lots and persists Cost Lots slices so editing or deleting a
 *      Shop Damage entry restores exact lot quantities and costs.
 * ---------------------------------------------------------------------
 */

function sfRoundQty_(value) {
  const n = Number(value) || 0;
  return Math.round(n * 10000) / 10000;
}

function sfFormatCostLots_(entries) {
  return (entries || [])
    .filter(function (e) { return (Number(e.qty) || 0) > 0; })
    .map(function (e) {
      return (e.lotId || '') + ':' + sfRoundQty_(e.qty) + ':' + Number(e.unitCost || 0);
    })
    .join('|');
}

function sfParseCostLots_(text) {
  return String(text || '').split('|').map(function (part) {
    const f = part.split(':');
    if (f.length < 3) return null;
    const qty = Number(f[1]);
    const unitCost = Number(f[2]);
    return qty > 0 && isFinite(unitCost)
      ? { lotId: f[0] || '', qty: qty, unitCost: unitCost }
      : null;
  }).filter(function (e) { return !!e; });
}

function sfTotalCostLots_(entries) {
  let sum = 0;
  (entries || []).forEach(function (e) {
    sum += (Number(e.qty) || 0) * (Number(e.unitCost) || 0);
  });
  return roundMoney_(sum);
}

/**
 * Moves finished Sweets (kg) or Doi (pcs) from Factory into Shop POS stock
 * by creating a real inbound FIFO lot in STOCK_LOTS and updating PRODUCTS.
 */
function addFactoryDispatchLot_(productId, productName, dispatchId, dateStr, unitCost, qty, sellPrice) {
  const cleanQty = sfRoundQty_(qty);
  if (cleanQty <= 0) throw new Error('Dispatch quantity must be greater than zero.');

  const product = findFirstRow_('PRODUCTS', 'Product ID', productId);
  if (!product || isDeleted_(product)) {
    throw new Error('Shop product not found: ' + (productName || productId));
  }
  if (bundleProductType_(product) === 'Bundle') {
    throw new Error('Cannot dispatch factory output into a Bundle product.');
  }

  const resolvedSellPrice = isValidNonNegativeNumber_(sellPrice)
    ? Number(sellPrice)
    : (Number(product['Selling Price']) || 0);
  const resolvedUnitCost = isValidNonNegativeNumber_(unitCost) ? Number(unitCost) : 0;
  const now = new Date();

  // createInboundLot_ settles any negative OVERSOLD shop lots first and
  // keeps Remaining Quantity + Settlement Log exact.
  const lot = createInboundLot_(
    productId,
    product['Product Name'] || productName,
    dispatchId,
    dateStr,
    resolvedUnitCost,
    cleanQty,
    '',
    'Nobabi Sweets Factory',
    resolvedSellPrice
  );

  const newStock = sfRoundQty_((Number(product['Current Stock']) || 0) + cleanQty);
  const productUpdate = {
    'Current Stock': newStock,
    'Updated At': now
  };
  if (resolvedUnitCost > 0) {
    productUpdate['Purchase Price'] = roundMoney_(resolvedUnitCost);
  }
  updateRowFields_('PRODUCTS', product._rowIndex, productUpdate);

  appendRow_('STOCK_MOVEMENT', {
    'Movement ID': generateId_('STOCK_MOVEMENT'),
    'Date': now,
    'Product ID': productId,
    'Product Name': product['Product Name'] || productName,
    'Type': 'Factory Dispatch',
    'Reference': dispatchId,
    'Quantity In': cleanQty,
    'Quantity Out': '',
    'Balance Stock': newStock,
    'Notes': 'Dispatched from Factory to Shop',
    'Lot ID': lot.id
  });

  return {
    lotId: lot.id,
    newStock: newStock,
    absorbed: lot.absorbed || 0
  };
}

/**
 * Reverses a Factory Dispatch's Shop FIFO lot on edit or delete.
 * Blocks only if units from this dispatch lot have already been sold or
 * consumed by Shop Damage (settled oversold debt is cleanly re-opened).
 */
function reverseFactoryDispatchLot_(dispatchRow, user, reason, when) {
  const dispatchId = String(dispatchRow['Dispatch ID'] || '');
  const productId = String(dispatchRow['Product ID'] || '');
  const itemName = String(dispatchRow['Item Name'] || productId);
  const qty = sfRoundQty_(dispatchRow['Quantity']);
  if (qty <= 0) return { newStock: null, reopened: 0 };

  const product = findFirstRow_('PRODUCTS', 'Product ID', productId);
  if (!product || isDeleted_(product)) {
    throw new Error('Shop product ' + itemName + ' no longer exists.');
  }

  const allLots = getAllRows_('STOCK_LOTS');
  const lot = allLots.filter(function (l) {
    return String(l['Purchase ID'] || '') === dispatchId &&
      String(l['Product ID'] || '') === productId &&
      String(l['Status'] || '').toLowerCase() !== 'deleted';
  })[0];

  let reopened = 0;
  let lotId = String(dispatchRow['Stock Lot ID'] || '');
  if (lot) {
    lotId = lot['Lot ID'];
    const remaining = sfRoundQty_(lot['Remaining Quantity']);
    const settled = sfRoundQty_(settledQuantityOfLot_(lot));
    const reducible = sfRoundQty_(remaining + settled);
    if (qty > reducible + 1e-6) {
      const consumed = sfRoundQty_(qty - reducible);
      throw new Error(
        itemName + ': ' + consumed + ' unit(s) from dispatch ' + dispatchId +
        ' have already been sold or recorded as shop damage. Edit or delete that sale/damage first.'
      );
    }
    const reopenNeed = sfRoundQty_(Math.max(0, qty - remaining));
    if (reopenNeed > 0) {
      reopened = reopenOversoldDebt_(lot, reopenNeed);
    }
    updateRowFields_('STOCK_LOTS', lot._rowIndex, {
      'Remaining Quantity': 0,
      'Status': 'Deleted'
    });
  } else {
    const currentStock = Number(product['Current Stock']) || 0;
    if (currentStock < qty - 1e-6) {
      throw new Error(itemName + ': insufficient shop stock to reverse dispatch ' + dispatchId + '.');
    }
  }

  const newStock = adjustProductStock_(productId, -qty, itemName, reopened > 0);
  logReversalMovement_(
    productId,
    product['Product Name'] || itemName,
    'Factory Dispatch Reversed',
    dispatchId,
    '',
    qty,
    newStock,
    lotId,
    (reason || 'Dispatch reversed') + (reopened > 0 ? '; ' + reopened + ' oversold re-opened' : '')
  );

  return { newStock: newStock, reopened: reopened, lotId: lotId };
}

/**
 * Consumes Shop FIFO lots for unsold/expired/broken Sweets or Doi in the Shop.
 * Allows negative stock (OVERSOLD lot) if staff record damage before logging
 * the factory dispatch, preserving full ERP negative-stock tolerance.
 */
function consumeLotsForShopDamage_(productId, qty, damageId, dateStr, reason) {
  const cleanQty = sfRoundQty_(qty);
  if (cleanQty <= 0) throw new Error('Shop damage quantity must be greater than zero.');

  const product = findFirstRow_('PRODUCTS', 'Product ID', productId);
  if (!product || isDeleted_(product)) {
    throw new Error('Shop product not found: ' + productId);
  }
  if (bundleProductType_(product) === 'Bundle') {
    throw new Error('Record shop damage against individual Sweet or Doi items, not bundles.');
  }

  const plan = planStockConsumption_(productId, cleanQty, null, product);
  const consumption = applyStockConsumption_(plan, dateStr);
  const newStock = adjustProductStock_(productId, -cleanQty, product['Product Name'], true);
  const now = new Date();

  const entries = [];
  const movementRows = [];
  consumption.forEach(function (c) {
    const sliceQty = sfRoundQty_(c.qty);
    const sliceCost = Number(c.unitCost) || 0;
    entries.push({ lotId: c.lotId || '', qty: sliceQty, unitCost: sliceCost });
    movementRows.push({
      'Movement ID': generateId_('STOCK_MOVEMENT'),
      'Date': now,
      'Product ID': productId,
      'Product Name': product['Product Name'],
      'Type': 'Shop Damage',
      'Reference': damageId,
      'Quantity In': '',
      'Quantity Out': sliceQty,
      'Balance Stock': newStock,
      'Notes': reason || 'Unsold / damaged in shop',
      'Lot ID': c.lotId || ''
    });
  });
  if (movementRows.length) appendRows_('STOCK_MOVEMENT', movementRows);

  const totalCost = sfTotalCostLots_(entries);
  const avgUnitCost = cleanQty > 0 ? roundMoney_(totalCost / cleanQty) : 0;

  return {
    product: product,
    consumption: consumption,
    entries: entries,
    costLotsText: sfFormatCostLots_(entries),
    totalCost: totalCost,
    avgUnitCost: avgUnitCost,
    newStock: newStock
  };
}

/**
 * Restores Shop FIFO lots when a Shop Damage entry is edited or deleted.
 */
function restoreShopDamageLots_(damageRow, user, reason, when) {
  const damageId = String(damageRow['Damage ID'] || '');
  const productId = String(damageRow['Product ID'] || '');
  const itemName = String(damageRow['Item Name'] || productId);
  const qty = sfRoundQty_(damageRow['Quantity']);
  if (qty <= 0) return { newStock: null };

  const product = findFirstRow_('PRODUCTS', 'Product ID', productId);
  if (!product || isDeleted_(product)) {
    throw new Error('Shop product ' + itemName + ' no longer exists.');
  }

  const parsed = sfParseCostLots_(damageRow['Cost Lots']);
  const slices = parsed.length
    ? parsed
    : [{ lotId: '', qty: qty, unitCost: Number(damageRow['Unit Cost']) || Number(product['Purchase Price']) || 0 }];

  const dateStr = safeDateOnly_(when || new Date());
  const sellPrice = Number(product['Selling Price']) || 0;
  let totalRestored = 0;
  const restoredDetails = [];

  slices.forEach(function (slice) {
    const sQty = sfRoundQty_(slice.qty);
    if (sQty <= 0) return;

    const allLots = getAllRows_('STOCK_LOTS');
    const targetLot = slice.lotId
      ? allLots.filter(function (l) {
          return String(l['Lot ID'] || '') === String(slice.lotId) &&
            String(l['Product ID'] || '') === productId &&
            String(l['Status'] || '').toLowerCase() !== 'deleted';
        })[0]
      : null;

    const hasOtherOversold = allLots.some(function (l) {
      return String(l['Product ID'] || '') === productId &&
        String(l['Status'] || '').toLowerCase() !== 'deleted' &&
        (Number(l['Remaining Quantity']) || 0) < 0 &&
        (!targetLot || String(l['Lot ID']) !== String(targetLot['Lot ID']));
    });

    if (targetLot && String(targetLot['Purchase ID'] || '').toUpperCase() === 'OVERSOLD') {
      const rem = sfRoundQty_(targetLot['Remaining Quantity']);
      const repay = rem < 0 ? sfRoundQty_(Math.min(sQty, -rem)) : 0;
      if (repay > 0) {
        const nextRem = sfRoundQty_(rem + repay);
        updateRowFields_('STOCK_LOTS', targetLot._rowIndex, {
          'Remaining Quantity': nextRem,
          'Status': nextRem < 0 ? 'Oversold' : 'Settled'
        });
        restoredDetails.push({ lotId: targetLot['Lot ID'], qty: repay });
      }
      const spill = sfRoundQty_(sQty - repay);
      if (spill > 0) {
        const fbLot = createInboundLot_(
          productId, product['Product Name'], 'SHOP-DAMAGE-REVERSAL', dateStr,
          slice.unitCost, spill, '', 'Shop Damage Reversal', sellPrice
        );
        restoredDetails.push({ lotId: fbLot.id, qty: spill });
      }
    } else if (targetLot && !hasOtherOversold && String(targetLot['Purchase ID'] || '').toUpperCase() !== 'LEGACY') {
      const nextRem = sfRoundQty_((Number(targetLot['Remaining Quantity']) || 0) + sQty);
      updateRowFields_('STOCK_LOTS', targetLot._rowIndex, {
        'Remaining Quantity': nextRem,
        'Status': nextRem > 0 ? 'Active' : 'Consumed'
      });
      restoredDetails.push({ lotId: targetLot['Lot ID'], qty: sQty });
    } else {
      const newLot = createInboundLot_(
        productId, product['Product Name'], 'SHOP-DAMAGE-REVERSAL', dateStr,
        slice.unitCost, sQty, '', 'Shop Damage Reversal', sellPrice
      );
      restoredDetails.push({ lotId: newLot.id, qty: sQty });
    }
    totalRestored = sfRoundQty_(totalRestored + sQty);
  });

  const newStock = adjustProductStock_(productId, totalRestored, product['Product Name'], true);
  restoredDetails.forEach(function (rd) {
    logReversalMovement_(
      productId,
      product['Product Name'],
      'Shop Damage Reversed',
      damageId,
      rd.qty,
      '',
      newStock,
      rd.lotId,
      reason || 'Shop damage reversed'
    );
  });

  return { newStock: newStock, restoredQty: totalRestored };
}
