# Stroll to the Stable — Nativity Check-In

A Cloudflare Worker (backend + static frontend) backed by Neon Postgres,
Cloudflare Email Service for email, and Cloudflare R2 for photos.

## One-time setup

**1. Neon database**
- Create a new Neon project (or a new database in an existing project).
- Run `schema.sql` against it once (Neon SQL Editor, or `psql "$DATABASE_URL" -f schema.sql`).
- Add the first permanent admin manually after running the schema:
  `INSERT INTO admins (email, is_permanent, added_by) VALUES ('you@example.com', TRUE, NULL);`
- Additional admins can then be added from the app once you've logged in as a permanent admin.

**2. Cloudflare R2 bucket**
```
wrangler r2 bucket create nativity-photos
```
(Matches the `bucket_name` already set in `wrangler.toml`.)

**3. Cloudflare Email**
Outbound mail uses the `EMAIL` send_email binding in `wrangler.toml`; the
sender addresses listed there must be verified on your domain.

**4. Secrets**
```
wrangler secret put DATABASE_URL       # Neon pooled connection string
wrangler secret put SESSION_SECRET     # any long random string, e.g. `openssl rand -hex 32`
```

**5. Install & deploy**
```
npm install
npm run deploy
```

`npm run dev` runs it locally with `wrangler dev` for testing before you deploy.

## How it's put together

- **Neon** holds only small rows of text (users, nativities, pieces,
  admins) — no images, so it stays comfortably inside the free tier
  indefinitely.
- **R2** holds every photo. Uploads are resized to ~1600px/JPEG-75 in the
  browser before they're sent (see `public/js/app.js`), so even at 500
  nativities with photos per piece, total storage should land in the
  1–4 GB range — well inside R2's free tier.
- **Sessions** are signed, stateless cookies (HMAC via Web Crypto) — no
  session table, so "stay logged in for a couple weeks" is just a cookie
  expiry, and switching devices naturally requires logging in again.
- **Regular users** never touch email/OTP — just a short username +
  password emailed at registration. **Admins** always go through
  email + one-time code, regardless of the admin list's size.
- **Annual reuse**: resubmitting clones last year's nativity + pieces
  into a new `pending` row for the current year, which the donor can
  edit before an admin re-verifies and checks it in in person — same
  waiver process as a first-time donor.

## Migration note

If you already ran `schema.sql` against Neon before this update, just run:
```sql
ALTER TABLE nativities ADD COLUMN include_in_tour BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE nativities ADD COLUMN display_photo_key TEXT;
```

## Donor codes and the walk-in desk

- Every donor has one permanent **donor code** (`D-1001`, `D-1002`, ...), issued
  when they submit their first nativity (so codes follow submission order) and
  kept from year to year. Admins see it on the
  submissions list and each submission page, and can search by it (`D-1042`,
  `d1042` or just `1042`) during check-in and pick-up. Donors see it on My
  Nativities and in their check-in email.
- **Walk-In Desk** (`admin-walkin.html`) is for people who show up without an
  account. An admin creates the donor (only a name is required), then adds
  each nativity with a photo (required), short description and piece count.
  When everything is entered, **Waiver & Check In** shows one waiver covering
  the whole batch (every nativity with its photo). The donor signs once on the
  admin's device, or signs one printed copy and the admin confirms it. That
  checks in every nativity in the batch; there is no piece-by-piece check.
  The combined PDF is stored once and opens from each nativity's page.
  "Done with this donor" sends one summary email if the donor has an email.
- The Walk-In Desk is for drop-off only. Pick-up uses Return Nativities, which
  can be searched by donor code.
- On any pending submission with no signed waiver, an admin can choose **Use
  Paper Waiver** so the donor signs a printed copy at the desk.

Existing databases need `migrations/2026-11-14-donor-codes-walkins.sql` run
once **before** this code is deployed.

## Desk mode and the Check-Out desk

- **Desk mode** (Admin Home, shared by all admins): *Check-In* shows the
  check-in screens only, *Check-Out* shows only pick-up (Check Out, Messages,
  All Submissions), *Show All* shows everything. Stored as `deskMode` in site
  settings.
- **Check Out** (`admin-checkout.html`): search a name, donor ID, phone or
  claim number; the donor's notes and every nativity checked in this year are
  listed with photos (tap one for the full photo, description and pieces).
  **Mark All Returned Successfully** returns everything checked. Unchecked
  ones get a note each, then **Return with Issues** (handed back, problem
  recorded) or **Wait** (stays checked in until the missing piece turns up).
  A mistaken return can be undone from the success screen.
- Existing databases need `migrations/2026-12-03-checkout.sql` run once
  **before** this code is deployed.

## Still to decide / easy to adjust later

- Piece photos are optional by design (per your call on keeping storage
  down) — the input is there in `lend-pieces.html` if a donor wants to
  add one, but it's not required.
- The event year is just `new Date().getFullYear()` at request time —
  fine for a once-a-year event, but flag it if you ever need to run the
  registration window across a year boundary (e.g., opening in December
  for a January event).
- Login, admin-code, registration and forgot-login attempts are throttled
  using the `auth_attempts` table (`src/lib/rateLimit.js`): 8 failed logins
  per username and 30 per IP per 15 minutes, 5 wrong admin codes per
  15 minutes (which also burns the outstanding code), and hourly caps on
  registrations and code/recovery emails. A locked-out donor can still use
  "forgot login".
- Uploads are accepted only as real JPEG/PNG/WebP/GIF files up to 10 MB
  (checked by file signature, not the Content-Type header), and everything
  served from the photo bucket is sent with `nosniff` and a sandbox CSP.
- Submissions are locked to donors once the waiver is signed or an admin has
  checked them in; admins can still edit them.

## Off-season mode

- **Set Scheduling → Off-Season Mode** (shared by all admins, stored as
  `offSeason` in site settings). When on, the public home page replaces the
  dates, hours and Submit button with a thank-you message and "check back next
  fall for the next season", and the About page says the event has ended.
- The year shown is the year of the last event day (or the current year if no
  days are set); the "next season" is that year + 1.
- Admin screens, the virtual tour switch and the submissions switch are not
  changed by it. No database migration is needed.
