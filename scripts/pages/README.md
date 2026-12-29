# Gig Collective on Cloudflare Pages

The build uses Node 18 or later. Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in the build environment. The key can be a Supabase publishable key or a legacy anon key. Set `WORKER_PUBLIC_URL` to the public HTTPS origin of the Gig Collective API. The default is `https://gig-collective-api.thenickrains.workers.dev`. The same setting works with `npm start`.

Run `npm run build:pages`. The deployable directory is `dist/pages`. To select another empty output directory, run `npm run build:pages -- /path/to/output`. `/config.js` is generated at build time. Rebuild and redeploy when any public setting changes. Only these public values belong in the frontend build environment.

Use a dedicated Gig Collective Pages project in the same Cloudflare account as the fan site. For a repository-backed project, enter `npm run build:pages` as the build command and `dist/pages` as the output. With Direct Upload, use the authenticated Pages CLI from the same account. For example, with Wrangler, `wrangler pages deploy dist/pages --project-name YOUR_GIG_PAGES_PROJECT --branch hosting-preview` creates a branch preview when the production branch is `main`.

Visit the preview at `/` and `/app` and check `/terms`, `/privacy`, `/manifest.json`, and `/sw.js`. `/config.js` must return JavaScript and `Cache-Control: no-store`. Requests for missing JavaScript must return HTTP 404. For authenticated API checks, allow the exact preview origin on the API and configure it as an authorized redirect in Supabase if the sign-in flow requires it. Use `gig.nicholasrains.com` as the production custom domain when the API and publishing services have passed cutover checks. Keeping that origin preserves existing web push subscriptions and browser storage.
