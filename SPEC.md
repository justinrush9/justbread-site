# JustBread Order System: Spec

> **This file is the source of truth for the order and delivery system.**
> Change this spec first, then the code. If code and spec disagree, the spec
> wins until Jay says otherwise. Every feature below has acceptance criteria;
> a feature is done only when all of them pass.
>
> Status legend: **[DONE]** built and live, **[BUILT]** code exists but not
> switched on, **[TODO]** not built, **[OPEN]** waiting on a decision.

Last updated: 2026-10-30

---

## 1. Purpose

Replace the hand-kept weekly spreadsheet. Every Thursday, Jay should be able to
open one screen and see exactly what to bake, where every loaf goes, and who
needs attention, without cross-checking Stripe or his email.

This is a new build. The database is not in use today; it goes live on a
chosen Monday (section 3) and starts empty from that date.

## 2. Core rules

These are decided. Everything else in this spec follows from them.

1. **The payment is primary.** A payment creates the order; the order
   determines the delivery. Nothing is scheduled that hasn't been paid for,
   except manual and standing orders (section 6), which Jay enters himself,
   and expected renewals (rule 5), which are known in advance.
2. **One payment = one delivery.** Billing cadence and delivery cadence always
   match: weekly pays weekly, every-other-week pays every two weeks, monthly
   pays monthly (one delivery per month), one-time pays once. No plan bills on
   one cadence and delivers on another.
3. **Everything is delivered Thursday.** Local delivery, pickup points, and
   shipping (ships Thursday via UPS Ground, arrives Friday). Exception: Jay
   can move one week's delivery day (holidays, section 7f). Internally the
   week is still keyed by its Thursday.
4. **New payments: cutoff Tuesday 12:00 PM Central.** A one-time order or a
   new subscription's first payment at or before the cutoff goes on that
   week's Thursday; after it, the next Thursday. Jay handles capacity edge
   cases by hand. (Implemented in `lib/fulfillment.js`.)
5. **Renewals: delivered the Thursday of the week they charge, if they charge
   by Thursday 12:00 PM Central.** A renewal's date is set by Stripe weeks in
   advance, so the system knows it's coming and counts it before the charge
   happens (an "expected" entry, section 4c). A renewal due Monday through
   Thursday noon goes on that week's Thursday; one due Thursday after noon
   through Sunday goes on the next Thursday.
6. **Weekly and every-other-week renewals charge Monday morning** (6:00 AM
   Central), so the money is in hand, and declines and cancellations are
   known, before the Tuesday starter work begins. See section 4a.
7. **Monthly renewals keep their calendar date** (e.g. the 9th of every
   month), whatever weekday it falls on. Rule 5 places them. See section 4b.
8. **A declined payment still appears on the sheet, flagged.** Jay decides
   whether to deliver, retry, or contact the customer.
9. **Stripe write scope (exception to the CLAUDE.md safety contract).** The
   app may change existing subscriptions only in these ways:
   - set `trial_end` (with `proration_behavior: none`) to move the next
     renewal date (sections 4a and 4b). "Trial" is only Stripe's name for
     "don't bill again until this date." Nobody gets a free delivery;
   - set or clear `pause_collection` to skip or resume deliveries
     (section 6d).

   Nothing else: never prices, items, quantities, customers, or
   cancellation/deletion. Refunds are done by Jay in Stripe and synced back
   (section 5).
10. **Anything that writes to Stripe is proven first** in Stripe test mode
    with test clocks, covering the cases listed in its section, before it
    runs against live data.

## 3. Go-live (infrastructure)

| Item | Status | Notes |
|---|---|---|
| Postgres (Neon via Vercel), `orders` table, Stripe webhook | [BUILT] | Exists, but the database is not in use |
| Schema in section 12 applied | [TODO] | Run once at go-live |
| `CRON_SECRET` env var | [TODO] | Without it the daily cron (reconcile, standing-order freeze, renewal sync) doesn't run |
| Webhook endpoint enabled and subscribed to every event in sections 5 and 9c | [TODO] | `www.` URL (see CLAUDE.md). The endpoint currently receives events but its inserts fail on missing columns; Stripe may disable it after repeated failures, so check it's enabled at go-live |
| Stripe failed payments: **Manage failed payments → Card payments → Manage**: Smart Retries, up to 3 retries within 5 days; **"If all retries for a payment fail: cancel the subscription"** | [DONE] 2026-10-30 | Jay, in Dashboard → Settings → Billing → Subscriptions and emails. A weekly sub declined Monday is cancelled by Saturday, before the next Monday renewal can create a second invoice |
| Stripe customer emails | [DONE] 2026-10-30 | ON: expiring cards, card payment failures, hosted link for payments needing confirmation. OFF: trial-ending reminder and "trial over" statement message (`trial_end` is only used to set renewal dates, rule 9), upcoming-renewal emails (weekly subscribers would get one every week). Payment method updates: Stripe-hosted page; subscription management link: Stripe customer portal |
| Google Cloud project `justbread-routes`, Routes API, key `justbread-server` restricted to Routes API only, in Vercel as `GOOGLE_ROUTES_API_KEY` (Production + Preview) | [DONE] 2026-11-03 | On Google's 90-day free trial: it cannot charge the card until Jay upgrades |
| Google $5/month budget, email alerts at 50/90/100%, savings unchecked so it tracks real cost | [DONE] 2026-11-03 | Spend-cap enforcement isn't offered for Maps/Routes, so alerts only |
| Google daily quota: ComputeRoutes per day = 150, ComputeRouteMatrix per day = 0 | [TODO] at trial upgrade | Google blocks quota edits during the free trial. Until then the app's own 150/day counter (section 8) is the cap |
| Stripe billing mode | Decided | Classic. The site's Stripe library pins an API version older than 2025-09-30, so API-created subscriptions are classic. Test clocks (rule 10) run in classic mode; changing modes or upgrading the Stripe library means re-running them |
| Legacy $35/mo every-other-week subs moved to current prices | Partly done | Jessica and Toni still pending; see CLAUDE.md |

**Go-live date:** Tuesday, December 1, 2026 (Jay, Dec 1). The first Sync from Stripe looks back 30 days so this week's renewals and orders are all present.

**Acceptance:** from the go-live date on, every Stripe payment has an order
row, and a manual "Sync from Stripe" adds nothing new (the webhook missed
nothing).

## 4. Billing timing and renewals [BUILT, verified on test clocks]

### 4a. Weekly and every-other-week: Monday renewals

**Existing subscriptions** (renew Wednesdays today, after the Oct 21 restart):
1. **Jay emails subscribers first**, telling each one their switchover date
   and that nothing changes about price or delivery day. (Claude drafts.)
