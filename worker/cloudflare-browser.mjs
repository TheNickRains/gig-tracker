import { DurableObject } from 'cloudflare:workers';
import { handleAsNodeRequest } from 'cloudflare:node';
import { createBrowserPublisher } from './cloudflare-browser-session.mjs';

export class BrowserPublisher extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.publisher = createBrowserPublisher(env, ctx.storage, {
      async runner(action, body) {
        const request = new Request('https://worker.internal/calendar-publish/runner/' + action, {
          method: 'POST', headers: { Authorization: 'Bearer ' + env.SHOW_SYNC_RUNNER_TOKEN, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
        const response = await handleAsNodeRequest(8080, request);
        if (response.status === 409) return { wait: true };
        if (!response.ok) throw new Error('Publishing worker returned ' + response.status);
        return response.status === 204 ? {} : response.json();
      },
      async connect(sessionId) {
        const { chromium, endpointURLString } = await import('@cloudflare/playwright');
        return chromium.connectOverCDP(endpointURLString(env.BROWSER, { sessionId }));
      },
      async launch() {
        const { launch } = await import('@cloudflare/playwright');
        return launch(env.BROWSER, { keep_alive: 10_000, recording: false });
      },
    });
  }
  status() { return this.publisher.status(); }
  checkUpcoming(targets, anchors) { return this.publisher.checkUpcoming(targets, anchors); }
  start() { return this.publisher.start(); }
  finish() { return this.publisher.finish(); }
  drain() { return this.publisher.drain(); }
  alarm() { return this.publisher.alarm(); }
}
