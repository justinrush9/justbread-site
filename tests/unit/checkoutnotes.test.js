const test = require('node:test');
const assert = require('node:assert');

// Run api/checkout.js against a stand-in Stripe client and read what it sends.
function run(body) {
  const sent = [];
  const clientPath = require.resolve('../../lib/stripeClient');
  const checkoutPath = require.resolve('../../api/checkout');
  delete require.cache[checkoutPath];
  require.cache[clientPath] = { id: clientPath, filename: clientPath, loaded: true,
    exports: { stripe: { checkout: { sessions: { create: async (p) => { sent.push(p); return { url: 'https://checkout.test/x' }; } } } } } };
  const handler = require('../../api/checkout');
  const res = { headers: {}, setHeader() {}, status(c) { this.code = c; return this; }, json(j) { this.body = j; return this; }, end() { return this; } };
  return handler({ method: 'POST', headers: { origin: 'https://justbread.shop' }, body }, res).then(() => ({ res, params: sent[0] }));
}

test('local delivery notes go on the session and the subscription, cleaned', async () => {
  const { res, params } = await run({ zip: '60134', loaves: 1, mode: 'sub', cadence: 'weekly', deliveryNotes: ' Apt 2S,\nbuzzer 2S ' });
  assert.equal(res.code, 200);
  assert.equal(params.metadata.delivery_notes, 'Apt 2S, buzzer 2S');
  assert.equal(params.subscription_data.metadata.delivery_notes, 'Apt 2S, buzzer 2S');
});

test('one-time local orders carry the note; no note means no key', async () => {
  const a = await run({ zip: '60174', loaves: 2, mode: 'ot', deliveryNotes: 'Porch' });
  assert.equal(a.params.metadata.delivery_notes, 'Porch');
  const b = await run({ zip: '60174', loaves: 2, mode: 'ot', deliveryNotes: '   ' });
  assert.equal('delivery_notes' in b.params.metadata, false);
});

test('shipping and delivery-code orders ignore notes', async () => {
  const il = await run({ zip: '60601', loaves: 1, mode: 'ot', deliveryNotes: 'ignore me' });
  assert.equal(il.res.code, 200);
  assert.equal('delivery_notes' in il.params.metadata, false);
  const { lookupDeliveryCode } = require('../../lib/deliveryCodes');
  assert.ok(lookupDeliveryCode('HHS'));
  const code = await run({ zip: '60134', loaves: 1, mode: 'ot', deliveryCode: 'HHS', deliveryNotes: 'ignore me' });
  assert.equal(code.res.code, 200);
  assert.equal('delivery_notes' in code.params.metadata, false);
});
