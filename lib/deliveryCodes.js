/**
 * Speakeasy delivery codes.
 *
 * Not Stripe promotion codes — these are checked server-side only, against
 * this fixed list, so they're never enumerable via the Stripe API and never
 * appear as a discoverable "enter a coupon" affordance. A valid code:
 *   - waives the local delivery fee (loaves stay $10 each)
 *   - forces zone = 'local' regardless of the customer's own ZIP, since the
 *     order actually goes to a fixed drop point, not the customer's address
 *
 * To add a new one: pick an all-caps code, add an entry below, tell the
 * person the code out loud. Nothing here is customer-facing.
 */

const DELIVERY_CODES = {
  RGD: {
    label: 'Rush Group Detailing — St. Charles',
    address: '761 N 17th St Ste 27, St. Charles, IL 60174',
  },
  HHS: {
    // Not on Jay's route: he leaves it at his place and an employee takes it to
    // Hoffman Estates. The part in parentheses is for Jay's screens only; customer
    // emails drop it (emailTemplates place()).
    label: 'Hoffman Estates Health & Human Services (via Sharon; employee picks up at Jay\'s and delivers to 1900 Hassell Rd, Hoffman Estates, IL 60169)',
    offRoute: true,
  },
  ECB: {
    label: 'Energy City Brewing — Batavia',
  },
  CMFLORALS: {
    label: 'CM Florals — St. Charles',
  },
  FINELINE: {
    label: 'Fine Line — St. Charles',
    address: '37W570 Bolcum Rd, St. Charles, IL 60175',
  },
};

function lookupDeliveryCode(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return DELIVERY_CODES[code] ? { code, ...DELIVERY_CODES[code] } : null;
}

// Street addresses for the route screen: built-in business addresses, overridden
// by anything saved on the Route screen (settings.pickup_addresses, keyed by label).
// Jay drops every shipped order at this UPS store (SPEC 8). Keyed by the shipping stop's label.
const UPS_STOP = { label: 'UPS (all shipped orders)', address: '902 S Randall Rd Ste C, St. Charles, IL 60174' };

function pickupAddressMap(saved) {
  const map = { [UPS_STOP.label]: UPS_STOP.address };
  for (const c of Object.values(DELIVERY_CODES)) if (c.address) map[c.label] = c.address;
  return { ...map, ...(saved || {}) };
}

// A pickup stop that someone else delivers: it stays on the Sheet but never on Jay's drive.
function isOffRoute(stop) {
  if (!stop || stop.kind !== 'pickup') return false;
  return Object.values(DELIVERY_CODES).some((c) => c.offRoute && c.label === stop.label);
}

// Everything Jay drives to: houses, pickup points, and the UPS drop-off when anything shipped.
// Off-route pickup points (someone else delivers) are not on his drive.
function isDriveStop(stop) {
  return ['local_delivery', 'pickup', 'shipping'].includes(stop?.kind) && !isOffRoute(stop);
}

module.exports = { isDriveStop, UPS_STOP, DELIVERY_CODES, lookupDeliveryCode, pickupAddressMap, isOffRoute };
