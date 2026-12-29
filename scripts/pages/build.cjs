const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { publicConfigScript } = require('./public-config.cjs');

const app = path.resolve(__dirname, '../../app');
const outputDefault = path.resolve(__dirname, '../../dist/pages');
const documents = { 'index.html': 'landing.html', 'app.html': 'index.html', 'privacy.html': 'privacy.html', 'terms.html': 'terms.html' };

function buildPages(output, env) {
  const config = publicConfigScript(env);
  const assets = fs.readdirSync(app, { withFileTypes: true }).filter(entry =>
    entry.isFile() && !entry.name.startsWith('.') && entry.name !== 'config.js' &&
    /\.(png|jpg|jpeg|webp|svg|ico|js|json|css|woff2?)$/i.test(entry.name)
  ).map(entry => entry.name);
  const staticRoutes = ['/', '/config.js', ...assets.map(name => '/' + encodeURIComponent(name))];
  const metadata = {
    'config.js': config,
    '404.html': '<!doctype html><meta charset="utf-8"><title>Not found</title><p>Not found</p>\n',
    '_headers': '/config.js\n  Cache-Control: no-store\n/sw.js\n  Cache-Control: no-cache\n  Service-Worker-Allowed: /\n',
    '_routes.json': JSON.stringify({ version: 1, include: ['/*'], exclude: staticRoutes }, null, 2) + '\n',
  };

  fs.mkdirSync(output, { recursive: true });
  const generated = new Set([...assets, ...Object.keys(documents), ...Object.keys(metadata), '_worker.js']);
  if (fs.readdirSync(output).some(file => !generated.has(file))) {
    throw new Error('Use an empty output directory or the previous Pages build directory');
  }
  for (const asset of assets) fs.copyFileSync(path.join(app, asset), path.join(output, asset));
  for (const [name, source] of Object.entries(documents)) {
    const document = fs.readFileSync(path.join(app, source), 'utf8');
    // Returning browsers may keep the unversioned script for four hours.
    const html = name === 'app.html' ? document.replace('src="/draft-store.js"', () => {
      const version = createHash('sha256').update(fs.readFileSync(path.join(output, 'draft-store.js'))).digest('hex').slice(0, 12);
      return 'src="/draft-store.js?v=' + version + '"';
    }) : document;
    fs.writeFileSync(path.join(output, name), html);
  }
  for (const [name, content] of Object.entries(metadata)) fs.writeFileSync(path.join(output, name), content);
  fs.copyFileSync(path.join(__dirname, 'worker.mjs'), path.join(output, '_worker.js'));
}

if (require.main === module) {
  const output = process.argv[2] ? path.resolve(process.argv[2]) : outputDefault;
  buildPages(output, process.env);
  console.log(`Built Gig Collective Pages site in ${output}`);
}

module.exports = { buildPages };
