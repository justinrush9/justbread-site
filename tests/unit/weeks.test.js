// SPEC.md 7f: moving one week's delivery day (Thanksgiving -> Wednesday).
const test = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/db');
const { invoiceEvent, fakeStripe, secs, id } = require('../helpers/fixtures');
const { processEvent } = require('../../lib/stripeEvents');
const { PRICES } = require('../../lib/prices');
const weeks = require('../../lib/weeks');
const { buildSheet } = require('../../lib/sheet');
const plan = require('../../lib/productionPlan');
const { firstRenewalEpoch } = require('../../lib/billingAnchor');
const { chicagoTimeToEpoch } = require('../../lib/fulfillment');

const THU = '2026-11-26';
const WED = '2026-11-25';

test('delivery day: default Thursday, set Wednesday, reset, bounds', async () => {
  await freshDb();
  assert.equal(await weeks.deliveryDateFor(THU), THU);
  assert.equal(await weeks.setDeliveryDate(THU, WED), WED);
  assert.deepEqual(await weeks.deliveryDates([THU, '2026-12-03']), { [THU]: WED, '2026-12-03': '2026-12-03' });
  assert.equal((await buildSheet(THU)).delivery_date, WED);
  await assert.rejects(weeks.setDeliveryDate(THU, '2026-11-23'), /Tuesday through Friday/);
  await assert.rejects(weeks.setDeliveryDate(THU, '2026-11-28'), /Tuesday through Friday/);
  assert.equal(await weeks.setDeliveryDate(THU, THU), THU); // back to normal
  assert.equal((await buildSheet(THU)).delivery_date, THU);
});

test('moved-earlier week: new-order cutoff is Monday noon, renewals stay put', async () => {
  await freshDb();
  await weeks.setDeliveryDate(THU, WED);
  // Central is UTC-6 in November.
  assert.equal(await weeks.applyMovedCutoff(new Date('2026-11-23T18:00:00Z'), THU), THU); // Mon 12:00 PM
  assert.equal(await weeks.applyMovedCutoff(new Date('2026-11-23T18:01:00Z'), THU), '2026-12-03'); // Mon 12:01 PM
  assert.equal(await weeks.applyMovedCutoff(new Date('2026-11-24T15:00:00Z'), THU), '2026-12-03'); // Tue 9 AM

  // One-time order Monday afternoon -> next week.
  const ev = {
    id: id('evt'), type: 'checkout.session.completed', created: secs('2026-11-23T20:00:00Z'),
    data: { object: {
      id: 'cs_tg', mode: 'payment', payment_status: 'paid', customer: 'cus_T', payment_intent: 'pi_tg',
      created: secs('2026-11-23T20:00:00Z'), amount_total: 1700, metadata: {},
      customer_details: { email: 't@example.com', name: 'Tg', address: { postal_code: '60134' } },
    } },
  };
  await processEvent(ev, fakeStripe({ lineItems: [{ price: { id: PRICES.loaf.onetime }, quantity: 1 }, { price: { id: PRICES.localOnetime }, quantity: 1 }] }));
  // A renewal charging Wednesday afternoon of the moved week still belongs to it.
  await processEvent(invoiceEvent('invoice.paid', { invoiceId: 'in_wed', created: '2026-11-25T21:00:00Z' }), fakeStripe());
  const { query } = require('../../db/client');
  const { rows } = await query("SELECT stripe_invoice_id, to_char(fulfillment_date,'YYYY-MM-DD') d FROM orders ORDER BY id");
  assert.deepEqual(rows.map((r) => r.d), ['2026-12-03', THU]);
});

test('a later delivery day (Friday) keeps the normal Tuesday noon cutoff', async () => {
  await freshDb();
  await weeks.setDeliveryDate('2026-12-03', '2026-12-04');
  assert.equal(await weeks.applyMovedCutoff(new Date('2026-12-01T17:00:00Z'), '2026-12-03'), '2026-12-03'); // Tue 11 AM
});