2. On or after the notice, each subscription's next renewal is moved to its
   switchover Monday, 6:00 AM Central, with `trial_end` and no proration.
   Weekly: the first Monday after their last Wednesday charge. Every other
   week: the Monday of their next delivery week. No double charge for any
   Thursday, no skipped Thursday.
3. Done once, by a script Jay reviews. The per-subscription table
   (customer, cadence, last charge, switchover Monday, Thursday it pays for)
   is written into this section before the script runs.

**New subscriptions: charged at signup.** Checkout charges the first delivery
in full, as it does today (that week's Thursday if before the Tuesday
cutoff, otherwise the next). When that first payment arrives
(`invoice.paid`, `billing_reason = subscription_create`), the webhook sets
`trial_end` to the Monday of the *next* delivery week, 6:00 AM Central (one
week after the first delivery for weekly, two for every-other-week). Every
renewal after that is a Monday.

- Must never charge twice for the same Thursday.
- Stripe shows these subscriptions as `trialing` until the first Monday. All
  code treats `trialing` the same as `active`.
- Renewal times are stored as timestamps, so they shift an hour with
  daylight saving (5:00 or 7:00 AM). Both are still before the cutoff; no
  correction needed.

**Test clock cases (rule 10):** signups on Monday 9 AM, Tuesday 11:59 AM,
Tuesday 12:01 PM, and Saturday, for weekly and every-other-week. For each:
one charge per Thursday, first renewal on the right Monday. Also check what
the customer portal and Stripe receipts say during the `trialing` window; if
it reads as a free trial to a customer, stop and revisit before going live.

**Acceptance:** for every active weekly and every-other-week subscription,
Stripe's next renewal is a Monday, and that renewal lands on the Thursday of
the same week.

### 4b. Monthly

No change to billing. Monthly subscriptions renew on their calendar date,
and rule 5 places each renewal. Worst case, a renewal due Thursday afternoon
is delivered 7 days later; most are 0 to 3 days. New monthly signups follow
the Tuesday cutoff for their first delivery (rule 4), like any new payment.

### 4c. Expected renewals

- The app keeps each subscription's **next renewal time** from Stripe
  (section 12, `subscriptions`), updated by webhook and by the daily cron.
- Any renewal that rule 5 places on a Thursday shows on that Thursday's
  sheet and production schedule **before it charges**, tagged
  **Expected (charges Wed)**.
- When it charges, the expected entry becomes the paid order: one entry, no
  duplicate.
- If it declines, it stays, tagged Declined (rule 8).
- If the subscription is cancelled, paused, or skipped before the charge,
  the expected entry disappears (or shows greyed as **Skipped**; see 6d).
- **Placing a renewal:** an invoice with `billing_reason = subscription_cycle`
  is placed by rule 5 using the renewal's scheduled time. Every other paid
  invoice (first payment, a resume or anchor change that charges) is placed
  by rule 4.

**Acceptance:** a monthly renewal due Wednesday shows as Expected on that
Thursday's sheet on the Monday before, counts in the Tuesday starter
numbers, and turns into one paid entry when Stripe charges it.

## 5. Payment events

The webhook (`api/webhook.js`) and the daily reconcile (`api/reconcile.js`)
share one implementation in `lib/orderProcessing.js`. They handle:

| Stripe event | Effect | Status |
|---|---|---|
| `checkout.session.completed` | One-time order row, `payment_status = paid` | [BUILT] |
| `invoice.paid` | Subscription order row, `payment_status = paid`, placed per 4c | [BUILT], placement [TODO] |
| `invoice.payment_failed` | Order row for that delivery, `payment_status = declined` | [TODO] |
| `invoice.paid` after a decline (retry succeeds) | Same row flips to `paid`; the flag clears automatically | [TODO] |
| `charge.refunded`, full refund | Order marked `refunded`: off the sheet, out of loaf and sales totals, alert raised | [TODO] |
| `charge.refunded`, partial | Order stays, flagged "Partly refunded $X"; Jay adjusts loaves by hand if needed (6c) | [TODO] |
| `customer.subscription.created/updated/deleted` | Updates the `subscriptions` mirror (next renewal, pause, scheduled cancel, ended) | [TODO] |

Rules:
- One invoice produces at most one order row (`stripe_invoice_id` unique),
  whether it first arrives as failed or paid.
- The reconcile can replay events out of order, so: a `paid` row never goes
  back to `declined`; a `refunded` row never goes back to `paid`.
- `fulfillment_date` is set once, when the row is created, and never
  recalculated when a retry later succeeds.
- **When Stripe gives up on retries** and cancels the subscription: the
  declined entries keep their Declined tag, the subscription is marked ended
  ("after failed payment"), an alert is raised, it appears under
  Cancellations (9c), and no further expected entries are created.

**Acceptance:** a renewal with a declined card shows on its Thursday with a
red Declined tag; if Stripe's retry later succeeds, the same entry turns paid
without creating a second row. A full refund removes the order from the
sheet and totals.

## 6. Orders and subscriptions Jay manages [BUILT]

Manual and standing orders are entered from the admin app, are $0 in the
system, never touch Stripe, and are excluded from sales totals and from the
`/admin` payment log.

### 6a. One-time manual order
For people who contact Jay directly.

Fields: name, loaves, delivery method (local delivery, pickup point, or
shipped), address (required for local delivery and shipped), pickup point
(required for pickup), email (optional), phone (optional), Thursday it goes
on, paid/unpaid, note.

### 6b. Standing order (barter)
Recurring arrangements, e.g. "2 loaves to the coffee shop every week."

Fields: everything in 6a, plus frequency (every week or every other week),
start date, optional end date.

Behavior:
- Appears automatically on every matching Thursday from the start date until
  the end date or until Jay ends it.
- Jay can **skip a single week** without ending it.
- Jay can **pause** and **resume** it.
- Every-other-week standing orders alternate from their start date.
- **Future Thursdays are calculated, not stored.** Each sheet and schedule
  works out its standing orders from the current rules, so editing a standing
  order (loaves, address, frequency) changes every future Thursday at once,
  and nothing can go out of date. A row is stored only when something happens
  to one Thursday (skipped, delivered, note added), and every past Thursday is
  frozen by the daily cron with the values it had, so later edits never
  rewrite history.

**Acceptance:** a weekly standing order created today appears on every
Thursday sheet from its start date on; skipping one week removes it from only
that Thursday; ending it removes it from all later Thursdays and none earlier;
changing its loaves from 2 to 3 changes every future Thursday and no past one.
**Automated tests** (fixed dates, run before every deploy that touches this
logic): weekly, every-other-week alternation across a month boundary, skip,
pause and resume, end date, an edit partway through, and a past Thursday
staying frozen after an edit.

