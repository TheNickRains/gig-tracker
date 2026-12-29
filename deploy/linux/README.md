# Gig Collective on Linux

Use an existing always-on Linux server with Docker Engine 28 or newer, Compose 2.30 or newer, and an HTTPS reverse proxy or tunnel. The worker and Bandsintown browser each run one instance. Supabase keeps the booking data, Calendar cursor, publishing queue, and Bandsintown event IDs. A named Docker volume keeps the signed-in browser across container replacements.

## Prepare the host

Run the following in the repository root on a new host. The two configuration files contain different credentials. Only the worker needs the Supabase service key and Google OAuth client secret.

```sh
sudo install -d -m 0700 /etc/gig-collective
sudo install -m 0600 deploy/linux/worker.env.example /etc/gig-collective/worker.env
sudo install -m 0600 deploy/linux/browser.env.example /etc/gig-collective/browser.env
sudoedit /etc/gig-collective/worker.env /etc/gig-collective/browser.env
sudo docker compose config --quiet
sudo docker compose build
```

Set `SHOW_SYNC_URL` on both services to the same public HTTPS **origin** controlled by the artist. Use literal credential values from your secret manager. Keep the same Supabase project, Google client, artist ID, calendar ID, Pub/Sub topic, runner token, and live settings as production. A fresh installation only needs a new browser sign-in when the previous profile is unavailable. The worker uses the existing booking account grant in Supabase unless a dedicated grant is configured.

Point your reverse proxy or tunnel at the worker's host loopback `127.0.0.1:8080`. Forward all request paths and WebSocket upgrades, including `/calendar-publish/runner/live`. If the proxy runs in another container, give it a private route to the `worker` service on the Compose default network. Restrict query strings in proxy access logs because the existing Gmail callback uses a query token.

## Prepare the private browser

If you have a secure backup of the stopped previous browser's `/data`, restore its contents and original ownership into `gig-collective_browser-profile` before first launch. Otherwise the new profile starts on the artist dashboard. Leave `SHOW_SYNC_BROWSER_SETUP=true` for this step. The browser can start on its own while the current publisher continues running.

```sh
sudo docker compose up -d bandsintown-runner
sudo docker compose ps
```

From the operator's computer, open the viewer over SSH. Replace `operator@your-host` with the server's SSH address. The viewer listens on host loopback, and the browser's debugging port stays inside its container.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:6081:127.0.0.1:6080 operator@your-host
```

Open [the private viewer](http://127.0.0.1:6081/vnc.html?autoconnect=true). Verify the hosted browser can open Nick Rains's **Upcoming Events** dashboard. Sign in there if prompted. Closing the local tunnel leaves the server-side profile intact.

## Move production

1. If the old worker is serving, capture its public shows at `/calendar-publish/public`, the upcoming counts, and the publishing mode. Wait for any show marked **Publishing** to finish, then stop the old runner and worker. If the old services are already offline, use the existing Supabase project and event IDs as the recovery source. Check any interrupted show against its Bandsintown listing before retrying it.
2. Route the new public worker origin to this host and start `sudo docker compose up -d worker`. The worker starts scheduling immediately and registers a Calendar watch at the new origin. The calendar ID and its saved cursor stay in Supabase. Test health both from the host and through the proxy.

   ```sh
   curl --fail --silent --show-error http://127.0.0.1:8080/
   curl --fail --silent --show-error https://YOUR-WORKER-HOST/
   curl --fail --silent --show-error https://YOUR-WORKER-HOST/calendar-publish/public
   ```

   Both health requests should return `ok`. Check that the public feed contains the expected upcoming originals with their existing IDs.

3. Update the existing Gmail Pub/Sub push subscription to `https://YOUR-WORKER-HOST/gmail/push`, retaining the existing query token and delivery settings. Set the Gig Collective frontend's `WORKER_PUBLIC_URL` to the HTTPS origin. Set the Live site's `VITE_SHOW_FEED_URL` (browser build and Pages Functions) to the full `https://YOUR-WORKER-HOST/calendar-publish/public` URL. Update the publishing workbook's `SHOW_SYNC_URL` Script Property if that workbook is in use.
4. Set `SHOW_SYNC_BROWSER_SETUP=false` in `/etc/gig-collective/browser.env`, then run `sudo docker compose up -d bandsintown-runner`. In Gig Collective, open **Calendar → Show publishing** and verify that the runner is connected in the expected live mode. Confirm Google Calendar delivered a real notification to `/calendar-publish/google` and Pub/Sub reports successful Gmail push delivery. Check an original's public Live page and its calendar download. Confirm the Bandsintown event ID for an existing booking still matches its published listing.
5. Keep the old service configuration and browser backup until those checks pass. Keep the `browser-profile` volume when upgrading or stopping the containers. Before a host move, stop the runner and use the host's private backup system to copy the volume, including its mode and ownership.

## Roll back

Stop the destination writer processes first with `sudo docker compose stop bandsintown-runner worker`. If the previous host is available, route the stable worker origin back there, run the same origin-aware worker release with the existing Supabase configuration, and start its signed-in runner. If any clients or Pub/Sub were switched to a different hostname, restore their working endpoint. Repeat the health, callback, runner, and public listing checks. If the previous host is unavailable, preserve the destination volume and the Supabase queue while repairing this host.
