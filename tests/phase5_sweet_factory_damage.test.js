'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnvironment, mustOk } = require('./helpers/gasHarness');

test('Sweets Factory end-to-end: 4 Mon (160 kg) Milk -> Chhana -> Misti -> Factory Damage -> Dispatch -> POS Sale keeps Balance Sheet at 0.00', () => {
  const { ctx, token, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-06T09:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 50000, 'Morning drawer'));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Rahim Gwala', phone: '01711000001', openingBalance: 0 }));

  // 1. Buy 4 Mon (= 160 kg) Sweets Milk @ 70 = 11,200 (Paid 5,000 Cash, Due 6,200)
  const milk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets',
    date: '2026-12-06',
    supplierId: gwala.id,
    monQty: 4,
    ratePerKg: 70,
    paidAmount: 5000,
    paymentMethod: 'Cash',
    notes: 'Morning sweets milk'
  }));
  assert.equal(milk.milkKg, 160);
  assert.equal(milk.totalAmount, 11200);
  assert.equal(milk.dueAmount, 6200);
  assert.equal(ctx.getCashBalance_(), 45000);

  let bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.factoryInventory, 11200);
  assert.equal(bs.liabilities.supplierPayable, 6200);
  assert.equal(bs.reconciliation.difference, 0, 'Milk purchase must keep Balance Sheet balanced at 0.00');
  assert.equal(bs.reconciliation.balanced, true);
  advanceSeconds(5);

  // 2. Make 30 kg Chhana & 50 kg Rosogolla (unitCost = 11,200 / 50 = 224/kg)
  const batch = mustOk(ctx.createSweetBatch(token, {
    date: '2026-12-06',
    milkPurchaseId: milk.id,
    milkUsedKg: 160,
    chhanaKg: 30,
    sweetName: 'Rosogolla (রসগোল্লা)',
    madeKg: 50,
    karigorName: 'Kalu Moira'
  }));
  assert.equal(batch.unitCost, 224);
  assert.equal(batch.factoryStockKg, 50);

  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.factoryInventory, 11200, 'Converting raw milk to finished sweets preserves total Factory Inventory');
  assert.equal(bs.reconciliation.difference, 0);
  advanceSeconds(5);

  // 3. Factory Finished Sweets Damage: 5 kg ruined before dispatch (5 * 224 = 1,120 loss)
  const fDmg = mustOk(ctx.recordFactoryDamage(token, {
    date: '2026-12-06',
    side: 'Sweets',
    damageStage: 'Factory_Finished',
    batchId: batch.batchId,
    qty: 5,
    reason: 'Syrup burned'
  }));
  assert.equal(fDmg.lossAmount, 1120);

  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.factoryInventory, 10080, '45 kg left in factory @ 224 = 10,080');
  assert.equal(bs.equity.retainedEarnings, -1120);
  assert.equal(bs.reconciliation.difference, 0);
  advanceSeconds(5);

  // 4. Dispatch 40 kg from Factory -> Shop (40 * 224 = 8,960 moves to Shop FIFO lot; 5 kg = 1,120 left in Factory)
  const disp = mustOk(ctx.dispatchFactoryToShop(token, {
    date: '2026-12-06',
    side: 'Sweets',
    batchId: batch.batchId,
    qty: 40,
    notes: 'Morning showroom dispatch'
  }));
  assert.equal(disp.totalCost, 8960);
  assert.equal(disp.newShopStock, 40);

  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.factoryInventory, 1120, '5 kg remaining in factory @ 224 = 1,120');
  assert.equal(bs.assets.inventory, 8960, '40 kg dispatched to shop @ 224 = 8,960');
  assert.equal(bs.reconciliation.difference, 0);
  advanceSeconds(5);

  // 5. POS Sale in Shop: Sell 30 kg @ 360 = 10,800 Cash (COGS = 30 * 224 = 6,720; Gross Profit = 4,080)
  mustOk(ctx.completeSale(token, {
    customerName: 'Walk-in',
    customerPhone: '01722000001',
    paymentType: 'Cash',
    paymentMethod: 'Cash',
    discount: 0,
    date: '2026-12-06',
    items: [{ productId: batch.productId, name: batch.sweetName, qty: 30, unitPrice: 360, priceMode: 'manual' }]
  }));
  advanceSeconds(5);

  const prof = mustOk(ctx.getProfitReport(token, { from: '2026-12-01', to: '2026-12-31' }));
  assert.equal(prof.totals.netRevenue, 10800);
  assert.equal(prof.totals.cogs, 6720);
  assert.equal(prof.totals.grossProfit, 4080);
  assert.equal(prof.totals.expenses, 1120);
  assert.equal(prof.totals.netProfit, 2960);

  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.factoryInventory, 1120);
  assert.equal(bs.assets.inventory, 2240, '10 kg left in shop @ 224 = 2,240');
  assert.equal(bs.equity.retainedEarnings, 2960);
  assert.equal(bs.reconciliation.difference, 0, 'Full Sweets lifecycle must balance to 0.00');
  assert.equal(bs.reconciliation.balanced, true);
});