### 6c. Editing a single order
For any order on a sheet (Stripe, manual, or standing):
- **Move** it to another Thursday
- **Change its loaves** for that delivery only
- **Cancel** that delivery (removes it from the sheet and counts). For a paid
  Stripe order this does not refund; Jay refunds in Stripe and section 5
  syncs it.
- **Edit** address, phone, or note

Every change is kept in the order's history (what changed, old value, when).
Edits never write to Stripe.

### 6d. Subscription controls (writes to Stripe, rule 9)
From a subscriber's entry or a Subscribers screen:
- **Skip this week:** no charge and no delivery for one upcoming Thursday.
- **Skip until [date]:** no charges or deliveries until that date.
- **Resume:** ends a skip or pause early.

Implemented with `pause_collection` (`behavior: void`, `resumes_at` set past
the skipped renewal); resume clears it. A skip only applies to renewals that
haven't charged yet. If that Thursday is already paid, the button says so and
offers cancel-this-delivery (6c) plus a refund in Stripe. Skipped Thursdays
show greyed as **Skipped** and don't count.

Changes Jay makes directly in Stripe, or customers make in the portal, sync
back through `customer.subscription.updated` and look the same in the app.

**Test clock cases (rule 10):** skip one week for weekly and every-other-week
(no charge that Monday, normal charge the next due Monday, anchor unchanged);
skip until a date three weeks out; resume early; a monthly skip.

**Acceptance:** tapping Skip this week on a weekly subscriber produces no
charge that Monday, shows Skipped on that Thursday, and the next Monday
charges normally.

## 7. Bake sheet [BUILT, needs Jay's phone check]

One screen per Thursday. Jay picks the Thursday (defaults to the next upcoming
one with orders).

### 7a. Summary (top of screen)
- **Total loaves to bake**, broken out as **ordered + extras** (baker's dozen,
  see 9b), e.g. "26 to bake: 24 ordered + 2 extra". Ordered includes
  expected renewals, noted as "includes 3 expected".
- Loaves for **local delivery**, **pickup**, and **shipping** (ordered loaves
  only; extras are not assigned to a stop)
- **Delivery stops:** one per unique local delivery address, plus one per
  pickup point that has orders, plus **one** for all shipping combined (all
  shipped loaves go out at a single UPS stop). Two orders to the same address
  are one stop.
- Count of **declined** orders, and count of **manual / standing** orders
- **Stops done vs. total**

### 7b. Each order entry shows
- Customer name and loaf count
- Source tag: **Subscription**, **One-time**, **Manual**, or **Barter**
- Status tags where they apply: **Expected (charges Wed)**, **Declined**
  (with a "resolved" action that clears the flag once Jay has handled it),
  **Partly refunded $X**, **Skipped** (greyed, not counted)
- 📍 **Map** link: opens the delivery address in Google Maps. The address
  itself is **not** displayed. (Local delivery only. Pickup entries show the
  pickup point name.)
- **Shipped entries show the full address**, laid out so it can be copied
  straight into Pirate Ship (with a one-tap copy button), until shipping is
  automated.
- ✉️ **Email** link: opens a new email to the customer (when an email exists)
- 📞 **Call / Text** links (only when a phone number exists)
- Note, if one was entered
- Edit actions (6c) and, for subscribers, skip controls (6d)

### 7c. Delivered
**Delivered belongs to the stop, not the order.** Each stop has one ✓
Delivered checkbox; ticking it marks every order at that stop delivered.
Saved on the server, so it survives closing the app.

### 7d. Grouping and order
Grouped by delivery method: Local Delivery, Pickup (sub-grouped by pickup
point with subtotals), Shipped. Local delivery entries are listed in route
order (section 8).

### 7e. Print
A print button producing a clean one-page bake-day sheet. [BUILT, to be
updated for the new fields]

**Acceptance:** for a Thursday with known orders, the summary numbers match a
hand count; every local delivery entry's Map link opens the right address;
no full street address is visible for local delivery entries; shipped
entries show a copyable full address; ticking a stop with two orders marks
both delivered.

### 7f. Moving a week's delivery day (holidays) [BUILT]

Decided Nov 9: Thanksgiving week delivers **Wednesday Nov 25** instead of
Thursday Nov 26.

- On the Schedule screen, a week can be set to deliver on Tuesday,
  Wednesday, Thursday (default) or Friday of that same week. Stored in
  `week_overrides.delivery_date`. Every order, stop and production record
  stays keyed by the week's Thursday, so nothing moves in the database.
- Everything that shows a date shows the delivery day instead: week chips,
  the Sheet, Route, Schedule, and customer emails.
- **Production moves with it.** Starter feeds, mix and bake each happen the
  same number of days before delivery as usual (Wednesday delivery: feeds
  Monday, mix Tuesday, bake Wednesday).
- **New-order cutoff moves earlier with it, never later.** Normal cutoff is
  Tuesday noon, two days before delivery. For an earlier delivery day the
  cutoff is noon two days before that day (Wednesday delivery: Monday noon).
  New orders after it go to the following week. A later delivery day (Friday)
  keeps the normal Tuesday noon cutoff.
- **Renewals are not moved.** Rule 5 placement is unchanged, so no
  subscriber gets two loaves one week and none the next. A renewal that
  charges after that week's delivery (for example a Wednesday afternoon
  renewal in Thanksgiving week) is still on that week's sheet as an expected
  entry and is delivered before the charge, the same as any expected entry.
- **Shipping** goes out on the delivery day. Thanksgiving week: ships
  Wednesday, arrives Friday (UPS does not deliver on Thanksgiving).
- Skip buttons, standing orders and extras are unchanged.
- Customers are told by the notice to all subscribers (9c); the public
  order page still says Thursday.

### 7g. Closed weeks (Christmas) [BUILT Dec 10]

Decided Dec 10: Thursday Dec 24 is closed (Jay is travelling). The Dec 31
week delivers Wednesday Dec 30 (7f).

- A week can be closed from the Schedule screen (stored in the
  `closed_weeks` setting). No bread is placed on a closed week: new orders,
  first payments and renewals that would land on it go to the next open week,
  and standing orders (6b) skip it. Reopening restores normal behavior.
- Automated emails state the real delivery date, so a customer ordering after
  the Dec 15 noon cutoff is told Wed Dec 30.
- Temporary holiday notices, shown only through Dec 31 2026: a yellow banner
  on the home, order and order-confirmed pages, and one extra line in order
  confirmation emails.

