import { getSession, getAdminSession } from './lib/auth.js';
import { pageCategory, recordPageView, getPageViewStats } from './lib/pageViews.js';
import { db } from './lib/db.js';
import { json, requireAdmin } from './lib/util.js';
import * as auth from './routes/auth.js';
import * as adminAuth from './routes/adminAuth.js';
import * as nativities from './routes/nativities.js';
import * as waivers from './routes/waivers.js';
import * as backfillAddresses from './routes/backfillAddresses.js';
import * as admin from './routes/admin.js';
import * as walkin from './routes/walkin.js';
import * as donorCodes from './routes/donorCodes.js';
import * as settings from './routes/settings.js';
import * as messages from './routes/messages.js';
import * as volunteers from './routes/volunteers.js';
import * as checkout from './routes/checkout.js';
import { getTour, setNeedsBetterPhoto } from './routes/tour.js';
import { error } from './lib/util.js';
import { getSiteSettings, submissionsAreOpen } from './lib/siteSettings.js';
import { openEventDays, dateRangeText, hoursCardsHtml, hoursSentence, seasonYear, offSeasonHtml } from './lib/eventSchedule.js';
import * as photoDownloads from './routes/photoDownloads.js';
import * as photoBank from './routes/photoBank.js';

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

// Headers for every response. The CSP still allows inline scripts/styles
// because the pages use them; it blocks third-party scripts, framing by other
// sites, plugin content and form posts to other origins.
const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "object-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

function withSecurityHeaders(response) {
  // Responses from assets/HTMLRewriter can have immutable headers, so copy.
  const res = new Response(response.body, response);
  const h = res.headers;
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'SAMEORIGIN');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('Strict-Transport-Security', 'max-age=31536000');
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (!h.has('Content-Security-Policy') && (h.get('Content-Type') || '').includes('text/html')) {
    h.set('Content-Security-Policy', PAGE_CSP);
  }
  return res;
}

// Anything served from the photo bucket is user-supplied, so it is locked down
// even if an old non-image object is still stored there.
function lockDownUserContent(headers, contentType) {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  if (!IMAGE_TYPES.has(contentType) && !/^video\/(mp4|webm|quicktime)$/.test(contentType)) {
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Content-Disposition', 'attachment');
  }
}

const HOME_NAV_HTML = `
  <nav class="site-nav" aria-label="Site navigation">
    <a class="site-home-link" href="/" aria-label="Go to Stroll to the Stable home page">
      <svg class="site-home-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3.5 11.2 12 4l8.5 7.2"></path>
        <path d="M5.7 9.6V20h12.6V9.6"></path>
        <path d="M9.7 20v-6h4.6v6"></path>
      </svg>
      <span>Home</span>
    </a>
    <div class="site-nav-brand" aria-hidden="true">Stroll to the Stable</div>
  </nav>`;

class NavHeadHandler {
  element(element) {
    element.append('<link rel="stylesheet" href="/nav.css">', { html: true });
  }
}

class NavBodyHandler {
  element(element) {
    const existingClass = element.getAttribute('class') || '';
    element.setAttribute('class', `${existingClass} has-site-nav`.trim());
    element.prepend(HOME_NAV_HTML, { html: true });
  }
}

class LandingHeadHandler {
  element(element) {
    element.append('<script src="/landing-scene-fix.js" defer></script>', { html: true });
  }
}

class LandingSubtitleHandler {
  element(element) {
    element.remove();
  }
}

// Home and About pages show the public event dates and hours that admins set
// on the scheduling page.
class SetHtml {
  constructor(html) { this.html = html; }
  element(element) { element.setInnerContent(this.html, { html: true }); }
}
class RemoveEl {
  element(element) { element.remove(); }
}
class SetAttr {
  constructor(name, value) { this.name = name; this.value = value; }
  element(element) { element.setAttribute(this.name, this.value); }
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[c]);
}

async function eventInfo(env) {
  const settings = await getSiteSettings(env);
  const days = openEventDays(settings);
  const range = dateRangeText(days);
  return { settings, days, range, open: submissionsAreOpen(settings) };
}

