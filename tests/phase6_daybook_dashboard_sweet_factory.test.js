'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnvironment, mustOk } = require('./helpers/gasHarness');

test('DayBook integrates Milk Purchases (Cash & Bank without Bank duplication), Factory Dispatches, and 4-Way Damages (without Expense duplication)', () => {
  const { ctx, token, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-06T09:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 50000, 'Morning open'));
  const bank = mustOk(ctx.addBankAccount(token, { name: 'Nobabi bKash', bankName: 'bKash', openingBalance: 20000, accountType: 'Mobile Banking' }));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Haji Gwala', phone: '01711000111', openingBalance: 0 }));
  mustOk(ctx.seedSweetFactoryProducts(token));
  advanceSeconds(5);

  // Check bootstrap exposes the 4 new Nobabi Sweets Day Book modules
  const boot = mustOk(ctx.getDayBookBootstrap(token));
  assert.ok(boot.modules.includes('Milk Purchase'));
  assert.ok(boot.modules.includes('Factory Dispatch'));
  assert.ok(boot.modules.includes('Factory Damage'));
  assert.ok(boot.modules.includes('Shop Damage'));

  // 1. Sweets Milk Purchase: 4 Mon (160 kg) @ 70 = 11,200 (5,000 Cash, 6,200 Due)
  const swMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets', date: '2026-12-06', supplierId: gwala.id,
    monQty: 4, ratePerKg: 70, paidAmount: 5000, paymentMethod: 'Cash', notes: 'Morning Sweets Milk'
  }));
  advanceSeconds(5);

  // 2. Doi Milk Purchase: 2 Mon (80 kg) @ 70 = 5,600 (Paid full via Mobile Banking)
  const doiMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Doi', date: '2026-12-06', supplierId: gwala.id,
    monQty: 2, ratePerKg: 70, paidAmount: 5600, paymentMethod: 'Mobile Banking', bankAccountId: bank.id, notes: 'Doi Milk via bKash'
  }));
  advanceSeconds(5);

  // 3. Make Sweets Batch (50 kg Rosogolla @ 224/kg) + Dispatch 40 kg to Shop
  const swBatch = mustOk(ctx.createSweetBatch(token, {
    date: '2026-12-06', milkPurchaseId: swMilk.id, milkUsedKg: 160, chhanaKg: 30,
    sweetName: 'Rosogolla (রসগোল্লা)', madeKg: 50, karigorName: 'Kalu'
  }));
  const disp = mustOk(ctx.dispatchFactoryToShop(token, {
    date: '2026-12-06', side: 'Sweets', batchId: swBatch.batchId, qty: 40, notes: 'Showroom morning'
  }));
  advanceSeconds(5);

  // 4. Factory Damage (80 kg Doi Not Set -> 5,600) + Shop Damage (2 kg unsold Rosogolla -> 448)
  const fDmg = mustOk(ctx.recordFactoryDamage(token, {
    date: '2026-12-06', side: 'Doi', damageStage: 'Raw_Milk_Failed',
    milkPurchaseId: doiMilk.id, fullBatch: true, reason: '80 kg Doi not set'
  }));
  advanceSeconds(5);
  const sDmg = mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-06', side: 'Sweets', productId: swBatch.productId, qty: 2, reason: 'Unsold expired'
  }));
  advanceSeconds(5);

  const db = mustOk(ctx.getDayBookTransactions(token, { dateFrom: '2026-12-06', dateTo: '2026-12-06' }));

  // Milk purchases appear once each with exact Cash/Bank outflows
  const swMilkRow = db.rows.find(r => r.referenceNo === swMilk.id);
  const doiMilkRow = db.rows.find(r => r.referenceNo === doiMilk.id);
  assert.ok(swMilkRow, 'Sweets Milk Purchase must appear in Day Book');
  assert.equal(swMilkRow.module, 'Milk Purchase');
  assert.equal(swMilkRow.cashOut, 5000);
  assert.equal(swMilkRow.bankOut, 0);
  assert.equal(swMilkRow.openPage, 'sweetFactory');
  assert.equal(swMilkRow.deleteModule, 'milk purchase');

  assert.ok(doiMilkRow, 'Doi Milk Purchase must appear in Day Book');
  assert.equal(doiMilkRow.module, 'Milk Purchase');
  assert.equal(doiMilkRow.cashOut, 0);
  assert.equal(doiMilkRow.bankOut, 5600);
  assert.equal(doiMilkRow.status, 'Full_Damage');

  // Verify NO duplicate standalone Bank row was emitted for bank-paid Doi Milk Purchase
  const dupBankRows = db.rows.filter(r => r.module === 'Bank');
  assert.equal(dupBankRows.length, 0, 'Bank-paid Milk Purchase must not duplicate as standalone Bank row');
  assert.equal(db.totals.cashOut, 5000);
  assert.equal(db.totals.bankOut, 5600);
  assert.equal(ctx.getCashBalance_(), 45000);

  // Dispatch row appears cleanly
  const dispRow = db.rows.find(r => r.referenceNo === disp.dispatchId);
  assert.ok(dispRow, 'Factory Dispatch must appear in Day Book');
  assert.equal(dispRow.module, 'Factory Dispatch');
  assert.equal(dispRow.openPage, 'sweetFactory');
  assert.equal(dispRow.deleteModule, 'factory dispatch');

  // Factory Damage & Shop Damage appear cleanly, with ZERO duplicate Expense rows for DMG-* write-offs!
  const fDmgRow = db.rows.find(r => r.referenceNo === fDmg.damageId);
  const sDmgRow = db.rows.find(r => r.referenceNo === sDmg.damageId);
  assert.ok(fDmgRow && fDmgRow.module === 'Factory Damage');
  assert.equal(fDmgRow.deleteModule, 'factory damage');
  assert.ok(sDmgRow && sDmgRow.module === 'Shop Damage');
  assert.equal(sDmgRow.deleteModule, 'shop damage');

  const expenseRows = db.rows.filter(r => r.module === 'Expense');
  assert.equal(expenseRows.length, 0, 'Internal DMG-* write-off expenses must NOT duplicate in Day Book');

  // Same-millisecond Day Book cache invalidation: deleting Shop Damage disappears from Day Book immediately
  mustOk(ctx.deleteDamageLog(token, sDmg.damageId, 'Test undo'));
  const dbAfterDel = mustOk(ctx.getDayBookTransactions(token, { dateFrom: '2026-12-06', dateTo: '2026-12-06', module: 'Shop Damage' }));
  assert.equal(dbAfterDel.rows.length, 0, 'Day Book cache must invalidate immediately after deleteDamageLog');

  // Balance Sheet remains 0.00
  const bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.reconciliation.difference, 0);
  assert.equal(bs.reconciliation.balanced, true);
});

