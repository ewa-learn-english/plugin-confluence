import http from 'node:http';
import { adfValue } from './mock-server.js';

const readBody = (request) => new Promise((resolve, reject) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('error', reject);
  request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});

export const createMutationPage = ({
  id,
  title,
  parentId,
  ownerId,
  text = 'Page body',
}) => {
  let version = 1;
  let bodyValue = adfValue(text);
  let currentTitle = title;
  let currentParentId = parentId;
  let currentOwnerId = ownerId;
  return {
    payload() {
      return {
        id,
        title: currentTitle,
        status: 'current',
        spaceKey: 'DEMO',
        spaceId: 'space-1',
        ...(currentParentId === undefined ? {} : { parentId: currentParentId }),
        ...(currentOwnerId === undefined ? {} : { ownerId: currentOwnerId }),
        version: { number: version },
        body: {
          atlas_doc_format: { value: bodyValue },
          storage: { value: `<p>${currentTitle}</p>` },
        },
      };
    },
    applyUpdate(body) {
      version += 1;
      if (typeof body.title === 'string') currentTitle = body.title;
      if (typeof body.ownerId === 'string') currentOwnerId = body.ownerId;
      if (body.body?.value !== undefined) bodyValue = body.body.value;
    },
    moveUnder(parentId) {
      currentParentId = parentId;
    },
  };
};

export const startMutationMockServer = ({ pages, comments = new Map() }) => {
  const requests = [];
  let nextCommentId = 1;
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const bodyText = request.method === 'GET' || request.method === 'DELETE'
      ? ''
      : await readBody(request);
    const body = bodyText.trim().length === 0 ? undefined : JSON.parse(bodyText);
    requests.push({
      method: request.method,
      pathname: url.pathname,
      search: url.search,
      query: Object.fromEntries(url.searchParams.entries()),
      headers: Object.fromEntries(
        Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value]),
      ),
      body,
    });

    const pageMatch = /^\/wiki\/api\/v2\/pages\/([^/?]+)$/u.exec(url.pathname);
    if (request.method === 'GET' && pageMatch !== null) {
      const page = pages.get(pageMatch[1]);
      if (page === undefined) {
        response.writeHead(404);
        response.end('missing');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(page.payload()));
      return;
    }

    if (request.method === 'PUT' && pageMatch !== null) {
      const page = pages.get(pageMatch[1]);
      if (page === undefined) {
        response.writeHead(404);
        response.end('missing');
        return;
      }
      page.applyUpdate(body);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(page.payload()));
      return;
    }

    const footerCommentMatch = /^\/wiki\/api\/v2\/footer-comments(?:\/([^/?]+))?$/u.exec(url.pathname);
    if (footerCommentMatch !== null) {
      if (request.method === 'GET' && footerCommentMatch[1] !== undefined) {
        const comment = comments.get(footerCommentMatch[1]);
        if (comment === undefined) {
          response.writeHead(404);
          response.end('missing');
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(comment.payload()));
        return;
      }
      if (request.method === 'POST' && footerCommentMatch[1] === undefined) {
        const commentId = `footer-${nextCommentId}`;
        nextCommentId += 1;
        const comment = {
          payload() {
            return {
              id: commentId,
              pageId: body.pageId,
              ...(body.parentCommentId === undefined ? {} : { parentId: body.parentCommentId }),
              version: { number: 1 },
              body: {
                storage: { value: body.body.value },
              },
            };
          },
        };
        comments.set(commentId, comment);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(comment.payload()));
        return;
      }
    }

    const inlineCommentMatch = /^\/wiki\/api\/v2\/inline-comments(?:\/([^/?]+))?$/u.exec(url.pathname);
    if (inlineCommentMatch !== null && inlineCommentMatch[1] !== undefined) {
      const commentId = inlineCommentMatch[1];
      const comment = comments.get(commentId);
      if (comment === undefined) {
        response.writeHead(404);
        response.end('missing');
        return;
      }
      if (request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(comment.payload()));
        return;
      }
      if (request.method === 'PUT') {
        comment.applyResolve(body);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(comment.payload()));
        return;
      }
    }

    const moveMatch = /^\/wiki\/rest\/api\/content\/([^/]+)\/move\/append\/([^/?]+)$/u.exec(url.pathname);
    if (request.method === 'PUT' && moveMatch !== null) {
      const source = pages.get(moveMatch[1]);
      if (source === undefined) {
        response.writeHead(404);
        response.end('missing');
        return;
      }
      source.moveUnder(moveMatch[2]);
      response.writeHead(204);
      response.end();
      return;
    }

    const labelMatch = /^\/wiki\/rest\/api\/content\/([^/]+)\/label$/u.exec(url.pathname);
    if (request.method === 'DELETE' && labelMatch !== null) {
      response.writeHead(204);
      response.end();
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
        close: () => new Promise((res, rej) => server.close((err) => (err ? rej(err) : res()))),
      });
    });
  });
};

export const createInlineComment = ({ commentId, pageId, versionNumber = 2, resolved = false }) => {
  let version = versionNumber;
  let isResolved = resolved;
  return {
    payload() {
      return {
        id: commentId,
        pageId,
        version: { number: version },
        resolved: isResolved,
        body: { storage: { value: '<p>inline</p>' } },
      };
    },
    applyResolve(body) {
      version = body.version.number;
      isResolved = body.resolved === true;
    },
  };
};

export const createFooterComment = ({ commentId, pageId }) => ({
  payload() {
    return {
      id: commentId,
      pageId,
      version: { number: 1 },
      body: { storage: { value: '<p>parent</p>' } },
    };
  },
});
