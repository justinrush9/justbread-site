/**
 * Customer delivery notes (SPEC 9f): free text typed on the order page
 * ("buzzer 2S, leave at door") for local delivery. Travels on the Stripe
 * metadata (session and subscription) and becomes orders.note on every order,
 * so renewals carry it too.
 */
const MAX_LEN = 300;

/** Trim, flatten line breaks, drop control characters, cap the length. */
function cleanDeliveryNotes(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s{2,}/g, ' ').trim().slice(0, MAX_LEN);
}

/** The note an order should start with, from a session/subscription metadata object. */
function noteFromMetadata(metadata) {
  return cleanDeliveryNotes(metadata?.delivery_notes) || null;
}

module.exports = { cleanDeliveryNotes, noteFromMetadata, MAX_LEN };