test('Dashboard getDashboardStats returns accurate daily Sweets/Doi KPIs, keeps operating expense separate from damage write-offs, and scopes daily counters to today', () => {
  const { ctx, token, setTime, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-05T10:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 60000, 'Day 1'));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Daily Gwala', phone: '01711000222', openingBalance: 0 }));
  const expCat = mustOk(ctx.addExpenseCategory(token, { name: 'Fuel / Gas' }));
  const expPayee = mustOk(ctx.addExpensePayee(token, { name: 'LPG Vendor' }));
  mustOk(ctx.seedSweetFactoryProducts(token));
  advanceSeconds(5);

  // Yesterday (2026-12-05): buy 40 kg Sweets Milk @ 70 = 2,800, make 10 kg Sandesh, keep all 10 kg in Factory Stock
  const yMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets', date: '2026-12-05', supplierId: gwala.id,
    milkKg: 40, ratePerKg: 70, paidAmount: 2800, paymentMethod: 'Cash'
  }));
  mustOk(ctx.createSweetBatch(token, {
    date: '2026-12-05', milkPurchaseId: yMilk.id, milkUsedKg: 40, chhanaKg: 8,
    sweetName: 'Sandesh (সন্দেশ)', madeKg: 10
  }));

  // Advance to Today (2026-12-06)
  setTime('2026-12-06T10:00:00+06:00');

  // Today operating expense: 350 Cash (LPG Gas)
  mustOk(ctx.addExpense(token, {
    date: '2026-12-06', categoryId: expCat.id, payeeId: expPayee.id,
    amount: 350, paymentMethod: 'Cash', description: 'Gas cylinder'
  }));

  // Today Sweets Milk: 4 Mon = 160 kg @ 70 = 11,200 -> 30 kg Chhana, 50 kg Rosogolla -> 5 kg Factory Damage -> 40 kg Dispatch -> 3 kg Shop Damage
  const tSwMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets', date: '2026-12-06', supplierId: gwala.id,
    monQty: 4, ratePerKg: 70, paidAmount: 11200, paymentMethod: 'Cash'
  }));
  const tSwBatch = mustOk(ctx.createSweetBatch(token, {
    date: '2026-12-06', milkPurchaseId: tSwMilk.id, milkUsedKg: 160, chhanaKg: 30,
    sweetName: 'Rosogolla (রসগোল্লা)', madeKg: 50
  }));
  mustOk(ctx.recordFactoryDamage(token, {
    date: '2026-12-06', side: 'Sweets', damageStage: 'Factory_Finished',
    batchId: tSwBatch.batchId, qty: 5, reason: 'Burnt'
  }));
  mustOk(ctx.dispatchFactoryToShop(token, {
    date: '2026-12-06', side: 'Sweets', batchId: tSwBatch.batchId, qty: 40
  }));
  mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-06', side: 'Sweets', productId: tSwBatch.productId, qty: 3, reason: 'Expired in shop'
  }));

  // Today Doi Milk: 2 Mon = 80 kg @ 70 = 5,600 -> Evening 40 pots across types -> Dispatch 12 pots -> 2 pots Shop Damage
  const tDoiMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Doi', date: '2026-12-06', supplierId: gwala.id,
    monQty: 2, ratePerKg: 70, paidAmount: 5600, paymentMethod: 'Cash'
  }));
  mustOk(ctx.createDoiBatch(token, {
    date: '2026-12-06', shift: 'Evening', milkPurchaseId: tDoiMilk.id, milkUsedKg: 80,
    items: [
      { doiType: '1 kg Doi (১ কেজি দই)', potsMade: 25 },
      { doiType: 'Shahi Doi (শাহী দই)', potsMade: 15 }
    ]
  }));
  const batch1kg = ctx.activeRows_('FACTORY_DOI_BATCHES').find(b => b['Doi Type'] === '1 kg Doi (১ কেজি দই)');
  mustOk(ctx.dispatchFactoryToShop(token, {
    date: '2026-12-06', side: 'Doi', batchId: batch1kg['Batch ID'], qty: 12
  }));
  mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-06', side: 'Doi', productId: batch1kg['Product ID'], qty: 2, reason: 'Soured'
  }));

  const dash = mustOk(ctx.getDashboardStats(token));
  const sf = dash.sweetFactory;

  // Operating expense stays strictly 350 (damage write-offs live in sf.todayFactoryDamageLoss / sf.todayShopDamageLoss)
  assert.equal(dash.todayExpenseTotal, 350);

  // Today-only factory metrics (yesterday's 40 kg milk / 10 kg Sandesh excluded from today counters)
  assert.equal(sf.todaySweetMilkKg, 160);
  assert.equal(sf.todaySweetMilkMon, 4);
  assert.equal(sf.todaySweetMilkAmount, 11200);
  assert.equal(sf.todayChhanaKg, 30);
  assert.equal(sf.todaySweetMadeKg, 50);

  assert.equal(sf.todayDoiMilkKg, 80);
  assert.equal(sf.todayDoiMilkMon, 2);
  assert.equal(sf.todayDoiMilkAmount, 5600);
  assert.equal(sf.todayDoiPotsMade, 40);

  assert.equal(sf.todaySweetDispatchedKg, 40);
  assert.equal(sf.todayDoiDispatchedPcs, 12);

  // Live factory stock left includes yesterday's 10 kg Sandesh + today's 5 kg Rosogolla = 15 kg; Doi = 40 - 12 = 28 pcs
  assert.equal(sf.liveSweetFactoryStockKg, 15);
  assert.equal(sf.liveDoiFactoryStockPcs, 28);

  // Today damage losses: Factory = 5 * 224 = 1,120; Shop = 3 * 224 (672) + 2 * 140 (280) = 952
  assert.equal(sf.todayFactoryDamageLoss, 1120);
  assert.equal(sf.todayFactorySweetDamagedKg, 5);
  assert.equal(sf.todayShopDamageLoss, 952);
  assert.equal(sf.todayShopSweetDamagedKg, 3);
  assert.equal(sf.todayShopDoiDamagedPcs, 2);

  // Factory Inventory Value = yesterday 2,800 + today Rosogolla 5*224 (1,120) + Doi 28*140 (3,920) = 7,840
  assert.equal(sf.factoryInventoryValue, 7840);

  // Balance Sheet holds at 0.00
  const bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.reconciliation.difference, 0);
  assert.equal(bs.reconciliation.balanced, true);
});