async function serveTourMedia(request, env, path) {
  const key = path.slice(1);

  if (request.method === 'HEAD') {
    const object = await env.PHOTOS.head(key);
    if (!object) return new Response('Not found', { status: 404 });
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Content-Length', String(object.size));
    return new Response(null, { status: 200, headers });
  }

  const object = await env.PHOTOS.get(key, {
    onlyIf: request.headers,
    range: request.headers,
  });
  if (!object) return new Response('Not found', { status: 404 });

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  lockDownUserContent(headers, (headers.get('Content-Type') || '').toLowerCase());
  headers.set('etag', object.httpEtag);
  headers.set('Accept-Ranges', 'bytes');

  if (!('body' in object)) {
    return new Response(null, { status: 412, headers });
  }

  let status = 200;
  if (object.range && request.headers.get('Range')) {
    const offset = object.range.offset || 0;
    const length = object.range.length || object.size;
    status = 206;
    headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set('Content-Length', String(length));
  }

  return new Response(object.body, { status, headers });
}

export default {
  async fetch(request, env, ctx) {
    return withSecurityHeaders(await handle(request, env, ctx));
  },

  async email(message, env, ctx) {
    try {
      await messages.handleIncomingEmail(message, env);
    } catch (err) {
      console.error('Incoming email processing failed:', err);
      throw err;
    }
  },
};