test('Doi Milk 80 kg bought -> Doi Not Set (Full Factory Damage) books exact 5,600 loss & keeps Balance Sheet at 0.00', () => {
  const { ctx, token, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-06T09:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 20000, 'Open'));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Karim Gwala', phone: '01711000002', openingBalance: 0 }));

  // Buy 2 Mon = 80 kg Doi Milk @ 70 = 5,600 Cash
  const doiMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Doi',
    date: '2026-12-06',
    supplierId: gwala.id,
    monQty: 2,
    ratePerKg: 70,
    paidAmount: 5600,
    paymentMethod: 'Cash'
  }));
  assert.equal(doiMilk.milkKg, 80);
  assert.equal(doiMilk.totalAmount, 5600);
  advanceSeconds(5);

  // Doi did not set -> Mark entire 80 kg milk batch damaged
  const dmg = mustOk(ctx.recordFactoryDamage(token, {
    date: '2026-12-06',
    side: 'Doi',
    damageStage: 'Raw_Milk_Failed',
    milkPurchaseId: doiMilk.id,
    fullBatch: true,
    reason: '80 kg Doi did not set — entire batch spoiled'
  }));
  assert.equal(dmg.qty, 80);
  assert.equal(dmg.lossAmount, 5600);

  const milkRow = ctx.activeRows_('FACTORY_MILK_PURCHASES').find(r => r['Milk Purchase ID'] === doiMilk.id);
  assert.equal(milkRow['Remaining Kg'], 0);
  assert.equal(milkRow['Damaged Kg'], 80);
  assert.equal(milkRow['Batch Status'], 'Full_Damage');

  const prof = mustOk(ctx.getProfitReport(token, { from: '2026-12-01', to: '2026-12-31' }));
  assert.equal(prof.totals.expenses, 5600);
  assert.equal(prof.totals.netProfit, -5600);
  assert.equal(prof.expenseByCategory[0].label, 'Factory Damage - Doi');

  const bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.cash, 14400);
  assert.equal(bs.assets.factoryInventory, 0);
  assert.equal(bs.equity.retainedEarnings, -5600);
  assert.equal(bs.reconciliation.difference, 0, '80 kg Doi Not Set full damage must reconcile to 0.00');
  assert.equal(bs.reconciliation.balanced, true);
});

