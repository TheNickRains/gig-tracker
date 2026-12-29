# Gig Collective on Cloudflare Pages

[Gig Collective](https://gig.nicholasrains.com) is a Direct Upload Pages project named `gig-collective`. Its production branch is `main`. Release from the intended Git revision in the repository root. The project has no Git-triggered builds.

## Production release

Use Node 24 and a Wrangler session authorized to deploy to this Pages project. To prepare the production files and run the local hosting tests:

```sh
npm run build:pages:production
node --test tests/pages-hosting*.test.cjs
```

The build reads the public Supabase origin, publishable or legacy anon key, and API origin from the existing site's `/config.js`. To supply the public settings yourself, set both `SUPABASE_URL` and `SUPABASE_ANON_KEY` in the shell. Supplying the pair also works when the current site is offline. `WORKER_PUBLIC_URL` overrides the API origin and defaults to `https://gig-collective-api.thenickrains.workers.dev` when the settings omit it. Keep service-role keys and Worker secrets out of the Pages environment.

To publish the selected revision, run:

```sh
npm run deploy:pages
```

This rebuilds `dist/pages`, uploads it with the pinned Wrangler version to the production branch, and verifies the public custom domain against the built configuration. Checks cover the landing page, app, legal pages, PWA manifest, icons, service worker, draft storage script and missing asset response. Run `npm run verify:pages` again if Cloudflare is still propagating the deployment. Previous production deployments are available under the project's **Deployments** tab for rollback.

## Preview and local build

To preview the same release contents before publishing, build with `npm run build:pages:production`, then run:

```sh
npx --yes wrangler@4.121.0 pages deploy dist/pages --project-name gig-collective --branch hosting-preview
npm run verify:pages -- https://hosting-preview.gig-collective.pages.dev
```

For a separate development configuration, supply `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and optionally `WORKER_PUBLIC_URL`, then use `npm run build:pages`. For another empty output directory use `npm run build:pages -- /path/to/output`. Sign-in on a preview requires its exact origin to be allowed by the API and authorized for redirects in Supabase. The production domain preserves existing web push subscriptions and browser storage.

The Pages project hosts the frontend. The API, Google Calendar watch and artist sign-in run separately. [Worker deployment](../../deploy/cloudflare/README.md) · [Bandsintown sign-in](../../apps-script/BANDSINTOWN.md)
