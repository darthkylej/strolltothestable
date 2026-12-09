import { json } from '../lib/util.js';
import { getSiteSettings, submissionsAreOpen } from '../lib/siteSettings.js';
import { eventIsOver, seasonYear } from '../lib/eventSchedule.js';

export async function getPublicSettings(request, env) {
  const settings = await getSiteSettings(env);
  return json(
    {
      submissionsOpen: submissionsAreOpen(settings),
      submissionsEnabled: settings.submissionsOpen,
      tourOpen: settings.tourOpen,
      offSeason: settings.offSeason === true,
      seasonYear: seasonYear(settings),
      returnsOpen: eventIsOver(settings),
      submissionStart: settings.submissionStart,
      submissionEnd: settings.submissionEnd,
      dropoffStart: settings.dropoffStart,
      dropoffEnd: settings.dropoffEnd,
      pickupStart: settings.pickupStart,
      pickupEnd: settings.pickupEnd,
      dropoffDays: Array.isArray(settings.dropoffDays) ? settings.dropoffDays : [],
      pickupDays: Array.isArray(settings.pickupDays) ? settings.pickupDays : [],
      eventDays: Array.isArray(settings.eventDays) ? settings.eventDays : [],
      landingBackgroundUrl: settings.landingBackgroundKey
        ? `/site-background?v=${encodeURIComponent(settings.updatedAt || '')}`
        : '',
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' } }
  );
}