test('Evening Karigor 6-Pot Doi entry -> Shop Dispatch -> Shop Unsold Doi & Sweets Damage keeps Balance Sheet at 0.00', () => {
  const { ctx, token, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-06T17:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 40000, 'Open'));
  mustOk(ctx.seedSweetFactoryProducts(token));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Gwala 3', phone: '01711000003', openingBalance: 0 }));

  // 1. Buy 80 kg Doi Milk @ 70 = 5,600 Cash
  const doiMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Doi',
    date: '2026-12-06',
    supplierId: gwala.id,
    milkKg: 80,
    ratePerKg: 70,
    paidAmount: 5600,
    paymentMethod: 'Cash'
  }));
  advanceSeconds(5);

  // 2. Evening Karigor fills all 6 Doi pot types (total 40 pots -> avg 140/pot exact)
  const doiRes = mustOk(ctx.createDoiBatch(token, {
    date: '2026-12-06',
    shift: 'Evening',
    milkPurchaseId: doiMilk.id,
    milkUsedKg: 80,
    karigorName: 'Ratan Karigor',
    items: [
      { doiType: '2 kg Doi (২ কেজি দই)', potsMade: 5 },
      { doiType: '1 kg Doi (১ কেজি দই)', potsMade: 10 },
      { doiType: 'Sara Doi (সারা দই)', potsMade: 8 },
      { doiType: 'Bati Doi (বাটি দই)', potsMade: 10 },
      { doiType: 'Tok Doi (টক দই)', potsMade: 4 },
      { doiType: 'Shahi Doi (শাহী দই)', potsMade: 3 }
    ]
  }));
  assert.equal(doiRes.batchIds.length, 6);
  assert.equal(doiRes.totalPots, 40);
  assert.equal(doiRes.totalMilkCost, 5600);
  assert.equal(mustOk(ctx.getBalanceSheetReport(token)).reconciliation.difference, 0);
  advanceSeconds(5);

  // 3. Dispatch 10 pots of '1 kg Doi' and 3 pots of 'Shahi Doi' to Shop
  const batch1kg = ctx.activeRows_('FACTORY_DOI_BATCHES').find(b => b['Doi Type'] === '1 kg Doi (১ কেজি দই)');
  const batchShahi = ctx.activeRows_('FACTORY_DOI_BATCHES').find(b => b['Doi Type'] === 'Shahi Doi (শাহী দই)');
  mustOk(ctx.dispatchFactoryToShop(token, { date: '2026-12-06', side: 'Doi', batchId: batch1kg['Batch ID'], qty: 10 }));
  mustOk(ctx.dispatchFactoryToShop(token, { date: '2026-12-06', side: 'Doi', batchId: batchShahi['Batch ID'], qty: 3 }));
  advanceSeconds(5);

  // 4. Shop Unsold Doi Damage: 2 pots of 1 kg Doi + 1 pot of Shahi Doi expired in shop (3 * 140 = 420)
  const shopDmgDoi1 = mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-06',
    side: 'Doi',
    productId: batch1kg['Product ID'],
    qty: 2,
    reason: 'Unsold soured in showroom'
  }));
  const shopDmgDoi2 = mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-06',
    side: 'Doi',
    productId: batchShahi['Product ID'],
    qty: 1,
    reason: 'Pot cracked on counter'
  }));
  assert.equal(ctx.roundMoney_(shopDmgDoi1.lossAmount + shopDmgDoi2.lossAmount), 420);
  assert.equal(shopDmgDoi1.newShopStock, 8);
  assert.equal(shopDmgDoi2.newShopStock, 2);

  // 5. Also test Shop Unsold Sweets Damage
  const swMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets', date: '2026-12-06', supplierId: gwala.id, milkKg: 40, ratePerKg: 70, paidAmount: 2800, paymentMethod: 'Cash'
  }));
  const swBatch = mustOk(ctx.createSweetBatch(token, {
    date: '2026-12-06', milkPurchaseId: swMilk.id, milkUsedKg: 40, chhanaKg: 8, sweetName: 'Sandesh (সন্দেশ)', madeKg: 14
  }));
  mustOk(ctx.dispatchFactoryToShop(token, { date: '2026-12-06', side: 'Sweets', batchId: swBatch.batchId, qty: 14 }));
  const shopDmgSw = mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-06', side: 'Sweets', productId: swBatch.productId, qty: 2, reason: 'Unsold sweets expired'
  }));
  assert.equal(shopDmgSw.lossAmount, 400, '2 kg @ 200/kg = 400');
  assert.equal(shopDmgSw.newShopStock, 12);

  const prof = mustOk(ctx.getProfitReport(token, { from: '2026-12-01', to: '2026-12-31' }));
  assert.equal(prof.totals.expenses, 820, '420 Shop Doi Damage + 400 Shop Sweets Damage = 820');

  const bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.reconciliation.difference, 0, '6-pot Doi + Shop Unsold Doi & Sweets Damage must balance to 0.00');
  assert.equal(bs.reconciliation.balanced, true);
});

