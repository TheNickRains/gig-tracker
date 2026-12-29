import { httpServerHandler } from 'cloudflare:node';
import { DurableObject, env, exports as bindings, waitUntil } from 'cloudflare:workers';
import runtime from './index.js';
export { BrowserPublisher } from './cloudflare-browser.mjs';

const port = 8080;
function browser() {
  const namespace = bindings.BrowserPublisher ?? env.BANDSINTOWN_PUBLISHER;
  return namespace.getByName('nick-rains');
}
function scheduler(name = 'gig-collective') {
  const namespace = bindings.GigScheduler ?? env.GIG_SCHEDULER;
  return namespace.getByName(name);
}
runtime.setPlatform({
  waitUntil, browser,
  syncShows: full => scheduler().syncShows(full),
  isSyncing: () => scheduler().isSyncing(),
  pollConnection: (artist, kind) => scheduler('poll:' + artist + ':' + kind).pollArtist(artist, kind),
  handlePush: (email, cursor) => scheduler('inbox:' + email).mailbox(email, cursor || null),
  runOutbound: () => scheduler('outbound').outbound(),
});

// A full reconciliation processes recurring shows and mail for several artists.
// Use the Durable Object execution budget and serialize overlapping deliveries.
export class GigScheduler extends DurableObject {
  async syncShows(full = false) {
    this.fullSync ||= full;
    this.syncAgain = true;
    if (!this.syncing) {
      const drain = async () => {
        while (this.syncAgain) {
          this.syncAgain = false;
          const full = this.fullSync;
          this.fullSync = false;
          await runtime.syncShows(full);
        }
      };
      this.syncing = drain().finally(() => { this.syncing = null; });
    }
    await this.syncing;
  }
  isSyncing() { return this.syncing != null; }
  async pollArtist(artist, kind) {
    await runtime.pollArtistTask(artist, kind);
  }
  async mailbox(email, cursor) {
    if (this.env.INBOX_SYNC_ENABLED !== 'true') return;
    // Google history is serialized per account. A notification received during
    // a pass gets another read before the shared call completes.
    this.mailChanged = true;
    if (!this.reading) {
      const read = async () => {
        while (this.mailChanged) {
          this.mailChanged = false;
          const more = await runtime.processPush(email, cursor, this.ctx.storage);
          if (more) {
            await this.ctx.storage.put('mailboxToResume', email);
            await this.ctx.storage.setAlarm(Date.now() + 1000);
          } else {
            await this.ctx.storage.delete('mailboxToResume');
          }
        }
      };
      this.reading = read().finally(() => { this.reading = null; });
    }
    await this.reading;
  }
  async alarm() {
    const email = await this.ctx.storage.get('mailboxToResume');
    if (email) await this.mailbox(email, null);
  }
  async outbound() { await runtime.runOutbound(); }
  async poll() {
    if (!this.polling) this.polling = runtime.tick().finally(() => { this.polling = null; });
    await this.polling;
  }
}

runtime.workerServer.listen(port);
const http = httpServerHandler({ port });

export default {
  fetch: http.fetch,
  async scheduled(controller) {
    if (env.SCHEDULES_PAUSED === 'true') return;
    if (!runtime.configured) throw new Error('Gig worker configuration incomplete');
    if (controller.cron === '5-59/10 * * * *') {
      await scheduler().poll();
      return;
    }
    await scheduler().syncShows();
    if (env.SHOW_SYNC_LIVE === 'true') await browser().drain();
  },
};