## 8. Delivery route [BUILT, needs Jay's phone check]

- **Start and end at home**, every time. Home address is stored as a setting
  (not hard-coded).
- **Stops are ordered by Google route optimization** (Routes API,
  `optimizeWaypointOrder`), from home, through every local delivery address
  and pickup point for that Thursday, back home. The local delivery list on
  the sheet is shown in that optimized order.
- The optimized order is computed **once per Thursday** and stored; it is only
  recomputed when Jay taps "Re-optimize" or the stop list changes. Opening the
  sheet does not call Google.
- **Primary flow: stop by stop.** Stops are listed numbered (1, 2, 3, ...) in
  the optimized order. Each stop has a **Navigate** button that opens the
  Google Maps app on Jay's Android phone straight into turn-by-turn driving
  directions to that stop.
- **One tap per stop:** a **"Delivered, next stop"** button ticks ✓ on the
  current stop and immediately opens Maps to the next one.
- **Coming back to the app:** Android may close the app in the background,
  so position is never kept only in the browser. Whenever the app opens or
  reloads, it lands on the same Thursday with all checkmarks intact and the
  next undelivered stop highlighted and scrolled into view, read from the
  server. The login lasts 30 days on the device, so a reload mid-route never
  asks for the password.
- After the last stop, Navigate goes home.
- **Hand off (helper deliveries).** Any stop can be handed off: it leaves
  Jay's remaining route and shows "With helper" on the sheet and route, and
  no customer email is sent. When the helper confirms, Jay ticks it
  Delivered, which sends the Delivered email then. Undo puts it back on
  Jay's route.
- **Re-plan from here.** One tap re-optimizes only Jay's remaining stops
  (not delivered, not handed off), starting from the phone's current
  location and ending at home. If location is unavailable or refused, it
  starts from the last stop Jay delivered, or home if none. Completed and
  handed-off stops keep their place at the top of the list. Uses one Google
  request and counts toward the daily cap like any other.
- **Secondary: "View whole route"** opens Google Maps with every stop loaded
  in the optimized order, for an overview before leaving or for following the
  whole loop in Maps. If the stops exceed what one Google Maps link can hold,
  it is split into consecutive legs, each its own button.
- The UPS shipping stop is not part of the drive route unless Jay adds it.

**Cost guardrails (required):**
- The Google API key lives only on the server (Vercel env var), never in the
  browser, and is restricted to the Routes API.
- A hard **daily request quota** of **150 requests/day** set in Google Cloud
  (blocked during Google's free trial; set at upgrade, see section 3).
  Sized so the absolute worst case (a bug hitting the cap every day for a
  month = 4,500) still stays inside Google's 5,000 free requests/month.
  Normal use is a few requests a week. One request optimizes a whole route,
  so request volume does not grow with the number of customers.
- **The app counts its own Google calls** and stops itself at 150/day, as a
  second layer under Google's quota.
- **If optimization is unavailable** (daily cap reached, Google error, or more
  stops than one request can optimize), the sheet shows a clear red notice
  saying why, and falls back to ordering stops by zip and street so the route
  still works. It never fails silently.
- The bake sheet shows a small usage line (e.g. "Route optimizations this
  month: 6 of 5,000 free").
- **Stop limit:** Google caps how many stops one optimization request can
  handle. Confirm the exact number at build time. If a Thursday ever exceeds
  it, the sheet says so in advance (when the stop count passes the limit, not
  on the morning of delivery), and the route is optimized in two halves.
- A Google Cloud **budget alert** at $5/month. [DONE]
- Expected cost at Jay's volume: $0 (well inside Google's monthly free
  usage; see change log for the pricing checked).

**Acceptance:** on Jay's Android phone, with the app installed: stops appear
in the order Google's optimization returned; Navigate opens Maps in
turn-by-turn directions to that stop; "Delivered, next stop" checks the stop
off and opens Maps to the next one; force-closing and reopening the app shows
the next stop highlighted with all checkmarks kept and no login prompt;
"View whole route" shows the full loop from home back to home.

## 9. App form [BUILT, needs Jay's phone check]

The admin pages (orders, bake sheet, add order, standing orders,
subscribers, alerts, cancellations) become an **installable web app** (PWA):
added to Jay's Android home screen once, then opens full screen with its own
icon. Same code and hosting as the site; no app store. Must be usable
one-handed on a phone at the delivery stops (large tap targets, no
horizontal scrolling).

Not needed: offline mode, a native Android app.

**Acceptance:** on Jay's phone, "Add to Home screen" produces a JustBread icon
that opens the bake sheet full screen, still behind the admin password.

## 9b. Production schedule [BUILT, verified against the desktop app]

The weekly production scheduler (today a separate desktop app,
`scheduler/justbread_scheduler.py`) moves into this app and is **fed by the
orders**, instead of Jay typing loaf counts in by hand.

- **Input:** total loaves for each Thursday, taken from the bake sheet
  (paid, expected, declined-but-delivering, manual, and standing orders;
  not skipped, cancelled, or refunded), plus extras (below), plus the bake
  **start time**.
- **Extras, baker's dozen:** 1 extra loaf for every 12 ordered, i.e.
  `floor(ordered / 12)` (12 ordered -> 13 baked, 25 ordered -> 27 baked,
  11 ordered -> 11 baked). Shown separately from orders on the schedule and
  bake sheet ("24 ordered + 2 extra = 26 to bake"). Jay can override the
  extra count for a given week.
- **Start time:** the bake-day timeline is built **forward from when Jay
  starts on bake day** (Thursday), not backward from a finish time. Default
  **7:00 AM** (oven on), stored as a setting; Jay can change it for any single
  week without changing the default. Packaging and "done" times are
  calculated from it and shown on the schedule.
- **Fridge time stays fixed** at 2:00 PM the day before bake, whatever the
  start time. An earlier start just shortens cold time, which is the slowest
  ferment phase; no warning is shown.
- **Starter feed before the cutoff (buffer):** the Tuesday early-morning
  starter work is sized for the loaves known at that moment (orders, expected
  renewals, and baker's dozen extras) **plus a buffer** of 2 loaves (a
  setting, editable). At the Tuesday PM feed, after the noon cutoff, the
  schedule recalculates for the final count and tells Jay the exact amounts
  to use. Any buffer starter left unused is shown as surplus; if late orders
  exceed the buffer, the schedule flags it in red.
- **Output (same as the desktop app today):** a day-by-day schedule for the
  week: starter pull and feeds, dough timeline (mix, salt, folds, laminations,
  rest, preshape, shape, into fridge), bake timeline (oven on, each batch of
  4 in, packaging, done), and a shopping/supply list (flour bags, water
  gallons, salt boxes, starter grams).
- **Split the dough into identical mixes (Dec 2026):** the Wednesday dough card
  has a "Split the dough into 1 to 6 mixes" choice. Every mix is the same
  recipe: loaves per mix = `ceil(total / mixes)`, so the batches make up to
  `mixes - 1` loaves over the week's count (57 loaves in 2 -> two mixes of 29 =
  58, one over). Each mix shows flour in bags and water in gallons with the
  leftover grams, worded like the week's supply list ("2 bags (1 bag +
  4,710g)"), plus salt and starter in grams; there is no all-mixes total.
  It uses the same editable per-loaf grams. If extra
  mixes would be empty, the mix count drops. Display only: times, starter
  feeds and the supply list still run on the week's count. The choice is
  remembered per browser.
