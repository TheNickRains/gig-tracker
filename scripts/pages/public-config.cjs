function publicOrigin(value, name) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${name} must be a public HTTPS origin or a local development origin`);
  }
  return url.origin;
}

function publicConfigScript(env) {
  const key = env.SUPABASE_ANON_KEY || '';
  let role;
  try { role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role; } catch {}
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && role !== 'anon') {
    throw new Error('SUPABASE_ANON_KEY must be a Supabase publishable key or legacy anon key');
  }
  const config = {
    SUPABASE_URL: publicOrigin(env.SUPABASE_URL, 'SUPABASE_URL'),
    SUPABASE_ANON_KEY: key,
  };
  if (env.WORKER_PUBLIC_URL) config.WORKER_URL = publicOrigin(env.WORKER_PUBLIC_URL, 'WORKER_PUBLIC_URL');
  return `window.GIG_CONFIG = ${JSON.stringify(config)};\n`;
}

module.exports = { publicConfigScript, publicOrigin };
