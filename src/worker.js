export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/api/health' && request.method === 'GET') {
      return new Response(
        JSON.stringify({
          ok: true,
          app: 'NET-Flex',
          version: '1.3.3',
          pwa: true,
          engine: 'plugin-declarative',
          mode: 'hosting',
          extensionDownloadUrl: '/extension/net-flex-extension.zip',
          userscriptUrl: '/extension/net-flex-companion.user.js',
          minExtensionVersion: '1.0.0',
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    if (pathname.startsWith('/api/')) {
      return new Response(
        JSON.stringify({ ok: false, error: 'Backend API disabled (hosting-only worker)' }),
        {
          status: 404,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    return env.ASSETS.fetch(request);
  },
};