test('first renewal anchors off the real first week', () => {
  const paid = new Date('2026-11-23T20:00:00Z'); // Mon 2 PM, after the moved cutoff
  assert.equal(firstRenewalEpoch(paid, 'weekly', '2026-12-03'), chicagoTimeToEpoch('2026-12-07', 6));
  assert.equal(firstRenewalEpoch(paid, 'weekly'), chicagoTimeToEpoch('2026-11-30', 6)); // unchanged default
});

test('production schedule shifts a day earlier and says so', async () => {
  const db = await freshDb();
  await db.query(`INSERT INTO orders (source, order_type, payment_status, customer_name, loaves, fulfillment_type, delivery_method, fulfillment_date)
    VALUES ('stripe','onetime','paid','A',4,'local','local_delivery',$1)`, [THU]);
  await weeks.setDeliveryDate(THU, WED);
  const p = await plan.planFor(THU);
  assert.equal(p.delivery_date, WED);
  assert.deepEqual(p.days, { feed: '2026-11-23', mix: '2026-11-24', bake: WED });
  await plan.markStarted(THU, 'mix');
  await db.query(`INSERT INTO orders (source, order_type, payment_status, customer_name, loaves, fulfillment_type, delivery_method, fulfillment_date)
    VALUES ('manual','onetime','paid','B',1,'local','local_delivery',$1)`, [THU]);
  const after = await plan.planFor(THU);
  assert.equal(after.changes[0].label, 'Tuesday dough mix');
});

// SPEC.md 7g: closed weeks (Christmas).
test('closed week: orders and renewals roll to the next open week; standing orders skip it', async () => {
  await freshDb();
  const so = require('../../lib/standingOrders');
  await weeks.setClosed('2026-12-24', true);
  await weeks.setDeliveryDate('2026-12-31', '2026-12-30');
  assert.equal(await weeks.isClosed('2026-12-24'), true);

  // Dec 15 Tue noon is the Dec 17 cutoff; a later order would be Dec 24, which is closed -> Dec 31 (delivers Wed Dec 30).
  assert.equal(await weeks.applyMovedCutoff(new Date('2026-12-15T17:00:00Z'), '2026-12-17'), '2026-12-17'); // Tue 11 AM
  assert.equal(await weeks.applyMovedCutoff(new Date('2026-12-15T18:30:00Z'), '2026-12-24'), '2026-12-31'); // Tue 12:30 PM
  assert.equal(await weeks.deliveryDateFor('2026-12-31'), '2026-12-30');
  // The Dec 31 week has its own earlier cutoff (Mon Dec 28 noon): after it, Jan 7.
  assert.equal(await weeks.applyMovedCutoff(new Date('2026-12-28T19:00:00Z'), '2026-12-31'), '2027-01-07');
  // Renewals: skipClosed only.
  assert.equal(await weeks.skipClosed('2026-12-24'), '2026-12-31');
  assert.equal(await weeks.skipClosed('2026-12-17'), '2026-12-17');

  const addr = { line1: '1 Main St', city: 'Geneva', state: 'IL', postal_code: '60134' };
  await so.create({ name: 'Barter', loaves: 2, delivery_method: 'local_delivery', address: addr, frequency: 'weekly', start_date: '2026-12-10' });
  assert.equal((await so.entriesFor('2026-12-17')).length, 1);
  assert.equal((await so.entriesFor('2026-12-24')).length, 0, 'closed week has no standing orders');
  assert.equal((await so.entriesFor('2026-12-31')).length, 1);

  await weeks.setClosed('2026-12-24', false);
  assert.equal((await so.entriesFor('2026-12-24')).length, 1, 'reopened');
  await assert.rejects(() => weeks.setClosed('2026-12-23', true), /Thursday/);
});

