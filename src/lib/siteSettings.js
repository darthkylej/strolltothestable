const SETTINGS_KEY = '_settings/site.json';
const ADMIN_NOTE_PREFIX = '_admin-notes/';
export const DESK_MODES = ['checkin', 'checkout', 'all'];

const DEFAULT_SETTINGS = {
  submissionsOpen: true,
  tourOpen: true,            // Scroll to the Stable virtual tour visible to the public
  offSeason: false,          // public home page shows a thank-you / see-you-next-fall message instead of dates and hours
  deskMode: 'checkin',       // admin screens: 'checkin', 'checkout' or 'all'
  submissionStart: '',
  submissionEnd: '',
  dropoffStart: '',
  dropoffEnd: '',
  pickupStart: '',
  pickupEnd: '',
  dropoffDays: [],
  pickupDays: [],
  eventDays: [],
  landingBackgroundKey: '',
  messageNotifications: null,
};

export async function getSiteSettings(env) {
  const object = await env.PHOTOS.get(SETTINGS_KEY);
  if (!object) return { ...DEFAULT_SETTINGS };

  try {
    const stored = JSON.parse(await object.text());
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      submissionsOpen: stored.submissionsOpen !== false,
      tourOpen: stored.tourOpen !== false,
      offSeason: stored.offSeason === true,
      deskMode: DESK_MODES.includes(stored.deskMode) ? stored.deskMode : DEFAULT_SETTINGS.deskMode,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function submissionsAreOpen(settings, now = new Date()) {
  if (!settings.submissionsOpen) return false;
  const time = now.getTime();
  if (settings.submissionEnd && time > new Date(settings.submissionEnd).getTime()) return false;
  return true;
}

export async function updateSiteSettings(env, updates, updatedBy = '') {
  const current = await getSiteSettings(env);
  const settings = {
    ...current,
    ...updates,
    submissionsOpen: updates.submissionsOpen === undefined ? current.submissionsOpen : !!updates.submissionsOpen,
    tourOpen: updates.tourOpen === undefined ? current.tourOpen : !!updates.tourOpen,
    offSeason: updates.offSeason === undefined ? current.offSeason : !!updates.offSeason,
    updatedAt: new Date().toISOString(),
    updatedBy,
  };

  await env.PHOTOS.put(SETTINGS_KEY, JSON.stringify(settings), {
    httpMetadata: { contentType: 'application/json' },
  });
  return settings;
}

export async function setSubmissionsOpen(env, submissionsOpen, updatedBy = '') {
  return updateSiteSettings(env, { submissionsOpen }, updatedBy);
}

export async function getAdminNote(env, nativityId) {
  const object = await env.PHOTOS.get(`${ADMIN_NOTE_PREFIX}${nativityId}.txt`);
  return object ? object.text() : '';
}

export async function setAdminNote(env, nativityId, note, updatedBy = '') {
  const key = `${ADMIN_NOTE_PREFIX}${nativityId}.txt`;
  const value = String(note || '').trim();

  if (!value) {
    await env.PHOTOS.delete(key);
    return '';
  }

  await env.PHOTOS.put(key, value, {
    httpMetadata: { contentType: 'text/plain; charset=utf-8' },
    customMetadata: {
      updatedBy,
      updatedAt: new Date().toISOString(),
    },
  });

  return value;
}

export async function deleteAdminNote(env, nativityId) {
  await env.PHOTOS.delete(`${ADMIN_NOTE_PREFIX}${nativityId}.txt`);
}
