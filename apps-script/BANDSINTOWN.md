# Calendar publishing and Bandsintown sign-in

Gig Collective watches the artist's booking Google Calendar for public shows. The Cloudflare Worker receives HTTPS notifications and reconciles the calendar every ten minutes. Supabase stores the queue and published event IDs. Cloudflare opens a browser on demand and stores the verified artist session in a private Durable Object. View the queue in the [production app](https://gig.nicholasrains.com/app).

## Connect the production artist

1. In **Calendar → Show publishing**, select **Connect Bandsintown** or **Reconnect Bandsintown**, then **Open private sign-in**.
2. In the private viewer, sign in to Bandsintown for Artists and select Nick Rains (artist ID `3251702`). Open that artist's dashboard.
3. Return to Gig Collective and select **Finish sign-in** within five minutes. This verifies the saved session in a new browser. If the viewer expires, use **Refresh sign-in link**.
4. For a listing in **Needs review**, check the artist's **Upcoming Events** for the date, time and named venue before using **Retry Bandsintown**. An interrupted save can already be visible there. Review a requested removal against the same event before approving it.

Production uses the private Cloudflare viewer opened by the app. SSH tunnels, Railway service IDs, the standalone browser image and its persistent volume belong to the legacy deployment. Operators running their own Linux installation can use the [Linux hosting instructions](../deploy/linux/README.md).

## Calendar and worker configuration

The publishing queue belongs to one artist UUID and one Google Calendar ID. The Worker refuses to reuse that queue if its configured calendar changes. It verifies the Google account for the configured artist before watching the calendar. Calendar publishing reads source events; the booking pipeline has its own calendar sync.

| Worker setting | Purpose |
|---|---|
| `SHOW_SYNC_ARTIST_ID` | Artist UUID in the Gig Collective database |
| `SHOW_SYNC_CALENDAR_ID` | Booking calendar ID, normally `booking@nickrainsmusic.com` |
| `SHOW_SYNC_URL` | Public callback origin, currently `https://gig-collective-api.thenickrains.workers.dev` |
| `SHOW_SYNC_RUNNER_TOKEN` | Dedicated Worker secret used by the publisher |
| `SHOW_SYNC_LIVE` | Enables live publishing when set to `true`. Use `false` to pause writes. |

The Worker uses the artist's existing Google connection. Its deployment declares the OAuth, Supabase, Places and browser bindings. Enable Places Text Search and Time Zone on the configured Google project for venue lookup. Apply the repository's database migrations, including the calendar publishing schema, when setting up a new environment. [Cloudflare Worker deployment](../deploy/cloudflare/README.md) · [Pages release](../scripts/pages/README.md) · [Google Calendar watch scopes](https://developers.google.com/workspace/calendar/api/v3/reference/events/watch)

For an installation that needs a supervised trial, bind `SHOW_SYNC_PILOT_EVENT_ID` to the Google event ID copied with **Copy trial ID** before enabling live writes. A cover show exercises Bandsintown. An original also exercises the Worker's `/calendar-publish/public` feed, which the fan site reads. An installation using a dedicated Google grant can bind `SHOW_SYNC_GOOGLE_REFRESH_TOKEN` and the matching OAuth client.

## Prepare a show

Create or edit the event in the booking calendar. Confirm it by setting its color to Sage or Basil. Gray, uncolored and other events stay off the publishing queue and may appear under **Held back**. In the notes use `Show type: Original`, `Show type: Cover`, or `Show type: Busking`. The `Original:`, `Cover:` and `Busking:` title prefixes also work.

Put the named venue and its address in Location. On separate lines include any `Doors:`, `Show time:`, `Ticket price:`, `Ticket URL:`, or `Public notes:` that belong on the public listing. Cover and busking shows use free admission. A cover can include the venue's RSVP link. Originals use their own admission details and appear on the live-site feed. Use `Publish: No`, `HOLD`, or `PRIVATE` to take a show out of publication. Use **Recheck Calendar** when you need to reconcile manually.

## Optional weekly Sheets view

For installations that enable the weekly export, bind a separate `SHOW_SYNC_SHEETS_TOKEN` of at least 32 characters on the Worker. The production deployment does not provision a workbook or bind this optional token.

Under `nickrainsmusic@gmail.com`, make a workbook with a tab called **Template** copied from the current Bandsintown **Upload Events** download. [Linked template](https://docs.google.com/spreadsheets/d/1BwhgMbrQDq25IfdoGkJCXmC75M-XfdPiLzmT_lgksQw/edit?usp=sharing)

Add `bandsintown-week.gs` under **Extensions → Apps Script** in the workbook. In **Project Settings → Script properties**, set `SHOW_SYNC_URL`, `SHOW_SYNC_SHEETS_TOKEN`, and, if needed, `TEMPLATE_HEADER_ROW`. Reopen the workbook and choose **Bandsintown → Prepare next week** or **Set up Friday refresh**. The script creates a Monday–Sunday batch and adjacent review tab in the workbook's time zone.

If using the export as a fallback, pause automatic publishing and compare its rows with the current artist dashboard before submitting. Verify the file format accepted by the live dashboard.