// SPEC.md 9d: standing-order customers with an email are on the notice list.
test('notice recipients include standing orders with an email, deduped, not paused', async () => {
  await freshDb();
  const so = require('../../lib/standingOrders');
  const { recipients } = require('../../lib/broadcast');
  const { query } = require('../../db/client');
  const addr = { line1: '1 Main St', city: 'Geneva', state: 'IL', postal_code: '60134' };
  const base = { loaves: 2, delivery_method: 'local_delivery', address: addr, frequency: 'weekly', start_date: '2026-12-10' };
  await so.create({ ...base, name: 'Mendel', email: 'Rebeccam@callmendel.com' });
  await so.create({ ...base, name: 'No Email' });
  const p = await so.create({ ...base, name: 'Paused', email: 'p@example.com' });
  await query('UPDATE standing_orders SET paused = true WHERE id = $1', [p.id]);
  const list = await recipients();
  assert.deepEqual(list.map((r) => r.customer_email.toLowerCase()), ['rebeccam@callmendel.com']);
  assert.equal(list[0].stripe_subscription_id, null);
});

test('notice email: first-name greeting (fallback when no name), bullets and line breaks render'.slice(0,0) + 'notice email: named greeting, fallback greeting, bullets and line breaks render', async () => {
  const tpl = require('../../lib/emailTemplates');
  const body = '1. Holiday schedule\nI will be away.\n- Dec 17: last delivery\n- Dec 24: none\n\nQuestions? Reply.';
  const g = tpl.broadcast('S', body, null);
  assert.match(g.text, /^Fellow bread lovers,/);
  assert.match(g.html, /<p>1\. Holiday schedule<br>I will be away\.<\/p>/);
  assert.match(g.html, /<ul[^>]*><li>Dec 17: last delivery<\/li><li>Dec 24: none<\/li><\/ul>/);
  assert.match(tpl.broadcast('S', body, 'Becca Mendel').text, /^Hi Becca,/);
});

test('expected renewals that would land on a closed week show on the next open week', async () => {
  await freshDb();
  const { expectedFor } = require('../../lib/expected');
  const { query } = require('../../db/client');
  await query(`INSERT INTO subscriptions (stripe_subscription_id, status, customer_name, customer_email, loaves, cadence, delivery_method, next_renewal_at)
               VALUES ('sub_x', 'active', 'Eo', 'eo@example.com', 1, 'biweekly', 'local_delivery', '2026-12-21T00:24:37Z')`);
  assert.equal((await expectedFor('2026-12-24')).length, 1, 'open week: shows on Dec 24');
  await weeks.setClosed('2026-12-24', true);
  assert.equal((await expectedFor('2026-12-24')).length, 0);
  assert.equal((await expectedFor('2026-12-31')).length, 1, 'rolls to Dec 31');
});

test('HHS code: off Jay\'s route, address on his screens only, free delivery', async () => {
  const dc = require('../../lib/deliveryCodes');
  const { confirmation } = require('../../lib/emailTemplates');
  const hhs = dc.lookupDeliveryCode('hhs');
  assert.equal(hhs.code, 'HHS');
  assert.match(hhs.label, /1900 Hassell Rd, Hoffman Estates, IL 60169/);
  assert.equal(dc.isOffRoute({ kind: 'pickup', label: hhs.label }), true);
  assert.equal(dc.isOffRoute({ kind: 'pickup', label: dc.DELIVERY_CODES.RGD.label }), false);
  assert.equal(dc.isOffRoute({ kind: 'local_delivery', label: hhs.label }), false);
  const e = confirmation({ customer_name: 'Sharon', loaves: 2, delivery_method: 'pickup', pickup_location: hhs.label, fulfillment_date: '2026-12-17', order_type: 'onetime' });
  assert.doesNotMatch(e.text, /Hassell|employee/, 'customer email shows only the name');
  assert.match(e.text, /Hoffman Estates Health & Human Services/);
});

test('UPS drop-off is a drive stop with its own address; off-route pickups are not', async () => {
  const dc = require('../../lib/deliveryCodes');
  assert.equal(dc.isDriveStop({ kind: 'shipping', label: dc.UPS_STOP.label }), true);
  assert.equal(dc.isDriveStop({ kind: 'local_delivery' }), true);
  assert.equal(dc.isDriveStop({ kind: 'pickup', label: dc.DELIVERY_CODES.HHS.label }), false);
  assert.match(dc.pickupAddressMap({})[dc.UPS_STOP.label], /902 S Randall Rd/);
});
