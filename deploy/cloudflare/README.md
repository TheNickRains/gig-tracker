# Calendar and show publishing on Cloudflare

Gig Collective serves the booking app from Cloudflare Pages. Its Worker runs Calendar reconciliation every ten minutes and accepts Google Calendar notifications between runs. Supabase holds the show queue, sync cursor and verified publishing receipts. The browser opens on demand and retains the artist session in a private SQLite-backed Durable Object.

## Deploy

Use Node 24 and run these commands from the repository root while signed in to the production Cloudflare account.

```sh
npm ci --prefix worker
npm ci --prefix deploy/cloudflare
npm test
cd deploy/cloudflare
npm run build
npx cf deploy --prebuilt --dry-run
npx cf deploy --prebuilt
```

The first deployment needs the Worker secrets declared in `cloudflare.config.ts`. Supply them through Cloudflare’s secret bindings or a private JSON file with `cf deploy --prebuilt --secrets-file /path/to/secrets.json`. The Pages build receives only the public Supabase settings and Worker URL.

The default build checks show publishing at minutes 0, 10, 20, 30, 40, and 50 each hour. Five minutes after each check, it reads connected Google Calendars and updates imported busy days in Gig Collective. Use `npm run build -- --mode cutover` to deploy the HTTP handlers with both schedules paused. In `inbox-enabled` mode the offset run also syncs pipeline bookings back to Google, checks Gmail, and processes enabled outbound tasks. `MAIL_SEND_FROM` and `REMINDERS_FROM` each require a fixed ISO timestamp to dispatch items due on or after that time. Set them to `disabled` to pause dispatch. Preserve the original cutoffs on later deployments.

## Connect the artist

In Gig Collective, open **Calendar → Show publishing → Connect Bandsintown → Open private sign-in**. Sign in to the Nick Rains artist dashboard. Select **Finish sign-in** in Gig Collective to verify the session in a fresh browser context. When Cloudflare has no browser capacity, work stays queued until a later run. An interrupted save goes to review.

## Verify production

Check `/health` and `/calendar-publish/public` at the Worker origin. An empty `shows` array means there are no eligible upcoming originals in the feed. Check for a current entry with the new callback address and a Google resource ID in `calendar_publish_state.channels`. The fan site's browser, link preview and calendar download use the feed at `/calendar-publish/public`.
