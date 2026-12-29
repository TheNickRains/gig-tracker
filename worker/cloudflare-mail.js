// Each invocation fits a small Gmail page and its dependent database writes.
// Only IDs, cursors and the recovery watermark are checkpointed. Supabase owns
// the canonical history cursor, so a crash can repeat work but cannot skip it.
async function mailboxStep(api, storage, artist, conn, token, email) {
  const key = 'recovery:' + artist;
  const source = conn.history_id || null;
  let step = await storage.get(key);
  if (step?.source !== source) step = null;
  if (!step && source) {
    try {
      const page = await api.historyPage(token, source);
      const ids = [...new Set((page.history || []).flatMap(row => (row.messagesAdded || []).map(item => item.message.id)))];
      const next = page.nextPageToken ? page.history?.at(-1)?.id : page.historyId;
      if (!next || (page.nextPageToken && next === source)) throw Error('Gmail history returned no advancing cursor');
      step = { source, stage:'history', ids, next, more:Boolean(page.nextPageToken) };
    } catch (err) { if (err.status !== 404) throw err; }
  }
  if (!step) {
    // Capture the high-water mark before starting the scan. A following
    // incremental pass picks up changes made while the scan was in progress.
    const profile = await api.profile(token);
    const contacts = await api.contacts(artist);
    step = {
      source, stage:'contacts', target:profile.historyId, email:profile.emailAddress,
      capturedAt:new Date().toISOString(), since:conn.history_synced_at || null,
      entries:[...new Set(Object.values(contacts).map(entry => entry.id))], pageToken:null,
    };
    await storage.put(key, step);
  }
  if (step.stage === 'history') {
    const contacts = await api.contacts(artist);
    for (const id of step.ids.slice(0, 3)) await api.readHistoryMessage(artist, token, email, contacts, id);
    step.ids = step.ids.slice(3);
    if (!step.ids.length) return { next:step.next, more:step.more, completedKey:key };
  } else if (step.stage === 'contacts' && step.entries.length) {
    const entry = step.entries[0];
    if (step.cleanup) {
      await api.purgeDrafts(token, step.cleanup.slice(0, 5));
      step.cleanup = step.cleanup.slice(5);
      if (!step.cleanup.length) { delete step.cleanup; step.entries.shift(); }
    } else {
      const result = await api.ingest(artist, token, entry, { pageToken:step.pageToken });
      step.pageToken = result.pageToken || null;
      if (!step.pageToken) {
        const rows = result.error ? [] : await api.logged(entry);
        if (rows.length) step.cleanup = rows;
        else step.entries.shift();
      }
    }
  } else {
    step.stage = 'inbox';
    const query = 'in:inbox' + (step.since ? ' after:' + Math.floor(Date.parse(step.since) / 1000) : '');
    const page = await api.searchPage(token, query, step.pageToken, 3);
    const contacts = await api.contacts(artist);
    for (const { id } of page.messages || []) await api.readInboxMessage(artist, token, step.email, contacts, id);
    step.pageToken = page.nextPageToken || null;
    if (!step.pageToken) return { next:step.target, more:true, syncedAt:step.capturedAt, completedKey:key };
  }
  await storage.put(key, step);
  return { more:true };
}
module.exports = { mailboxStep };
