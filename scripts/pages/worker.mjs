// Pages serves its HTML assets at extensionless URLs. Retain the original Node URLs too.
const documentPaths = new Map([
  ['/index.html', '/app'], ['/app/', '/app'],
  ['/landing.html', '/'], ['/terms.html', '/terms'], ['/terms/', '/terms'],
  ['/privacy.html', '/privacy'], ['/privacy/', '/privacy'],
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); }
    catch { return new Response('Invalid URL', { status: 400 }); }
    if (pathname.includes('\0')) return new Response('Invalid URL', { status: 400 });

    const alias = documentPaths.get(pathname);
    if (alias) url.pathname = alias;
    const response = await env.ASSETS.fetch(alias ? new Request(url, request) : request);
    if (response.status === 404 && ['GET', 'HEAD'].includes(request.method) &&
        !pathname.replace(/\/+$/, '').split('/').pop().includes('.')) {
      url.pathname = '/';
      return env.ASSETS.fetch(new Request(url, request));
    }
    return response;
  },
};