test('Full Edit & Delete Reversals + Oversold Shop Settlement on Dispatch keep Balance Sheet at 0.00', () => {
  const { ctx, token, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-06T10:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 30000, 'Open'));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Edit Gwala', phone: '01711000004', openingBalance: 0 }));

  // 1. Create & Edit Milk Purchase (Due -> Partial Cash)
  const milk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets', date: '2026-12-06', supplierId: gwala.id, milkKg: 40, ratePerKg: 70, paidAmount: 0, paymentMethod: 'Due'
  }));
  mustOk(ctx.updateMilkPurchase(token, milk.id, {
    side: 'Sweets', date: '2026-12-06', supplierId: gwala.id, milkKg: 50, ratePerKg: 70, paidAmount: 1500, paymentMethod: 'Cash', notes: 'Updated weight'
  }));
  assert.equal(ctx.getCashBalance_(), 28500);
  assert.equal(ctx.activeRows_('SUPPLIERS').find(s => s['Supplier ID'] === gwala.id)['Current Due'], 2000);
  assert.equal(mustOk(ctx.getBalanceSheetReport(token)).reconciliation.difference, 0);
  advanceSeconds(5);

  // 2. Make Sweet Batch -> Pre-sell 2 kg in Shop (negative oversold stock!) -> Dispatch 10 kg from Factory -> settles oversold cleanly!
  const swBatch = mustOk(ctx.createSweetBatch(token, {
    date: '2026-12-06', milkPurchaseId: milk.id, milkUsedKg: 50, chhanaKg: 10, sweetName: 'Chomchom (চমচম)', madeKg: 10
  }));
  // Pre-dispatch sale of 2 kg @ 450 = 900 Cash (creates OVERSOLD -2)
  mustOk(ctx.completeSale(token, {
    customerName: 'Early Buyer', customerPhone: '01733000001', paymentType: 'Cash', paymentMethod: 'Cash', discount: 0,
    date: '2026-12-06', items: [{ productId: swBatch.productId, name: swBatch.sweetName, qty: 2, unitPrice: 450, priceMode: 'manual' }]
  }));
  advanceSeconds(5);

  // Dispatch all 10 kg @ 350/kg -> settles -2 oversold & leaves +8 kg in shop!
  const disp = mustOk(ctx.dispatchFactoryToShop(token, {
    date: '2026-12-06', side: 'Sweets', batchId: swBatch.batchId, qty: 10
  }));
  assert.equal(disp.newShopStock, 8, '-2 oversold + 10 dispatched = 8 shop stock');
  let bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.factoryInventory, 0);
  assert.equal(bs.assets.inventory, 2800, '8 kg remaining @ 350 = 2,800');
  assert.equal(bs.reconciliation.difference, 0, 'Oversold shop stock settled by factory dispatch must balance to 0.00');
  advanceSeconds(5);

  // 3. Record Shop Damage (2 kg @ 350 = 700), Edit Reason, then Delete & Reverse Shop Damage!
  const sDmg = mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-06', side: 'Sweets', productId: swBatch.productId, qty: 2, reason: 'Expired'
  }));
  assert.equal(sDmg.lossAmount, 700);
  mustOk(ctx.updateDamageLog(token, sDmg.damageId, { reason: 'Corrected reason' }));
  assert.equal(mustOk(ctx.getBalanceSheetReport(token)).reconciliation.difference, 0);

  mustOk(ctx.deleteDamageLog(token, sDmg.damageId, 'Entered by mistake'));
  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.inventory, 2800, 'Deleting Shop Damage restores exact 700 FIFO inventory');
  assert.equal(bs.reconciliation.difference, 0);

  // 4. Reverse Dispatch -> Delete Sweet Batch -> Delete Milk Purchase cleanly!
  mustOk(ctx.deleteFactoryDispatch(token, disp.dispatchId, 'Wrong dispatch'));
  assert.equal(mustOk(ctx.getBalanceSheetReport(token)).reconciliation.difference, 0);

  mustOk(ctx.deleteSweetBatch(token, swBatch.batchId, 'Wrong batch'));
  assert.equal(mustOk(ctx.getBalanceSheetReport(token)).reconciliation.difference, 0);

  mustOk(ctx.deleteMilkPurchase(token, milk.id, 'Cancelled milk bill'));
  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.factoryInventory, 0);
  assert.equal(bs.liabilities.supplierPayable, 0);
  assert.equal(bs.reconciliation.difference, 0, 'Complete delete unwind must keep Balance Sheet at 0.00');
  assert.equal(bs.reconciliation.balanced, true);
});
