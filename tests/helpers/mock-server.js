import http from 'node:http';

export const closeMockHttpServer = (server) => new Promise((resolve, reject) => {
  if (typeof server.closeAllConnections === 'function') {
    server.closeAllConnections();
  } else if (typeof server.closeIdleConnections === 'function') {
    server.closeIdleConnections();
  }
  server.close((error) => (error ? reject(error) : resolve()));
});

export const startMockConfluenceServer = (pages, searchResults = []) => {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    requests.push(`${request.method} ${request.url}`);
    const url = new URL(request.url, 'http://127.0.0.1');
    const pageMatch = /^\/wiki\/api\/v2\/pages\/([^/?]+)$/u.exec(url.pathname);
    if (request.method === 'GET' && pageMatch !== null) {
      const page = pages.get(pageMatch[1]);
      if (page === undefined) {
        response.writeHead(404);
        response.end('missing');
        return;
      }
      if (url.searchParams.get('get-draft') === 'true' && page.draft) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(page.draftPayload()));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(page.payload()));
      return;
    }
    if (request.method === 'PUT' && pageMatch !== null) {
      const body = JSON.parse(await readBody(request));
      const page = pages.get(pageMatch[1]);
      if (page === undefined) {
        response.writeHead(404);
        response.end('missing');
        return;
      }
      page.applyUpdate(body);
      const updatePayload = page.payload();
      delete updatePayload.body;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(updatePayload));
      return;
    }
    if (request.method === 'GET' && (url.pathname === '/rest/api/content/search' || url.pathname === '/wiki/rest/api/content/search')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ results: searchResults }));
      return;
    }
    response.writeHead(404);
    response.end('not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        url: `http://127.0.0.1:${address.port}/wiki`,
        requests,
        close: () => closeMockHttpServer(server),
      });
    });
  });
};

const readBody = (request) => new Promise((resolve, reject) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('error', reject);
  request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});

export const adfValue = (text) => JSON.stringify({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

export const createEditablePage = ({ id, title, text, spaceKey = 'DEMO' }) => {
  let bodyValue = adfValue(text);
  let version = 1;
  return {
    draft: false,
    draftPayload() {
      return {
        id,
        title,
        status: 'draft',
        spaceKey,
        spaceId: 'space-1',
        version: { number: version },
        body: { atlas_doc_format: { value: adfValue('draft body') } },
      };
    },
    payload() {
      return {
        id,
        title,
        status: 'current',
        spaceKey,
        spaceId: 'space-1',
        version: { number: version, createdAt: '2026-07-01T00:00:00.000Z' },
        body: {
          atlas_doc_format: { value: bodyValue },
          storage: { value: `<p>${title}</p>` },
        },
        _links: {
          webui: `/spaces/${spaceKey}/pages/${id}/${encodeURIComponent(title)}`,
        },
      };
    },
    applyUpdate(body) {
      version += 1;
      bodyValue = body.body.value;
    },
  };
};
