// Check-Out desk: find a donor, see every nativity they lent this year, and
// hand them back in one step. Nativities with a problem get a note and are
// either returned with the issue recorded or kept here (waiting) in case the
// missing piece turns up.
import { db } from '../lib/db.js';
import { json, error, requireAdmin } from '../lib/util.js';
import { getAdminNote } from '../lib/siteSettings.js';
import { normalizeDonorCode } from './admin.js';

const MAX_NOTE = 1000;
const currentEventYear = () => new Date().getFullYear();
// Postgres array literal for numeric ids, e.g. {4,9,12}.
const pgIds = (ids) => `{${ids.map((v) => String(parseInt(v, 10))).join(',')}}`;

// GET /api/admin/checkout/search?q=  — donors with nativities checked in this year.
export async function search(request, env, session) {
  requireAdmin(session);
  const q = new URL(request.url).searchParams.get('q')?.trim() || '';
  if (!q) return json({ donors: [] });
  const like = `%${q}%`;
  const code = normalizeDonorCode(q);
  const digits = q.replace(/\D/g, '');
  const phoneLike = digits.length >= 4 ? `%${digits}%` : null;
  const year = currentEventYear();

  const rows = await db(env)`
    SELECT u.id, u.donor_code, u.name, u.phone,
           COUNT(n.id) FILTER (WHERE n.status = 'submitted')::int AS to_return,
           COUNT(n.id) FILTER (WHERE n.status = 'returned')::int AS returned,
           COUNT(n.id) FILTER (WHERE n.status = 'submitted' AND n.return_note IS NOT NULL)::int AS waiting
    FROM users u
    JOIN nativities n ON n.owner_user_id = u.id
      AND n.event_year = ${year} AND n.status IN ('submitted', 'returned')
    WHERE u.name ILIKE ${like} OR u.email ILIKE ${like} OR u.donor_code ILIKE ${like}
       OR u.donor_code = ${code} OR n.submission_number ILIKE ${like}
       OR (${phoneLike}::text IS NOT NULL AND regexp_replace(COALESCE(u.phone, ''), '[^0-9]', '', 'g') LIKE ${phoneLike})
    GROUP BY u.id
    ORDER BY (u.donor_code = ${code}) DESC NULLS LAST, lower(u.name), u.id
    LIMIT 30
  `;
  return json({
    donors: rows.map((u) => ({
      id: u.id, donorCode: u.donor_code, name: u.name, phone: u.phone,
      toReturn: u.to_return, returned: u.returned, waiting: u.waiting,
    })),
  });
}

// GET /api/admin/checkout/donors/:id — the donor, their admin notes and
// every nativity of theirs checked in this year, with pieces.
export async function getDonor(request, env, session, donorId) {
  requireAdmin(session);
  const sql = db(env);
  const year = currentEventYear();
  const users = await sql`SELECT id, donor_code, name, phone, email FROM users WHERE id = ${donorId}`;
  if (!users.length) return error('Donor not found.', 404);

  const nativities = await sql`
    SELECT id, submission_number, status, description, story, piece_count,
           photo_key, display_photo_key, finalized_at, returned_at, returned_by,
           return_note, return_note_by, return_note_at, return_with_issue
    FROM nativities
    WHERE owner_user_id = ${donorId} AND event_year = ${year} AND status IN ('submitted', 'returned')
    ORDER BY submission_number
  `;
  const ids = nativities.map((n) => n.id);
  const pieces = ids.length
    ? await sql`SELECT nativity_id, piece_number, description, condition_notes, photo_key
                FROM nativity_pieces WHERE nativity_id = ANY(${pgIds(ids)}::bigint[]) ORDER BY nativity_id, piece_number`
    : [];
  const notes = await Promise.all(nativities.map((n) => getAdminNote(env, n.id).catch(() => '')));

  const u = users[0];
  return json({
    donor: { id: u.id, donorCode: u.donor_code, name: u.name, phone: u.phone, email: u.email },
    nativities: nativities.map((n, i) => ({
      ...n,
      adminNote: notes[i] || '',
      pieces: pieces.filter((p) => String(p.nativity_id) === String(n.id)),
    })),
  });
}

// POST /api/admin/checkout/return
// { items: [{ id, outcome: 'ok' | 'issue' | 'wait', note }] }
//   ok    → returned; any earlier waiting note is kept as history
//   issue → returned with the problem recorded (note required)
//   wait  → stays checked in with the problem recorded (note required)
export async function returnItems(request, env, session) {
  requireAdmin(session);
  const body = await request.json();
  const items = Array.isArray(body?.items) ? body.items : [];
  if (!items.length) return error('Choose at least one nativity.');
  if (items.length > 200) return error('Too many nativities at once.');

  const clean = [];
  for (const item of items) {
    const id = parseInt(item?.id, 10);
    const outcome = item?.outcome;
    const note = String(item?.note ?? '').trim().slice(0, MAX_NOTE);
    if (!id || !['ok', 'issue', 'wait'].includes(outcome)) return error('Invalid request.');
    if (outcome !== 'ok' && !note) return error('Type a note for each nativity with a problem.');
    clean.push({ id, outcome, note });
  }

  const sql = db(env);
  const ids = clean.map((c) => c.id);
  const rows = await sql`SELECT id, submission_number, status FROM nativities WHERE id = ANY(${pgIds(ids)}::bigint[])`;
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  for (const c of clean) {
    const r = byId.get(c.id);
    if (!r) return error('A nativity in this list no longer exists. Reload and try again.', 404);
    if (r.status !== 'submitted') return error(`${r.submission_number} is not waiting to be returned. Reload and try again.`, 409);
  }

  const who = session.email;
  const queries = clean.map((c) => {
    if (c.outcome === 'ok') {
      return sql`UPDATE nativities SET status = 'returned', returned_at = now(), returned_by = ${who},
                   return_with_issue = FALSE, updated_at = now()
                 WHERE id = ${c.id} AND status = 'submitted'`;
    }
    if (c.outcome === 'issue') {
      return sql`UPDATE nativities SET status = 'returned', returned_at = now(), returned_by = ${who},
                   return_with_issue = TRUE, return_note = ${c.note}, return_note_by = ${who}, return_note_at = now(),
                   updated_at = now()
                 WHERE id = ${c.id} AND status = 'submitted'`;
    }
    return sql`UPDATE nativities SET return_note = ${c.note}, return_note_by = ${who}, return_note_at = now(), updated_at = now()
               WHERE id = ${c.id} AND status = 'submitted'`;
  });
  await sql.transaction(queries);

  const count = (o) => clean.filter((c) => c.outcome === o).length;
  return json({ ok: true, returned: count('ok'), returnedWithIssues: count('issue'), waiting: count('wait') });
}

// POST /api/admin/checkout/undo { ids: [...] } — puts nativities just marked
// returned back to checked in (for a mistaken tap). Notes are kept.
export async function undoReturn(request, env, session) {
  requireAdmin(session);
  const body = await request.json();
  const ids = (Array.isArray(body?.ids) ? body.ids : []).map((v) => parseInt(v, 10)).filter(Boolean);
  if (!ids.length || ids.length > 200) return error('Invalid request.');
  const rows = await db(env)`
    UPDATE nativities SET status = 'submitted', returned_at = NULL, returned_by = NULL,
      return_with_issue = FALSE, updated_at = now()
    WHERE id = ANY(${pgIds(ids)}::bigint[]) AND status = 'returned'
    RETURNING id
  `;
  return json({ ok: true, undone: rows.length });
}