- **All recipe and timing math is ported unchanged** from the desktop app:
  125g starter, 350g flour, 243g water, 12g salt per loaf; batches of 4;
  dough steps and oven timings as in the current constants; dough into the
  fridge by 2:00 PM the day before bake. These constants live in one
  settings place, editable by Jay, not scattered through code.
- The schedule **updates automatically** when orders change. Once a
  production step has started, the schedule shows the count it started with
  and flags any later change (e.g. "2 orders arrived after the starter feed").
- Printable, like the desktop app's PDF.
- The desktop app stays as the fallback until this one is proven.

**Acceptance:** for the same loaf count, with the desktop app's done-by time
set to the done time this schedule calculates from its start time, the two
match to the minute and gram. The extras and buffer math matches the
examples above.

## 9c. Notifications, Alerts, and Cancellations [BUILT, needs Jay's phone check]

Runs entirely on the server from Stripe webhooks. No Claude session and no
per-event approval is involved: once set up, Stripe notifies the site and the
site notifies Jay.

Jay is notified when:
| Event | Stripe signal | Notification says |
|---|---|---|
| Subscriber schedules a cancellation (in the portal) | `customer.subscription.updated` with `cancel_at_period_end` turning true | Name, plan, loaves, the date it ends, last delivery date, reason/comment if they gave one |
| Subscription actually ends | `customer.subscription.deleted` | Name, plan, loaves, how it ended (customer, failed payment, Jay), "removed from future sheets" |
| Subscriber undoes a scheduled cancellation | `customer.subscription.updated`, `cancel_at_period_end` back to false | Name, "staying" |
| Subscriber pauses / resumes (portal) | `customer.subscription.updated`, `pause_collection` set / cleared | Name, resume date if any |
| Payment declined | `invoice.payment_failed` | Name, amount, which Thursday it affects (same event as section 5) |
| Refund | `charge.refunded` | Name, amount, full or partial, which Thursday |

- Every notification is also kept in an **Alerts** list in the app, so nothing
  is lost if a notification is missed. Jay can mark alerts read.
- **Cancellations tab:** every scheduled cancellation and every ended
  subscription from the last 60 days, newest first: name, plan, loaves,
  scheduled-end or ended date, how it ended, and the customer's reason or
  comment. For a quick check without scrolling Alerts.
- Notifications must not repeat for the same event (Stripe may resend).
- The webhook endpoint must be subscribed to the events above (uses the
  `www.` URL; see CLAUDE.md).
- **Delivery: both.** Every alert goes out as (1) a **push notification** to
  Jay's Android phone from the installed app, and (2) an **email** to Jay via
  a transactional email service, which will be reused for the customer emails
  in "Later". If push fails or isn't set up on a device, email still goes
  out; neither depends on the other.
- Setup Jay does once: allow notifications when the app asks; create the
  email service account and add its key to Vercel (steps provided at build).

**Acceptance:** cancelling a test subscription in the portal produces one
notification within a minute, one entry in Alerts, and one row in
Cancellations; Stripe resending the same event produces no duplicate.

## 9d. Customer emails [BUILT, held until Jay approves the wording]

Sent by the site through the same transactional email service as Jay's
alerts (9c). Plain, short, written in Jay's voice (no em dashes). Every email
names the Thursday and where the bread is going. Stripe's own receipts stay
on and are unchanged; these are in addition.

| Email | Sent when | Says | Can opt out? |
|---|---|---|---|
| **Order confirmation** | A new order is paid: a one-time order, or a subscription's first payment. **Not** on renewals (Stripe's receipt covers those). | Which Thursday it arrives; where (their address, the pickup point name, or "ships Thursday, arrives Friday"); loaves; for subscribers, the cadence, that renewals charge Monday mornings (monthly: on their date), and the link to manage | No |
| **Delivered** | Jay ticks Delivered on their stop (7c). | Local: "Your bread is at your door." Pickup: "Your bread is at [pickup point]." | **Yes** |
| **Shipped** | Jay ticks the shipping stop. | Shipped today via UPS Ground, arrives Friday. (Tracking number added with shipping automation, section 11.) | **Yes** (same switch as Delivered) |
| **Change confirmation** | A skip, skip-until, pause, resume, scheduled cancellation, or ended subscription, whether made by Jay in the app (6d) or by the customer in the portal. Also when Jay moves or cancels a single delivery (6c). | What changed and the next delivery date (or the last one, for a cancellation) | No |
| **Notice to all subscribers** | Jay writes one from the app. | Jay's message. For closures and schedule changes. Optional on the same screen: pause every active subscription until a date (uses 6d), so the notice and the pause go out together. | No |

Rules:
- **One opt-out, for Delivered and Shipped only**, on by default. Every
  Delivered and Shipped email has a one-click "stop these emails" link in the
  footer, with no login (a signed link per customer). The same switch is on
  `/manage`. The other emails only go out when something actually happened,
  so they always send.
- **Never twice:** each email is sent at most once per order and type
  (unticking and re-ticking Delivered does not resend). Webhook resends never
  resend an email.
- **No email** for manual or standing orders unless the order has an email
  address; Barter entries never get emails.
- A failed send never blocks anything else (ticking Delivered still saves);
  it shows as a small warning on that entry and is retried by the daily cron.
- Customers reply to Jay's own address (reply-to), not a no-reply address.
- Sending address on `justbread.shop`, with the domain records (SPF/DKIM)
  the email service requires, so emails don't land in spam. Jay adds them
  once in Vercel's DNS (steps provided at build).
- Before going live, Jay approves the final wording of each email.

**Acceptance:** a test one-time order produces one confirmation with the
right Thursday; ticking its stop produces one Delivered email, and
re-ticking produces none; clicking "stop these emails" stops the next
Delivered email and nothing else; a test portal cancellation produces one
change confirmation with the last delivery date.

