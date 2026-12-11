import test from 'node:test';
import assert from 'node:assert/strict';
import { eligibleLease, claimable, mileageTotals, money } from '../server/tax.js';

test('lease under the limit is claimed in full', () => {
  const r = eligibleLease({ year: 2026, leasePaid: 5868, leaseStart: '2025-06-01', listPrice: 40000 });
  assert.equal(r.amount, 5868);
});

test('expensive lease is capped by the list price test', () => {
  const r = eligibleLease({ year: 2026, leasePaid: 18000, leaseStart: '2026-01-01', listPrice: 90000 });
  assert.ok(r.amount < 18000);
});

test('insurance repayment reduces medical claim', () => {
  assert.equal(claimable({ category: 'dental', amount: 185, insurance_paid: 148 }), 37);
  assert.equal(claimable({ category: 'car', amount: 50, insurance_paid: 10 }), 50);
});

test('mileage percent', () => {
  const m = mileageTotals({ legs: [{ km: 30, work: true }, { km: 10, work: false }], trips: [{ km: 70, work: true }], odoStart: 1000, odoEnd: 1200 });
  assert.equal(m.businessKm, 100);
  assert.equal(m.pct, 0.5);
  assert.equal(money(1234.5), '$1,234.50');
});
