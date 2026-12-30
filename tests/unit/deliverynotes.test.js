const test = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/db');
const { invoiceEvent, fakeStripe, secs, id } = require('../helpers/fixtures');
const { processEvent } = require('../../lib/stripeEvents');
const { PRICES } = require('../../lib/prices');
const { cleanDeliveryNotes, noteFromMetadata, MAX_LEN } = require('../../lib/deliveryNotes');

test('cleanDeliveryNotes trims, flattens line breaks, caps length, ignores non-strings', () => {
  assert.equal(cleanDeliveryNotes('  buzzer 2S,\n leave at door  '), 'buzzer 2S, leave at door');
  assert.equal(cleanDeliveryNotes('a\u0000b'), 'ab');
  assert.equal(cleanDeliveryNotes('x'.repeat(MAX_LEN + 50)).length, MAX_LEN);
  assert.equal(cleanDeliveryNotes(null), '');
  assert.equal(cleanDeliveryNotes({ a: 1 }), '');
  assert.equal(noteFromMetadata({}), null);
  assert.equal(noteFromMetadata({ delivery_notes: '  ' }), null);
  assert.equal(noteFromMetadata({ delivery_notes: 'Apt 2S' }), 'Apt 2S');
});

test('subscription renewals carry the delivery note from the subscription metadata', async () => {
  const db = await freshDb();
  const stripe = fakeStripe();
  const first = invoiceEvent('invoice.paid', { invoiceId: 'in_n1', created: '2026-11-09T12:00:00Z', billingReason: 'subscription_create' });
  first.data.object.subscription_details = { metadata: { zip: '60134', delivery_notes: 'Apt 2S, buzzer 2S' } };
  const renew = invoiceEvent('invoice.paid', { invoiceId: 'in_n2', created: '2026-11-16T12:00:00Z' });
  renew.data.object.subscription_details = { metadata: { zip: '60134', delivery_notes: 'Apt 2S, buzzer 2S' } };
  const none = invoiceEvent('invoice.paid', { invoiceId: 'in_n3', created: '2026-11-23T12:00:00Z' });
  await processEvent(first, stripe);
  await processEvent(renew, stripe);
  await processEvent(none, stripe);
  const rows = (await db.query('SELECT stripe_invoice_id, note FROM orders ORDER BY id')).rows;
  assert.deepEqual(rows.map((r) => [r.stripe_invoice_id, r.note]), [['in_n1', 'Apt 2S, buzzer 2S'], ['in_n2', 'Apt 2S, buzzer 2S'], ['in_n3', null]]);
});

test('one-time orders take the delivery note from the checkout session metadata', async () => {
  const db = await freshDb();
  const ev = {
    id: id('evt'), type: 'checkout.session.completed', created: secs('2026-11-09T15:00:00Z'),
    data: { object: {
      id: 'cs_n', mode: 'payment', payment_status: 'paid', customer: 'cus_N', payment_intent: 'pi_csn',
      created: secs('2026-11-09T15:00:00Z'), amount_total: 1700, metadata: { delivery_notes: 'Leave on the porch' },
      customer_details: { email: 'n@example.com', name: 'Nia', address: { postal_code: '60134' } },
    } },
  };
  await processEvent(ev, fakeStripe({ lineItems: [
    { price: { id: PRICES.loaf.onetime }, quantity: 1 },
    { price: { id: PRICES.localOnetime }, quantity: 1 },
  ] }));
  const rows = (await db.query('SELECT note FROM orders')).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].note, 'Leave on the porch');
});