## 9e. "How did you hear about us" [BUILT]

- Asked on the order-confirmed page, **first-time customers only**: no
  earlier order under the same email (any order created more than a minute
  before this checkout).
- Choices (Jay, Nov 9): Google / internet search, Instagram, Friend or
  family, Another customer, Farmers market, Other (optional text box).
  One tap answers; optional, can be ignored.
- The server checks the checkout session with Stripe (must be real and
  paid) before saving, one answer per checkout.
- Jay sees counts (last 90 days and all time) and the recent answers on a
  "Sources" tab of the Alerts screen.

## 10. Open decisions

| # | Question | Options | Default if undecided |
|---|---|---|---|
| (none open) | | | |

Decided Dec 1 2026:
- Go-live: Tue Dec 1.
- Monday billing switch (4a): **Mon Dec 14**. Subscriber notice goes out
  about Dec 7. Alexandria's subscription is flexible billing mode: run it
  on test clocks before moving it.
- Holiday weeks (7f): **Christmas week (Thu Dec 24) closed**, no bread and
  no charges for anyone that week (pause every subscription through that
  week, via the notice's pause option). **New Year's week delivers Wed
  Dec 30** (one day early; shipped arrives Thu Dec 31).

## 11. Later (not in this phase)

- **Customer self-serve on /manage** (Jay did not answer on Dec 1; assumed
  yes, after go-live): email sign-in link, then skip next delivery, skip
  until a date, pause, resume; card and cancel stay in Stripe's portal.
  Loaf count and frequency changes stay out (outside rule 9).
- Day-before delivery reminder email (not in 9d; revisit once 9d is live)
- Customer-facing view in `/manage`: next delivery and next charge date
- Calendar feed (.ics) of delivery days for Jay's own calendar
- Bake-to-order linking (`bakes` table, still unused)
- **Shipping automation.** Jay ships with **Pirate Ship**, always **UPS
  Ground**, with preset package dimensions and weights for each order size.
  Goal: shipped orders on a Thursday produce ready-to-buy labels in Pirate
  Ship without retyping addresses. Needs: Jay's preset table (loaves ->
  box dimensions + weight), and research into what Pirate Ship accepts
  (API vs. spreadsheet import).

## 12. Data model (for the build)

Anything the build needs to store is listed here. If it isn't here, add it
here first.

### `orders` (existing table) additions
- `source` TEXT: `stripe` | `manual` | `standing`
- `payment_status` TEXT: `paid` | `declined` | `refunded` | `unpaid` (manual) | `n/a` (barter)
- `refunded_cents` INTEGER, default 0 (partial refunds)
- `declined_resolved_at` TIMESTAMPTZ
- `cancelled_at` TIMESTAMPTZ (Jay cancelled this delivery, 6c)
- `history` JSONB (6c change log: field, old value, new value, when)
- `customer_phone` TEXT
- `note` TEXT
- `stop_key` TEXT (which stop this order belongs to on its Thursday; see `stops`)
- `standing_order_id` INTEGER, references `standing_orders`
- `stripe_invoice_id` TEXT, unique when present (one row per invoice; how a
  failed-then-paid invoice updates its own row)
