import http from 'node:http';
import { adfValue, closeMockHttpServer } from './mock-server.js';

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
  bodyValue: initialBodyValue,
  onUpdateBody,
}) => {
  let version = 1;
  let bodyValue = initialBodyValue ?? adfValue(text);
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
        _links: {
          webui: `/spaces/DEMO/pages/${id}/${encodeURIComponent(currentTitle)}`,
        },
      };
    },
    applyUpdate(body) {
      version += 1;
      if (typeof body.title === 'string') currentTitle = body.title;
      if (typeof body.ownerId === 'string') currentOwnerId = body.ownerId;
      if (body.body?.value !== undefined) {
        bodyValue = onUpdateBody === undefined ? body.body.value : onUpdateBody(body.body.value);
      }
    },
    moveUnder(parentId) {
      currentParentId = parentId;
    },
  };
};

export const startMutationMockServer = ({ pages, comments = new Map(), attachments = new Map() }) => {
  const requests = [];
  let nextCommentId = 1;
  let nextPageId = 1;
  let nextAttachmentId = 1;
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const bodyText = request.method === 'GET' || request.method === 'DELETE'
      ? ''
      : await readBody(request);
    const contentType = String(request.headers['content-type'] ?? '').toLowerCase();
    const isJsonBody = bodyText.trim().length > 0 && (contentType.includes('application/json') || !contentType.includes('multipart/form-data'));
    const body = isJsonBody ? JSON.parse(bodyText) : undefined;
    requests.push({
      method: request.method,
      pathname: url.pathname,
      search: url.search,
      query: Object.fromEntries(url.searchParams.entries()),
      headers: Object.fromEntries(
        Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value]),
      ),
      body,
      ...(bodyText.length > 0 && !isJsonBody ? { rawBody: bodyText } : {}),
    });

    if (request.method === 'POST' && url.pathname === '/wiki/api/v2/pages') {
      const pageId = `created-${nextPageId}`;
      nextPageId += 1;
      const created = createMutationPage({
        id: pageId,
        title: body.title,
        parentId: body.parentId,
        bodyValue: body.body?.representation === 'atlas_doc_format' ? body.body.value : undefined,
      });
      const payload = {
        ...created.payload(),
        body: body.body?.representation === undefined
          ? {}
          : { [body.body.representation]: {} },
      };
      pages.set(pageId, created);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(payload));
      return;
    }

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

    const pageCommentsMatch = /^\/wiki\/api\/v2\/pages\/([^/?]+)\/(footer|inline)-comments$/u.exec(url.pathname);
    if (request.method === 'GET' && pageCommentsMatch !== null) {
      const pageId = pageCommentsMatch[1];
      const kind = pageCommentsMatch[2];
      const results = [...comments.values()]
        .map((entry) => entry.payload())
        .filter((entry) => entry.pageId === pageId && (kind === 'inline' ? typeof entry.resolved === 'boolean' : typeof entry.resolved !== 'boolean'));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ results }));
      return;
    }

    const pageAttachmentsMatch = /^\/wiki\/api\/v2\/pages\/([^/?]+)\/attachments$/u.exec(url.pathname);
    if (request.method === 'GET' && pageAttachmentsMatch !== null) {
      const pageId = pageAttachmentsMatch[1];
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ results: attachments.get(pageId) ?? [] }));
      return;
    }

    const uploadAttachmentMatch = /^\/wiki\/rest\/api\/content\/([^/]+)\/child\/attachment$/u.exec(url.pathname);
    if (request.method === 'POST' && uploadAttachmentMatch !== null) {
      const pageId = uploadAttachmentMatch[1];
      if (!pages.has(pageId)) {
        response.writeHead(404);
        response.end('missing');
        return;
      }
      const filenameMatch = /filename="([^"]+)"/u.exec(bodyText);
      const title = filenameMatch?.[1] ?? `upload-${nextAttachmentId}.bin`;
      const attachmentId = `att-${nextAttachmentId}`;
      nextAttachmentId += 1;
      const record = {
        id: attachmentId,
        title,
        fileId: `file-${attachmentId}`,
        mediaType: 'image/png',
        fileSize: 4,
        version: { number: 1 },
        _links: { download: `/download/attachments/${pageId}/${title}` },
      };
      const existing = attachments.get(pageId) ?? [];
      attachments.set(pageId, [...existing, record]);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ results: [record] }));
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
    if (request.method === 'POST' && labelMatch !== null) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ results: body ?? [] }));
      return;
    }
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
        close: () => closeMockHttpServer(server),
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
