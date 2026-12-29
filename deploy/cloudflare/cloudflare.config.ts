import { bindings, defineConfig, exports, triggers } from 'cf/config';
import * as entrypoint from '../../worker/cloudflare.mjs' with { type: 'cf-worker' };

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'gig-collective-api',
    entrypoint,
    compatibilityDate: '2026-12-29',
    compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
    workersDev: true,
    previewUrls: false,
    observability: { enabled: true, redactQueryString: true },
    triggers: mode === 'cutover' ? [] : [
      triggers.scheduled({ schedule: '*/10 * * * *' }),
      triggers.scheduled({ schedule: '5-59/10 * * * *' }),
    ],
    exports: {
      BrowserPublisher: exports.durableObject({ storage: 'sqlite' }),
      GigScheduler: exports.durableObject({ storage: 'sqlite' }),
    },
    env: {
      BROWSER: bindings.browser(),
      SCHEDULES_PAUSED: bindings.text(mode === 'cutover' ? 'true' : 'false'),
      INBOX_SYNC_ENABLED: bindings.text(mode === 'inbox-enabled' ? 'true' : 'false'),
      SHOW_SYNC_URL: bindings.text('https://gig-collective-api.thenickrains.workers.dev'),
      SUPABASE_URL: bindings.secret(),
      SUPABASE_SERVICE_KEY: bindings.secret(),
      GOOGLE_CLIENT_ID: bindings.secret(),
      GOOGLE_CLIENT_SECRET: bindings.secret(),
      GMAIL_TOPIC: bindings.secret(),
      PUSH_TOKEN: bindings.secret(),
      GEMINI_API_KEY: bindings.secret(),
      PLACES_API_KEY: bindings.secret(),
      SHOW_SYNC_ARTIST_ID: bindings.secret(),
      SHOW_SYNC_CALENDAR_ID: bindings.secret(),
      SHOW_SYNC_LIVE: bindings.secret(),
      SHOW_SYNC_RUNNER_TOKEN: bindings.secret(),
      MAIL_SEND_FROM: bindings.secret(),
      REMINDERS_FROM: bindings.secret(),
    },
  },
}));