- `stripe_payment_intent_id` TEXT (how a refund finds its order)
- `amount_cents` INTEGER (amount charged; full vs. partial refund)
- `billing_reason` TEXT (Stripe's reason; `subscription_cycle` = renewal, placed by core rule 5)
- `stripe_event_id` and `stripe_customer_id` become nullable (manual and
  standing orders have neither)

### `subscriptions` (new): mirror of Stripe, read-only except via rule 9
`stripe_subscription_id` (PK), `stripe_customer_id`, name, email, phone,
cadence, loaves, delivery method, pickup point, address, status,
`next_renewal_at`, `pause_resumes_at`, `cancel_at_period_end`, `cancel_at`,
`ended_at`, `ended_reason` (`customer` | `failed_payment` | `jay`),
`cancellation_comment`, `updated_at`. Fed by `customer.subscription.*`
webhooks and refreshed by the daily cron. Feeds expected renewals (4c),
subscription controls (6d), and Cancellations (9c).

### `standing_orders` (new)
Name, contact fields, loaves, delivery method, address / pickup point,
frequency, start date, end date, paused flag, note, created/updated times.

### `standing_order_occurrences` (new)
`standing_order_id`, Thursday, state (`skipped` | `delivered` | `frozen`),
the loaves, address, and pickup point it had that day, note. Unique on
(standing order, Thursday). Written only when something happens to that
Thursday, or by the daily cron freezing a past one (6b).

### `stops` (new)
Thursday, `stop_key` (normalized address, pickup point, or `shipping`),
kind, label, `route_position`, `delivered_at`, `handed_off_at`. Unique on (Thursday,
`stop_key`). Holds delivered state (7c) and route order.

### `routes` (new)
Thursday (PK), `computed_at`, `stop_set_hash` (so a change in stops
triggers recompute), `method` (`google` | `fallback`), notice text.

### `production_starts` (new)
Thursday, step (e.g. `starter_am`, `starter_pm`, `mix`), loaves it started
with, `started_at`. Drives the "changed after the starter feed" flags (9b).

### `settings` (new)
Key/value: home address, default bake start time, starter buffer, recipe
and timing constants, fridge-by time.

### `week_overrides` (new)
Thursday (PK), extras override, start time override, `delivery_date`
(null = Thursday; section 7f).

### `referral_sources` (new)
Checkout session id (PK), customer email, source, other text,
`created_at` (section 9e).

### `alerts` (new)
`stripe_event_id` (unique, blocks duplicates), type, subscription id,
message, `created_at`, `read_at`.

### `push_subscriptions` (new)
Push endpoint (unique), keys, device label, `created_at`.

### `customer_email_prefs` (new)
Email (lowercased, unique), `delivery_emails` BOOLEAN default
true, `updated_at`. Backs the 9d opt-out.

### `emails_sent` (new)
Email type, `dedupe_key` (unique, e.g. `delivered:order:123`), recipient,
order id / subscription id / broadcast id, `sent_at`, `status` (`sent` |
`failed`), provider message id. The unique key means nothing sends twice;
failed rows are what the daily cron retries.

### `broadcasts` (new)
Subject, body, recipients count, optional pause-until date, `sent_at`.

### `api_usage` (new)
Date, service (`google_routes`), count. Unique on (date, service). Backs
the app's own 150/day cap and the monthly usage line.

## 13. Change log

- 2026-12-30: Delivery notes (new 9f-style customer field). Local-delivery
  customers (not pickup codes, not UPS) can type an optional note on the order
  page, up to 300 characters ("buzzer 2S, leave at door"). It rides on the
  Stripe metadata (`delivery_notes`, on the session and the subscription), so
  every renewal order gets it too, and it lands in `orders.note`. The Sheet
  already shows `note` on each entry (Jay can still edit it per order); the
  Route shows it on the stop card and in the stop list. No phone number is
  collected (Jay has never needed one). Existing subscribers have no note
  until Jay adds one in the Sheet.

- 2026-12-28: Dough split shows each mix's flour and water as bags and gallons
  plus leftover grams (like the supply list) instead of an all-mixes grams total.

- 2026-12-28: Holiday banner now hides itself at midnight Central starting Thu
  Dec 31 2026 (was Jan 1 2027), right after the Wed Dec 30 deliveries.

- 2026-12-28: Customer-facing copy now states the cutoff. The order page says
  orders placed by noon Tuesday go out that Thursday and later ones the
  following Thursday (core rule 4). The order-confirmed page no longer says
  "this Thursday" or "no other confirmation email"; it points to the emailed
  delivery date. The holiday banner (auto-removes Thu Dec 31 2026 at midnight Central, the day after New Year's week deliveries) now reads: New
  Year's week delivers Wed Dec 30, order by noon Tue Dec 29, later orders go
  Thu Jan 7.

- 2026-12-28: Schedule (9b): added the dough split. Jay mixes the week's dough
  as 2 or more identical smaller batches, so the Wednesday card shows one
  per-mix recipe (loaves rounded up) and the all-mixes total. Display only.

- 2026-12-10: The UPS drop-off (902 S Randall Rd Ste C, St. Charles, IL 60174)
  is a stop on the Route whenever anything shipped that week, placed and
  optimized with the houses and pickup points. Ticking it delivered marks all
  shipped orders shipped (the same tick as the Sheet's Shipped group).

- 2026-12-10: Checkout code HHS (Hoffman Estates Health & Human Services) now
  carries the delivery address, 1900 Hassell Rd, Hoffman Estates, IL 60169,
  and is marked off-route: an employee picks the bread up at Jay's and takes it
  there. It shows on the Sheet as a pickup point (address in the label, for
  Jay's screens only; customer emails drop it) but is never a stop on Jay's
  drive or route. Orders already placed under the old HHS label keep that label.

- 2026-12-10: Expected renewals that would land on a closed week (7g) show on
  the next open week instead (the lookup window is 15 days, not 8). Alerts
  gets `notice_one`: send a notice to one address with its own wording.

- 2026-12-10: Notice emails open with the customer's first name ("Hi Becca,"),
  falling back to "Fellow bread lovers," when no name is on file. A different
  greeting name can be set per address in the `notice_greetings` setting
  (Mendel: "Becca"). Bullet lines ("- ") and line breaks in the message now
  render properly in the email.
- 2026-12-10: The notice to all subscribers (9d) also goes to standing-order
  customers who have an email on file (not paused, not ended), deduped by
  email. They have no Stripe subscription, so the optional pause never
  applies to them. Needed so barter customers such as Mendel get notices.
- 2026-12-10: 7g closed weeks: Dec 24 closed, site banner and confirmation
  email line through Dec 31 2026.

- 2026-12-04: Refund and declined-payment alerts now say "for Wed, Nov 25"
  (the real delivery day, honoring holiday moves) instead of "Thursday Thu,
  Nov 26".
- 2026-12-04: Route screen: "Hand off / Nav / Delivered" labels over the three
  stop buttons; buttons are a fixed width so labels line up on phone and
  desktop, including rows with a helper or already delivered.
- 2026-12-04: Bake sheet shows local delivery and pickup points as one
  "Deliveries" list, in route order once the route is optimized (houses first,
  then pickup points, before that). Shipped stays separate. Pickup stops are
  marked "Pickup point".
- 2026-12-04: Corrected the Dec 3 ECB fix. The old "ECB - Weekly" price says
  nothing about where the customer picks up (Matthew Gacon is Rush Group
  Detailing, Danielle Dambrose is Fine Line), so the drop point for those
  subscriptions comes from `delivery_code` metadata on the subscription, set
  by Jay's request. New delivery code FINELINE (Fine Line — St. Charles). Route: Rush Group Detailing and Fine Line carry built-in street addresses (still delivered by Jay, so they are route stops); an address saved on the Route screen overrides them. Saved orders are corrected
  when the subscription is re-read.
- 2026-12-04: Bug fix. The Monday anchor (4a) now runs once per first invoice
  (marked on the subscription as `anchored_invoice`). The daily reconcile
  re-reads $0 first invoices, which never become order rows, and was putting a
  hand-made replacement subscription's first charge back on Dec 14 after it
  had been set to Dec 2.
- 2026-12-03: Bug fix. Legacy "ECB - Weekly" and "ECB - Every-Other-Week"
  subscriptions ($10 a loaf, no delivery fee) are pickups at Energy City
  Brewing, not shipped. They carry no delivery code in metadata, so they were
  classified as shipped. The two prices now map to the ECB pickup point, and
  orders already saved as shipped are corrected whenever the subscription is
  re-read (sync or daily refresh).
- 2026-12-01 (later): Bug fix. The first-payment Monday anchor (4a) now only
  applies to subscriptions whose first payment came in on or after Dec 1.
  Today's reconcile replayed two older first payments and moved their renewals
  early (before the Dec 14 notice); both were put back on their original
  charge dates. Existing subscribers move only at the Dec 14 switch.
- 2026-12-01: Go-live Dec 1; Monday billing moves to Dec 14; Christmas week
  closed, New Year's week Wednesday; self-serve page queued (section 11).
- 2026-11-09: Added 7f (move a week's delivery day; Thanksgiving delivers
  Wednesday Nov 25) and 9e (how did you hear about us, first-time customers,
  Jay's choices), per Jay.
- 2026-11-03: Added Hand off (helper deliveries, no email until ticked
  Delivered) and Re-plan from here (remaining stops from the phone's location
  to home), per Jay.
- 2026-11-03: Phase 7 built. Email via Resend from "Just Bread"
  <orders@justbread.shop>, replies and Jay's alerts to info@justbread.shop.
  Alerts go by email and push (keys generated and stored in settings).
  Alerts screen: Alerts, Cancellations (60 days), Emails (all 17 drafts,
  on/off switch, notice to all subscribers with test send and optional
  pause). Safeguards: dedupe key per email; automatic customer emails held
  until Jay switches them on; outside production every customer email goes
  to info@ marked TEST (the preview database holds real addresses);
  delivered/shipped honor a signed one-click opt-out; failed sends retried
  by the daily cron (3 tries). Notices Jay writes send even while automatic
  emails are off. The /manage opt-out switch is deferred: the signed link in
  every delivered/shipped email covers it without exposing anyone's
  settings to a typed-in email address.
- 2026-11-03: Phase 5 built: Route screen (current stop card with Navigate
  and "Delivered, next stop", numbered list, whole-route legs of up to 9
  waypoints, Re-optimize, usage line). Google computeRoutes with
  optimizeWaypointOrder, home to home through local stops and pickup points
  (not UPS); stored per Thursday, recomputed only when the stop set changes
  or on Re-optimize; on delivery day the Route screen updates a stale route
  automatically. App-side 150/day counter; ZIP/street fallback with a red
  notice when there's no home address, no key, a Google error, or the cap is
  hit; over 25 stops is optimized in two halves with an advance warning.
  Home address and pickup point addresses are settings entered in the app
  (never in code: the repo is public).
- 2026-11-03: Google Cloud set up for the route (section 3). Vercel: admin
  endpoints consolidated into one function (Hobby 12-function limit); previews
  use their own Neon branch and only a test Stripe key.
- 2026-11-02: Phase 6 built: production schedule ported from the desktop
  app and fed by the bake sheet. Verified by running the desktop app's own
  calculation for 1 to 60 loaves at three start times: identical to the
  minute and gram (tests/unit/production.test.js). Tuesday AM feed sized
  with the buffer and recorded when tapped; PM feed recalculated; red flag
  when late orders exceed the buffer. Defaults editable on the Schedule
  screen.
- 2026-11-02: Phase 4 built: new bake sheet (summary, stops with one
  Delivered tick each, tags, Map / copy address / email / call / text,
  single-order and subscriber actions, add order, print), Standing orders
  screen, installable app (manifest, icon, service worker), 30-day login
  cookie. Checked at phone size in a test browser; Jay's Android check
  pending.
- 2026-11-02: Phase 3 built: manual orders, standing orders calculated per
  Thursday (frozen by the daily cron), single-order edits with history. A
  single-order edit on a standing entry changes loaves or note for that one
  Thursday; to move one, skip it and add a manual order.
- 2026-11-02: Phase 2 verified on Stripe test clocks (13 scenarios: weekly and
  every-other-week signups Mon 9 AM / Tue 11:59 / Tue 12:01 / Sat, skip one
  week, skip until, resume early, monthly skip, Wednesday-to-Monday move):
  every Thursday charged exactly once, renewals at Monday 6:00 AM. Observed:
  setting `trial_end` creates a $0 `subscription_update` invoice (ignored by
  the app); a skipped renewal shows as a void $0 invoice. Still to check by
  hand before go-live: portal and receipt wording during `trialing`.
- 2026-11-02: Phase 1 build: section 12 adds `stripe_payment_intent_id`,
  `amount_cents`, `billing_reason` on orders; `emails_sent` keyed by a
  unique dedupe key; email prefs keyed by email.
- 2026-10-30: Added 9d, customer emails: order confirmation (new orders
  only), Delivered / Shipped notices with a one-click opt-out, change
  confirmations, and a notice to all subscribers with optional pause. Moved
  from Later. Data model: email prefs, sent log, broadcasts.
- 2026-10-30: Stripe settings from Jay's dashboard: retries finish within 5
  days then cancel (the "incomplete for N days" setting is for 3D Secure
  confirmations, not declines); customer email toggles; billing mode classic.
- 2026-10-30: Spec review. Reframed as a new build: database goes live on a
  chosen Monday and starts empty (section 3). Monthly keeps calendar billing;
  renewals are predicted and placed by a new rule (charge by Thursday noon ->
  that Thursday), with Expected entries (4b, 4c, rules 5 and 7). Weekly and
  every-other-week: new signups keep the full first charge at Checkout, then
  the webhook moves the first renewal to a Monday with `trial_end` (4a).
  Existing subscribers are emailed before their switch. Added Stripe write
  scope as an explicit exception to the safety contract (rule 9) and the
  test-clock requirement (rule 10). Added refunds, out-of-order replay rules,
  and handling when Stripe gives up on retries (section 5); Stripe retry
  setting (section 3). Added single-order edits (6c)
  and skip / skip until / resume subscription controls (6d). Standing orders
  are calculated for future Thursdays, not stored (6b), with required
  automated tests. Delivered moved from the order to the stop (7c). Android:
  Navigate opens turn-by-turn; state comes from the server after any reload;
  30-day login (8, 9). Fridge time stays fixed regardless of start time
  (9b). Added Cancellations tab and refund alerts (9c). Full data model
  (section 12).
- 2026-10-27: D8 decided: notifications go out by both push and email.
- 2026-10-27: Added 9c, notifications (cancel scheduled / ended / undone,
  pause/resume, declined) plus an in-app Alerts list. Bake sheet summary now
  shows ordered + extras. Open: D8 (push vs. email vs. both).
- 2026-10-27: Decided D5 (keep Tuesday-noon cutoff; size the early starter
  work with a 2-loaf buffer, recalculate at the PM feed), D6 (baker's dozen:
  floor(ordered/12) extras, overridable per week), D7 (schedule built forward
  from a bake-day start time, default 7:00 AM, editable per week).
- 2026-10-27: Added 9b, production schedule fed by orders (port of the
  desktop scheduler). Open: D5 (cutoff vs. starter timing), D6 (extra
  loaves), D7 (done-by time).
- 2026-10-27: Route flow decided: stop by stop (Navigate per stop, "Delivered,
  next stop" one-tap), with "View whole route" as a secondary overview.
- 2026-10-27: Route guardrails: daily cap 150 (worst case stays free),
  app-side counter, visible notice + zip/street fallback when optimization is
  unavailable, monthly usage line, advance warning if stops exceed Google's
  per-request limit.
- 2026-10-27: Decided D1 (route starts and ends at home), D2 (delivered
  checkbox: yes), D3 (stops ordered by Google route optimization). Shipped
  entries show the full, copyable address for Pirate Ship. Pricing checked:
  Google's optimized route requests bill under Compute Routes Pro, $10 per
  1,000 requests with 5,000 free per month, so ~1 to 5 requests a week costs
  nothing.
- 2026-10-27: D4 decided: new subscribers are charged at signup; first
  renewal is the Monday of the next delivery week. Shipping automation
  (Pirate Ship, UPS Ground, preset box sizes) added to Later.
- 2026-10-27: Spec created from design discussion (core rules, declined
  handling, manual and standing orders, bake sheet summary and entries, route,
  PWA, open decisions D1 to D4).
