'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnvironment, mustOk } = require('./helpers/gasHarness');

test('Phase 8: Full quantity editing on Factory Damage & Shop Damage recalculates stock, P&L expense, and keeps Balance Sheet at 0.00', () => {
  const { ctx, token, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-06T09:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 50000, 'Open'));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Edit Damage Gwala', phone: '01711000444', openingBalance: 0 }));

  // 1. Factory Raw Milk Damage quantity edit:
  //    Buy 80 kg Doi Milk @ 70 = 5,600 Cash -> initially mark 80 kg damaged (5,600 loss) -> edit qty down to 30 kg (2,100 loss)!
  const doiMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Doi', date: '2026-12-06', supplierId: gwala.id,
    milkKg: 80, ratePerKg: 70, paidAmount: 5600, paymentMethod: 'Cash'
  }));
  const fDmg = mustOk(ctx.recordFactoryDamage(token, {
    date: '2026-12-06', side: 'Doi', damageStage: 'Raw_Milk_Failed',
    milkPurchaseId: doiMilk.id, fullBatch: true, reason: 'Initial full estimate'
  }));
  assert.equal(fDmg.lossAmount, 5600);
  advanceSeconds(5);

  const updFDmg = mustOk(ctx.updateDamageLog(token, fDmg.damageId, {
    qty: 30, reason: 'Only 30 kg spoiled, 50 kg saved'
  }));
  assert.equal(updFDmg.qty, 30);
  assert.equal(updFDmg.lossAmount, 2100);

  const milkRow = ctx.activeRows_('FACTORY_MILK_PURCHASES').find(r => r['Milk Purchase ID'] === doiMilk.id);
  assert.equal(milkRow['Damaged Kg'], 30);
  assert.equal(milkRow['Remaining Kg'], 50);
  assert.equal(milkRow['Batch Status'], 'Active');

  let prof = mustOk(ctx.getProfitReport(token, { from: '2026-12-01', to: '2026-12-31' }));
  assert.equal(prof.totals.expenses, 2100);
  let bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.factoryInventory, 3500, '50 kg remaining milk @ 70 = 3,500');
  assert.equal(bs.reconciliation.difference, 0, 'Edited Factory Milk Damage must reconcile to 0.00');
  advanceSeconds(5);

  // 2. Shop Unsold Sweets Damage quantity edit:
  //    Buy 40 kg Sweets Milk @ 70 = 2,800 -> Make 14 kg Sandesh (200/kg) -> Dispatch 14 kg to Shop
  //    Record 5 kg Shop Damage (1,000 loss, shop stock = 9) -> Edit qty down to 2 kg (400 loss, shop stock = 12)!
  const swMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets', date: '2026-12-06', supplierId: gwala.id,
    milkKg: 40, ratePerKg: 70, paidAmount: 2800, paymentMethod: 'Cash'
  }));
  const swBatch = mustOk(ctx.createSweetBatch(token, {
    date: '2026-12-06', milkPurchaseId: swMilk.id, milkUsedKg: 40, chhanaKg: 8,
    sweetName: 'Sandesh (সন্দেশ)', madeKg: 14
  }));
  mustOk(ctx.dispatchFactoryToShop(token, {
    date: '2026-12-06', side: 'Sweets', batchId: swBatch.batchId, qty: 14
  }));
  advanceSeconds(5);

  const sDmg = mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-06', side: 'Sweets', productId: swBatch.productId, qty: 5, reason: 'Counted 5 kg'
  }));
  assert.equal(sDmg.lossAmount, 1000);
  assert.equal(sDmg.newShopStock, 9);
  advanceSeconds(5);

  const updSDmg = mustOk(ctx.updateDamageLog(token, sDmg.damageId, {
    qty: 2, reason: 'Recounted: only 2 kg damaged'
  }));
  assert.equal(updSDmg.qty, 2);
  assert.equal(updSDmg.lossAmount, 400);
  assert.equal(updSDmg.newShopStock, 12);

  prof = mustOk(ctx.getProfitReport(token, { from: '2026-12-01', to: '2026-12-31' }));
  assert.equal(prof.totals.expenses, 2500, '2,100 Factory Damage + 400 Shop Damage = 2,500');

  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.inventory, 2400, '12 kg shop stock @ 200 = 2,400');
  assert.equal(bs.reconciliation.difference, 0, 'Edited Shop Damage quantity must reconcile to 0.00');
  assert.equal(bs.reconciliation.balanced, true);
});

