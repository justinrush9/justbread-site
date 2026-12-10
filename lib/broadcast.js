/**
 * Notice to all subscribers (SPEC.md 9d), written by Jay, optionally pausing
 * every active subscription until a Thursday at the same time (6d controls).
 */

const { query } = require('../db/client');
const { sendEmail, alertAddress } = require('./email');
const tpl = require('./emailTemplates');

async function recipients() {
  const { rows } = await query(
    `SELECT DISTINCT ON (lower(customer_email)) stripe_subscription_id, customer_email, customer_name
     FROM subscriptions
     WHERE status IN ('active', 'trialing', 'past_due') AND customer_email IS NOT NULL
     ORDER BY lower(customer_email), updated_at DESC`,
  );
  // Standing (barter) customers with an email on file are on the list too. They have no
  // Stripe subscription, so a pause never applies to them.
  const { rows: standing } = await query(
    `SELECT DISTINCT ON (lower(email)) email AS customer_email, name AS customer_name
     FROM standing_orders
     WHERE email IS NOT NULL AND email <> '' AND NOT paused
       AND (end_date IS NULL OR end_date >= (now() AT TIME ZONE 'America/Chicago')::date)
     ORDER BY lower(email), updated_at DESC`,
  );
  const have = new Set(rows.map((r) => r.customer_email.toLowerCase()));
  for (const r of standing) if (!have.has(r.customer_email.toLowerCase())) rows.push({ stripe_subscription_id: null, ...r });
  return rows;
}

async function sendTest(subject, body) {
  const to = await alertAddress();
  const t = tpl.broadcast(`[TEST] ${subject}`, body, 'Justin');
  return sendEmail({ type: 'broadcast', dedupeKey: `broadcast-test:${Date.now()}`, to, customer: false, ...t });
}

async function sendBroadcast({ subject, body, pauseUntil }, { stripe, skipUntil } = {}) {
  if (!subject || !body) throw new Error('Subject and message are both needed.');
  const list = await recipients();
  const greetings = await require('./settings').get('notice_greetings', {});
  const { rows: [b] } = await query(
    `INSERT INTO broadcasts (subject, body, recipients_count, pause_until, sent_at) VALUES ($1, $2, $3, $4, now()) RETURNING id`,
    [subject, body, list.length, pauseUntil || null],
  );
  const result = { broadcast_id: b.id, recipients: list.length, sent: 0, held: 0, failed: 0, paused: 0, pause_errors: [] };
  for (const r of list) {
    await new Promise((ok) => setTimeout(ok, 250)); // Resend allows 10 requests a second
    if (pauseUntil && r.stripe_subscription_id) {
      try { await skipUntil(stripe, r.stripe_subscription_id, pauseUntil); result.paused += 1; } catch (err) { result.pause_errors.push({ name: r.customer_name || r.customer_email, error: err.message }); }
    }
    const s = await sendEmail({
      type: 'broadcast', dedupeKey: `broadcast:${b.id}:${r.customer_email.toLowerCase()}`, to: r.customer_email,
      customer: true, approved: true, broadcastId: b.id, ...tpl.broadcast(subject, body, greetings[r.customer_email.toLowerCase()] || r.customer_name || null),
    });
    if (s.status === 'sent') result.sent += 1; else if (s.status === 'failed') result.failed += 1; else if (s.status === 'held') result.held += 1;
  }
  return result;
}

/** One notice to one address (a customer who is not on the list, or who needs different wording). */
async function sendOne({ to, name, subject, body }) {
  if (!to || !subject || !body) throw new Error('Address, subject and message are all needed.');
  const { rows: [b] } = await query(
    `INSERT INTO broadcasts (subject, body, recipients_count, pause_until, sent_at) VALUES ($1, $2, 1, NULL, now()) RETURNING id`,
    [subject, body],
  );
  return sendEmail({
    type: 'broadcast', dedupeKey: `broadcast:${b.id}:${String(to).toLowerCase()}`, to, customer: true, approved: true,
    broadcastId: b.id, ...tpl.broadcast(subject, body, name || null),
  });
}

module.exports = { recipients, sendTest, sendBroadcast, sendOne };