async function handle(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      if (path === '/admin-email-login' && method === 'GET') {
        return await adminAuth.emailLogin(request, env);
      }

      if ((method === 'GET' || method === 'HEAD') && path === '/site-background') {
        const obj = method === 'HEAD'
          ? await env.PHOTOS.head('site-assets/landing-background')
          : await env.PHOTOS.get('site-assets/landing-background');
        if (!obj) return new Response('Not found', { status: 404 });
        const headers = new Headers();
        obj.writeHttpMetadata(headers);
        lockDownUserContent(headers, (headers.get('Content-Type') || '').toLowerCase());
        headers.set('Cache-Control', 'public, max-age=3600');
        headers.set('etag', obj.httpEtag);
        return new Response(method === 'HEAD' ? null : obj.body, { status: 200, headers });
      }

      if ((method === 'GET' || method === 'HEAD') && path.startsWith('/tour-media/')) {
        return await serveTourMedia(request, env, path);
      }

      if (method === 'GET' && path.startsWith('/photos/')) {
        const key = path.replace('/photos/', '');
        // Keys beginning with an underscore are internal app data such as
        // admin-only notes and site settings, never public photo content.
        if (key.startsWith('_')) return new Response('Not found', { status: 404 });
        const obj = await env.PHOTOS.get(key);
        if (!obj) return new Response('Not found', { status: 404 });
        const type = String(obj.httpMetadata?.contentType || '').toLowerCase();
        const headers = new Headers({ 'Content-Type': type || 'application/octet-stream', 'Cache-Control': 'public, max-age=31536000' });
        lockDownUserContent(headers, type);
        return new Response(obj.body, { headers });
      }

      if (!path.startsWith('/api/')) {
        const response = await env.ASSETS.fetch(request);
        const contentType = response.headers.get('Content-Type') || '';
        const isHome = path === '/' || path === '/index.html';
        // Record only successful public HTML navigations. Never block page delivery on analytics.
        const category = response.ok && method === 'GET' && contentType.includes('text/html') ? pageCategory(request, path) : null;
        if (category) ctx.waitUntil(recordPageView(env, category).catch(e => console.error('Page view counter:', e)));


        if (method === 'GET' && contentType.includes('text/html')) {
          if (isHome) {
            const info = await eventInfo(env);
            if (info.settings.offSeason) {
              // Off-season: thank-you message instead of dates, hours and submissions.
              // Admin screens are untouched.
              const year = seasonYear(info.settings);
              return new HTMLRewriter()
                .on('head', new LandingHeadHandler())
                .on('.landing-subtitle', new LandingSubtitleHandler())
                .on('meta[name="description"]', new SetAttr('content', `Thank you for a wonderful ${year} Stroll to the Stable in Seguin. See you next fall!`))
                .on('.event-date', new SetHtml(escHtml(`Thank you for a wonderful ${year} season!`)))
                .on('.event-location', new RemoveEl())
                .on('.hours-grid', new SetHtml(offSeasonHtml(year)))
                .on('.hours-grid', new SetAttr('aria-label', 'Off-season message'))
                .on('.hours-grid', new SetAttr('class', 'offseason'))
                .on('.special-access', new RemoveEl())
                .on('#submitNativity', new SetAttr('style', 'display:none'))
                .transform(response);
            }
            return new HTMLRewriter()
              .on('head', new LandingHeadHandler())
              .on('.landing-subtitle', new LandingSubtitleHandler())
              .on('meta[name="description"]', new SetAttr('content', info.range ? `A Stroll to the Stable in Seguin, ${info.range}.` : 'A Stroll to the Stable in Seguin.'))
              .on('.event-date', new SetHtml(escHtml(info.range || 'Dates to be announced')))
              .on('.hours-grid', new SetHtml(hoursCardsHtml(info.days)))
              .transform(response);
          }

          if (path === '/about' || path === '/about.html') {
            const info = await eventInfo(env);
            const year = seasonYear(info.settings);
            const when = info.settings.offSeason
              ? `The ${year} Stroll to the Stable has ended. Thank you to everyone who came! Check back next fall for ${year + 1} dates and hours.`
              : info.range
              ? `${escHtml(info.range)}. ${escHtml(hoursSentence(info.days))}.`
              : 'Dates and hours will be announced soon.';
            const lend = info.settings.offSeason
              ? `Thank you to everyone who lent a nativity in ${year}! Check back next fall for information on lending a nativity in ${year + 1}.`
              : info.open
              ? 'Yes. <a href="/index.html?submit=1">Submit your Nativity</a> to preregister, then bring it during drop-off and pick it up after the event.'
              : 'Sorry, submissions are currently closed. Please try again next year.';
            return new HTMLRewriter()
              .on('head', new NavHeadHandler())
              .on('body', new NavBodyHandler())
              .on('[data-event-when]', new SetHtml(when))
              .on('[data-lend-answer]', new SetHtml(lend))
              .transform(response);
          }

          return new HTMLRewriter()
            .on('head', new NavHeadHandler())
            .on('body', new NavBodyHandler())
            .transform(response);
        }

        return response;
      }

      const session = await getSession(request, env);

      if (path === '/api/session-status' && method === 'GET') return await auth.sessionStatus(request,env,session);
      if (path === '/api/account' && method === 'GET') return await auth.getAccount(request, env, session);
      if (path === '/api/account' && method === 'PATCH') return await auth.updateAccount(request, env, session);
      if (path === '/api/account/password' && method === 'POST') return await auth.changePassword(request, env, session);
      if (path === '/api/settings' && method === 'GET') return await settings.getPublicSettings(request, env);

      if (path === '/api/register' && method === 'POST') return await auth.register(request, env);
      if (path === '/api/login' && method === 'POST') return await auth.login(request, env);
      if (path === '/api/logout' && method === 'POST') return await auth.logout();
      if (path === '/api/forgot-login' && method === 'POST') return await auth.forgotLogin(request, env);
      if (path === '/api/recover-login' && method === 'POST') return await auth.recoverLogin(request, env);

      // Public forms that need no sign-in: Feedback (goes to the admin Message
      // Center) and Get Involved (goes to the admin Volunteer Interest list).
      if (path === '/api/feedback' && method === 'POST') return await messages.submitFeedback(request, env);
      if (path === '/api/get-involved' && method === 'POST') return await volunteers.submitInterest(request, env);

      if (path === '/api/admin/request-otp' && method === 'POST') return await adminAuth.requestOtp(request, env);
      if (path === '/api/admin/verify-otp' && method === 'POST') return await adminAuth.verifyOtp(request, env);

      if (path === '/api/tour' && method === 'GET') return await getTour(request, env, await getAdminSession(request, env));

      if (path === '/api/admin/participant-profile' && (method === 'GET' || method === 'POST')) return await adminAuth.participantProfile(request,env,session);
      if (path === '/api/nativities' && method === 'GET') return await nativities.listMine(request, env, session);
      if (path === '/api/nativities' && method === 'POST') return await nativities.create(request, env, session);
      if (path === '/api/upload-photo' && method === 'POST') return await nativities.uploadPhoto(request, env, session);

      let m;
      if ((m = path.match(/^\/api\/nativities\/(\d+)\/waiver$/)) && method === 'GET') return await waivers.getWaiver(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/nativities\/(\d+)\/waiver-preview$/)) && method === 'POST') return await waivers.previewWaiver(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/nativities\/(\d+)\/waiver-draft$/)) && method === 'POST') return await waivers.saveWaiverDraft(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/nativities\/(\d+)\/waiver$/)) && method === 'POST') return await waivers.saveWaiver(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/nativities\/(\d+)\/waiver-pdf$/)) && method === 'GET') return await waivers.downloadWaiverPdf(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/waiver-pdf$/)) && method === 'GET') return await waivers.downloadWaiverPdf(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/waiver-record$/)) && method === 'GET') return await waivers.getWaiver(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/paper-waiver-signed$/)) && method === 'POST') return await waivers.markPaperSigned(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/paper-waiver$/)) && method === 'POST') return await waivers.adminChoosePaper(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/desk-checkin$/)) && method === 'POST') return await waivers.deskCheckIn(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/admin\/donors\/(\d+)\/desk-checkin$/)) && method === 'POST') return await waivers.deskCheckInBatch(request,env,session,m[1]);
      if ((m = path.match(/^\/api\/admin\/donors\/(\d+)\/batch-waiver-pdf$/)) && method === 'GET') return await waivers.batchWaiverPdf(request,env,session,m[1]);

      // TEMPORARY: copy addresses from waivers onto accounts (see routes/backfillAddresses.js).
      if (path === '/api/admin/backfill-addresses' && (method === 'GET' || method === 'POST')) return await backfillAddresses.run(request, env, session, method === 'POST');

      // Walk-in desk: admin-created donors and quick nativity entry.
      if (path === '/api/admin/donors' && method === 'GET') return await walkin.listDonors(request, env, session);
      if (path === '/api/admin/donors' && method === 'POST') return await walkin.createDonor(request, env, session);
      if ((m = path.match(/^\/api\/admin\/donors\/(\d+)$/)) && method === 'GET') return await walkin.getDonor(request, env, session, m[1]);
      if ((m = path.match(/^\/api\/admin\/donors\/(\d+)$/)) && method === 'PATCH') return await walkin.updateDonor(request, env, session, m[1]);
      if ((m = path.match(/^\/api\/admin\/donors\/(\d+)\/nativities$/)) && method === 'POST') return await walkin.addNativity(request, env, session, m[1]);
      if ((m = path.match(/^\/api\/admin\/donors\/(\d+)\/waivers-pdf$/)) && method === 'GET') return await walkin.waiversPdf(request, env, session, m[1]);
      if ((m = path.match(/^\/api\/admin\/donors\/(\d+)\/checkin-summary$/)) && method === 'POST') return await walkin.sendCheckInSummary(request, env, session, m[1]);
      // Fixing mislabeled donor codes (one donor, or a chain of swaps saved together).
      if (path === '/api/admin/donor-codes/check' && method === 'POST') return await donorCodes.check(request, env, session);
      if (path === '/api/admin/donor-codes/apply' && method === 'POST') return await donorCodes.apply(request, env, session);

      if ((m = path.match(/^\/api\/nativities\/(\d+)$/)) && method === 'GET') {
        return await nativities.getOne(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/nativities\/(\d+)$/)) && method === 'PATCH') return await nativities.updateDetails(request, env, session, m[1]);
      if ((m = path.match(/^\/api\/nativities\/(\d+)$/)) && method === 'DELETE') return await nativities.deleteMine(request, env, session, m[1]);
      if ((m = path.match(/^\/api\/nativities\/(\d+)\/pieces$/)) && method === 'POST') {
        return await nativities.submitPieces(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/nativities\/(\d+)\/resubmit$/)) && method === 'POST') {
        return await nativities.resubmit(request, env, session, m[1]);
      }

      if (path === '/api/admin/page-views' && method === 'GET') {
        requireAdmin(session);
        const rows = await getPageViewStats(env);
        const dateRows = await db(env)`SELECT to_char((now() AT TIME ZONE 'America/Chicago')::date, 'YYYY-MM-DD') AS today`;
        return json({ rows, today: dateRows[0].today });
      }
      // Check-Out desk: find a donor and hand back their nativities.
      if (path === '/api/admin/checkout/search' && method === 'GET') return await checkout.search(request, env, session);
      if (path === '/api/admin/checkout/return' && method === 'POST') return await checkout.returnItems(request, env, session);
      if (path === '/api/admin/checkout/undo' && method === 'POST') return await checkout.undoReturn(request, env, session);
      if ((m = path.match(/^\/api\/admin\/checkout\/donors\/(\d+)$/)) && method === 'GET') return await checkout.getDonor(request, env, session, m[1]);
      if (path === '/api/admin/settings' && method === 'GET') return await admin.getAdminSettings(request, env, session);
      if (path === '/api/admin/settings' && method === 'POST') return await admin.updateAdminSettings(request, env, session);
      if (path === '/api/admin/nativities' && method === 'GET') return await admin.listNativities(request, env, session);
      if (path === '/api/admin/admins' && method === 'GET') return await admin.listAdmins(request, env, session);
      if (path === '/api/admin/admins' && method === 'POST') return await admin.addAdmin(request, env, session);
      if (path === '/api/admin/landing-background' && method === 'POST') return await admin.uploadLandingBackground(request, env, session);
      if (path === '/api/admin/landing-background' && method === 'DELETE') return await admin.deleteLandingBackground(request, env, session);
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/needs-better-photo$/)) && method === 'POST') return await setNeedsBetterPhoto(request, env, session, m[1]);
      if (path === '/api/admin/tour-media' && method === 'GET') return await admin.listTourMedia(request, env, session);
      if (path === '/api/admin/tour-media' && method === 'POST') return await admin.uploadTourMedia(request, env, session);
      if (path === '/api/admin/tour-media' && method === 'DELETE') return await admin.deleteTourMedia(request, env, session);

      if (path === '/api/admin/messages' && method === 'GET') return await messages.listThreads(request, env, session);
      if (path === '/api/admin/volunteer-interest' && method === 'GET') return await volunteers.listInterest(request, env, session);
      if (path === '/api/admin/volunteer-interest.csv' && method === 'GET') return await volunteers.exportInterestCsv(request, env, session);
      if ((m = path.match(/^\/api\/admin\/volunteer-interest\/(\d+)$/)) && method === 'DELETE') return await volunteers.deleteInterest(request, env, session, m[1]);
      if (path === '/api/admin/message-notifications' && method === 'GET') return await admin.getMessageNotificationSettings(request, env, session);
      if (path === '/api/admin/message-notifications' && method === 'POST') return await admin.updateMessageNotificationSettings(request, env, session);

      if ((m = path.match(/^\/api\/admin\/messages\/(\d+)$/)) && method === 'GET') {
        return await messages.getThread(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/admin\/messages\/(\d+)$/)) && method === 'DELETE') {
        return await messages.deleteThread(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/admin\/messages\/(\d+)\/reply$/)) && method === 'POST') {
        return await messages.replyToThread(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/admin\/messages\/(\d+)\/status$/)) && method === 'POST') {
        return await messages.updateThreadStatus(request, env, session, m[1]);
      }

      if ((m = path.match(/^\/api\/admin\/admins\/([^/]+)$/)) && method === 'DELETE') {
        return await admin.removeAdmin(request, env, session, decodeURIComponent(m[1]));
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)$/)) && method === 'GET') {
        return await admin.getNativity(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)$/)) && method === 'PUT') {
        return await admin.updateNativity(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)$/)) && method === 'DELETE') {
        return await admin.deleteNativity(request, env, session, m[1]);
      }

      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/finalize$/)) && method === 'POST') {
        return await admin.finalize(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/returned$/)) && method === 'POST') {
        return await admin.markReturned(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/main-photo$/)) && method === 'POST') {
        return await admin.uploadMainPhoto(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/main-photo\/clear$/)) && method === 'POST') {
        return await admin.clearMainPhoto(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/pieces\/(\d+)\/photo$/)) && method === 'POST') {
        return await admin.uploadPiecePhoto(request, env, session, m[1], m[2]);
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/pieces\/(\d+)\/photo\/clear$/)) && method === 'POST') {
        return await admin.clearPiecePhoto(request, env, session, m[1], m[2]);
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/display-photo$/)) && method === 'POST') {
        return await admin.uploadDisplayPhoto(request, env, session, m[1]);
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/display-photo\/clear$/)) && method === 'POST') {
        return await admin.clearDisplayPhoto(request, env, session, m[1]);
      }

      // Display photo bank: shoot photos in a row, match them to nativities later.
      if (path === '/api/admin/photo-bank' && method === 'GET') return await photoBank.list(request, env, session);
      if (path === '/api/admin/photo-bank' && method === 'POST') return await photoBank.upload(request, env, session);
      if (path === '/api/admin/photo-bank/candidates' && method === 'GET') return await photoBank.candidates(request, env, session);
      if (path === '/api/admin/photo-bank/fingerprints' && method === 'POST') return await photoBank.saveFingerprints(request, env, session);
      if ((m = path.match(/^\/api\/admin\/photo-bank\/(\d+)\/fingerprint$/)) && method === 'POST') return await photoBank.setFingerprint(request, env, session, m[1]);
      if (path === '/api/admin/photo-bank/proposals' && method === 'GET') return await photoBank.proposals(request, env, session);
      if (path === '/api/admin/photo-bank/proposals/approve' && method === 'POST') return await photoBank.approveProposal(request, env, session);
      if (path === '/api/admin/photo-bank/proposals/undo' && method === 'POST') return await photoBank.undoProposal(request, env, session);
      if (path === '/api/admin/photo-bank/proposals/dismiss' && method === 'POST') return await photoBank.dismissProposal(request, env, session);
      if ((m = path.match(/^\/api\/admin\/photo-bank\/(\d+)\/rotated$/)) && method === 'POST') return await photoBank.rotated(request, env, session, m[1]);
      if ((m = path.match(/^\/api\/admin\/photo-bank\/(\d+)\/match$/)) && method === 'POST') return await photoBank.match(request, env, session, m[1]);
      if ((m = path.match(/^\/api\/admin\/photo-bank\/(\d+)\/unmatch$/)) && method === 'POST') return await photoBank.unmatch(request, env, session, m[1]);
      if ((m = path.match(/^\/api\/admin\/photo-bank\/(\d+)$/)) && method === 'DELETE') return await photoBank.remove(request, env, session, m[1]);

      // Photo downloads: donors get only their own nativities' photos; admins get any.
      if ((m = path.match(/^\/api\/nativities\/(\d+)\/photo-download\/(main|all|piece-\d+)$/)) && method === 'GET') {
        return await photoDownloads.donorDownload(request, env, session, m[1], m[2]);
      }
      if ((m = path.match(/^\/api\/admin\/nativities\/(\d+)\/photo-download\/(main|display|all|piece-\d+)$/)) && method === 'GET') {
        return await photoDownloads.adminDownload(request, env, session, m[1], m[2]);
      }

      return error('Not found', 404);
    } catch (err) {
      if (err instanceof Response) return err;
      // request.json() on a malformed body is a client error, not a server fault.
      if (err instanceof SyntaxError && /JSON/i.test(err.message)) return error('Invalid request body.', 400);
      console.error(err);
      return error('Something went wrong. Please try again.', 500);
    }
}