test('Phase 8: Rework support for Factory & Shop Damage transfers cost into a new Factory Sweet Batch with 0.00 Balance Sheet & clean switching/deletion', () => {
  const { ctx, token, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-06T11:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 40000, 'Open'));
  mustOk(ctx.seedSweetFactoryProducts(token));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Rework Gwala', phone: '01711000555', openingBalance: 0 }));

  // 1. Factory Rework: 80 kg Doi Milk @ 70 = 5,600 did not set -> Reworked into 20 kg 'Kalojam (কালোজাম)' (280/kg)!
  const doiMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Doi', date: '2026-12-06', supplierId: gwala.id,
    milkKg: 80, ratePerKg: 70, paidAmount: 5600, paymentMethod: 'Cash'
  }));
  const fRework = mustOk(ctx.recordFactoryDamage(token, {
    date: '2026-12-06', side: 'Doi', damageStage: 'Raw_Milk_Failed',
    milkPurchaseId: doiMilk.id, fullBatch: true,
    resolution: 'Rework',
    reworkOutputSweetName: 'Kalojam (কালোজাম)',
    reworkOutputQty: 20,
    reason: 'Doi did not set — reworked into Kalojam'
  }));
  assert.equal(fRework.resolution, 'Rework');
  assert.equal(fRework.lossAmount, 0, 'Rework transfers cost to new batch rather than booking P&L loss');
  assert.equal(fRework.reworkRecoveryValue, 5600);
  assert.ok(fRework.reworkBatchId);

  // Verify new Kalojam batch exists in Factory Stock with 20 kg @ 280/kg
  const rwBatchRow = ctx.activeRows_('FACTORY_SWEET_BATCHES').find(b => b['Batch ID'] === fRework.reworkBatchId);
  assert.equal(rwBatchRow['Sweet Name'], 'Kalojam (কালোজাম)');
  assert.equal(rwBatchRow['Made Kg'], 20);
  assert.equal(rwBatchRow['Factory Stock Kg'], 20);
  assert.equal(rwBatchRow['Unit Cost'], 280);

  let prof = mustOk(ctx.getProfitReport(token, { from: '2026-12-01', to: '2026-12-31' }));
  assert.equal(prof.totals.expenses, 0);
  let bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.factoryInventory, 5600, 'Reworked batch preserves 5,600 inside Factory Inventory');
  assert.equal(bs.reconciliation.difference, 0);
  advanceSeconds(5);

  // 2. Shop Unsold Sweets Rework:
  //    Buy 40 kg Sweets Milk @ 70 = 2,800 -> Make 14 kg Sandesh (200/kg) -> Dispatch 14 kg to Shop
  //    3 kg unsold Sandesh (600 cost) returned from shop to factory & reworked into 3 kg 'Chhanar Misti (ছানার মিষ্টি)' (200/kg)
  const swMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets', date: '2026-12-06', supplierId: gwala.id,
    milkKg: 40, ratePerKg: 70, paidAmount: 2800, paymentMethod: 'Cash'
  }));
  const swBatch = mustOk(ctx.createSweetBatch(token, {
    date: '2026-12-06', milkPurchaseId: swMilk.id, milkUsedKg: 40, chhanaKg: 8,
    sweetName: 'Sandesh (সন্দেশ)', madeKg: 14
  }));
  mustOk(ctx.dispatchFactoryToShop(token, {
    date: '2026-12-06', side: 'Sweets', batchId: swBatch.batchId, qty: 14
  }));
  advanceSeconds(5);

  const sRework = mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-06', side: 'Sweets', productId: swBatch.productId, qty: 3,
    resolution: 'Rework',
    reworkOutputSweetName: 'Chhanar Misti (ছানার মিষ্টি)',
    reworkOutputQty: 3,
    reason: 'Unsold Sandesh reworked into Chhanar Misti'
  }));
  assert.equal(sRework.resolution, 'Rework');
  assert.equal(sRework.lossAmount, 0);
  assert.equal(sRework.reworkRecoveryValue, 600);
  assert.equal(sRework.newShopStock, 11);

  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.inventory, 2200, '11 kg Sandesh left in shop @ 200 = 2,200');
  assert.equal(bs.assets.factoryInventory, 6200, '5,600 Kalojam + 600 Chhanar Misti = 6,200');
  assert.equal(bs.reconciliation.difference, 0, 'Shop Rework must balance to 0.00');
  advanceSeconds(5);

  // 3. Switch Shop Rework -> Write_Off via updateDamageLog (removes rework batch, books 600 P&L expense)
  const switched = mustOk(ctx.updateDamageLog(token, sRework.damageId, {
    resolution: 'Write_Off',
    reason: 'Could not rework — full write-off'
  }));
  assert.equal(switched.resolution, 'Write_Off');
  assert.equal(switched.lossAmount, 600);
  assert.equal(ctx.activeRows_('FACTORY_SWEET_BATCHES').some(b => b['Batch ID'] === sRework.reworkBatchId), false);

  prof = mustOk(ctx.getProfitReport(token, { from: '2026-12-01', to: '2026-12-31' }));
  assert.equal(prof.totals.expenses, 600);
  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.factoryInventory, 5600);
  assert.equal(bs.reconciliation.difference, 0);
  advanceSeconds(5);

  // 4. Delete Factory Rework entry -> deletes Kalojam rework batch & restores 80 kg Doi milk back to Active!
  mustOk(ctx.deleteDamageLog(token, fRework.damageId, 'Undo factory rework'));
  assert.equal(ctx.activeRows_('FACTORY_SWEET_BATCHES').some(b => b['Batch ID'] === fRework.reworkBatchId), false);
  const restoredMilk = ctx.activeRows_('FACTORY_MILK_PURCHASES').find(r => r['Milk Purchase ID'] === doiMilk.id);
  assert.equal(restoredMilk['Remaining Kg'], 80);
  assert.equal(restoredMilk['Batch Status'], 'Active');

  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.reconciliation.difference, 0, 'Full Rework delete unwind must balance to 0.00');
  assert.equal(bs.reconciliation.balanced, true);
});
