import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { createServiceSettings } from '../skills/confluence/scripts/lib/config.js';
import { createConfluenceService } from '../skills/confluence/scripts/lib/service.js';
import {
  createFooterComment,
  createInlineComment,
  createMutationPage,
  startMutationMockServer,
} from './helpers/mutation-mock-server.js';

const testEnv = (baseUrl) => ({
  CONFLUENCE_BASE_URL: baseUrl,
  CONFLUENCE_EMAIL: 'user@example.com',
  CONFLUENCE_API_TOKEN: 'token',
});

const expectedAuthorizationHeader = () =>
  `Basic ${Buffer.from('user@example.com:token').toString('base64')}`;

const assertAuthorizedRequest = (request) => {
  assert.equal(request.headers.authorization, expectedAuthorizationHeader());
};

const withService = async (baseUrl, run) => {
  const previous = {
    CONFLUENCE_BASE_URL: process.env.CONFLUENCE_BASE_URL,
    CONFLUENCE_EMAIL: process.env.CONFLUENCE_EMAIL,
    CONFLUENCE_API_TOKEN: process.env.CONFLUENCE_API_TOKEN,
  };
  Object.assign(process.env, testEnv(baseUrl));
  try {
    return await run(createConfluenceService(createServiceSettings()));
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

const requestPaths = (requests) => requests.map((entry) => `${entry.method} ${entry.pathname}`);

test('createFooterComment uses POST /footer-comments with pageId body', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Page' })]]);
  const server = await startMutationMockServer({ pages });
  try {
    await withService(server.url, async (service) => {
      const comment = await service.createFooterComment({
        locator: { pageId: 'page-1', spaceKey: 'DEMO' },
        body: { representation: 'storage', value: '<p>hello</p>' },
      });
      assert.equal(comment.commentId, 'footer-1');
      assert.ok(requestPaths(server.requests).includes('POST /wiki/api/v2/footer-comments'));
      assert.ok(!requestPaths(server.requests).some((entry) => /\/pages\/page-1\/footer-comments$/u.test(entry)));
      const post = server.requests.find((entry) => entry.method === 'POST' && entry.pathname === '/wiki/api/v2/footer-comments');
      assert.equal(post.body.pageId, 'page-1');
      assert.equal(post.body.body.value, '<p>hello</p>');
    });
  } finally {
    await server.close();
  }
});

test('replyToFooterComment GETs parent then POSTs /footer-comments with parentCommentId', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Page' })]]);
  const comments = new Map([['parent-1', createFooterComment({ commentId: 'parent-1', pageId: 'page-1' })]]);
  const server = await startMutationMockServer({ pages, comments });
  try {
    await withService(server.url, async (service) => {
      const comment = await service.replyToFooterComment({
        locator: { pageId: 'page-1', spaceKey: 'DEMO' },
        parentCommentId: 'parent-1',
        body: { representation: 'storage', value: '<p>reply</p>' },
      });
      assert.equal(comment.commentId, 'footer-1');
      const paths = requestPaths(server.requests);
      assert.ok(paths.includes('GET /wiki/api/v2/footer-comments/parent-1'));
      assert.ok(paths.includes('POST /wiki/api/v2/footer-comments'));
      assert.ok(!paths.some((entry) => entry.includes('/children')));
      const post = server.requests.find((entry) => entry.method === 'POST' && entry.pathname === '/wiki/api/v2/footer-comments');
      assert.equal(post.body.parentCommentId, 'parent-1');
      assert.equal(post.body.body.value, '<p>reply</p>');
      assert.equal(post.body.pageId, undefined);
    });
  } finally {
    await server.close();
  }
});

test('resolveComment GETs inline comment, checks version, then PUTs resolved payload', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Page' })]]);
  const comments = new Map([['inline-1', createInlineComment({ commentId: 'inline-1', pageId: 'page-1', versionNumber: 3 })]]);
  const server = await startMutationMockServer({ pages, comments });
  try {
    await withService(server.url, async (service) => {
      const comment = await service.resolveComment({
        locator: { pageId: 'page-1', spaceKey: 'DEMO' },
        kind: 'inline',
        commentId: 'inline-1',
        expectedCurrentVersionNumber: 3,
        bodyFormat: 'storage',
        message: 'done',
      });
      assert.equal(comment.resolved, true);
      const getIndex = server.requests.findIndex((entry) =>
        entry.method === 'GET' && entry.pathname === '/wiki/api/v2/inline-comments/inline-1');
      const putIndex = server.requests.findIndex((entry) =>
        entry.method === 'PUT' && entry.pathname === '/wiki/api/v2/inline-comments/inline-1');
      assert.ok(getIndex >= 0 && putIndex > getIndex);
      const put = server.requests[putIndex];
      assert.equal(put.body.resolved, true);
      assert.equal(put.body.version.number, 4);
      assert.equal(put.body.version.message, 'done');
    });
  } finally {
    await server.close();
  }
});

test('resolveComment rejects stale expected version before PUT', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Page' })]]);
  const comments = new Map([['inline-1', createInlineComment({ commentId: 'inline-1', pageId: 'page-1', versionNumber: 5 })]]);
  const server = await startMutationMockServer({ pages, comments });
  try {
    await withService(server.url, async (service) => {
      await assert.rejects(
        () => service.resolveComment({
          locator: { pageId: 'page-1', spaceKey: 'DEMO' },
          kind: 'inline',
          commentId: 'inline-1',
          expectedCurrentVersionNumber: 3,
          bodyFormat: 'storage',
        }),
        /does not match expected current version 3/u,
      );
      assert.ok(!server.requests.some((entry) => entry.method === 'PUT'));
    });
  } finally {
    await server.close();
  }
});

test('movePage uses rest move append and verifies parentId readback', async () => {
  const pages = new Map([
    ['source-1', createMutationPage({ id: 'source-1', title: 'Source', parentId: 'old-parent' })],
    ['target-1', createMutationPage({ id: 'target-1', title: 'Target' })],
  ]);
  const server = await startMutationMockServer({ pages });
  try {
    await withService(server.url, async (service) => {
      const result = await service.movePage({
        locator: { pageId: 'source-1', spaceKey: 'DEMO' },
        targetParent: { pageId: 'target-1', spaceKey: 'DEMO' },
      });
      assert.equal(result.parentId, 'target-1');
      const move = server.requests.find((entry) =>
        entry.method === 'PUT'
        && entry.pathname === '/wiki/rest/api/content/source-1/move/append/target-1');
      assert.ok(move);
      assertAuthorizedRequest(move);
      assert.ok(!server.requests.some((entry) => entry.pathname === '/wiki/api/v2/pages/source-1/move'));
    });
  } finally {
    await server.close();
  }
});

test('movePage rejects moving a page under itself', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Page' })]]);
  const server = await startMutationMockServer({ pages });
  try {
    await withService(server.url, async (service) => {
      await assert.rejects(
        () => service.movePage({
          locator: { pageId: 'page-1', spaceKey: 'DEMO' },
          targetParent: { pageId: 'page-1', spaceKey: 'DEMO' },
        }),
        /cannot be moved under itself/u,
      );
      assert.ok(!server.requests.some((entry) => entry.pathname.includes('/move/append/')));
    });
  } finally {
    await server.close();
  }
});

test('removePageLabels sends one name query with prefix:name', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Page' })]]);
  const server = await startMutationMockServer({ pages });
  try {
    await withService(server.url, async (service) => {
      await service.removePageLabels({
        locator: { pageId: 'page-1', spaceKey: 'DEMO' },
        labels: [{ prefix: 'global', name: 'release' }, { name: 'draft' }],
      });
      const deletes = server.requests.filter((entry) => entry.method === 'DELETE');
      assert.equal(deletes.length, 2);
      for (const entry of deletes) assertAuthorizedRequest(entry);
      assert.equal(deletes[0].query.name, 'global:release');
      assert.equal(deletes[0].query.prefix, undefined);
      assert.equal(deletes[1].query.name, 'draft');
    });
  } finally {
    await server.close();
  }
});

test('setPageOwner preserves page body in PUT and verifies owner readback', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Page', ownerId: 'owner-old', text: 'Keep me' })]]);
  const server = await startMutationMockServer({ pages });
  try {
    await withService(server.url, async (service) => {
      const result = await service.setPageOwner({
        locator: { pageId: 'page-1', spaceKey: 'DEMO' },
        ownerId: 'owner-new',
      });
      assert.equal(result.pageId, 'page-1');
      const put = server.requests.find((entry) => entry.method === 'PUT' && entry.pathname === '/wiki/api/v2/pages/page-1');
      assert.equal(put.body.ownerId, 'owner-new');
      assert.equal(put.body.title, 'Page');
      assert.match(put.body.body.value, /Keep me/u);
      assert.equal(put.body.version.number, 2);
      assert.equal(pages.get('page-1').payload().ownerId, 'owner-new');
    });
  } finally {
    await server.close();
  }
});

test('renamePageTitle verifies title and body readback', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Old title', text: 'Stable body' })]]);
  const server = await startMutationMockServer({ pages });
  try {
    await withService(server.url, async (service) => {
      const result = await service.renamePageTitle({
        locator: { pageId: 'page-1', spaceKey: 'DEMO' },
        title: 'New title',
      });
      assert.equal(result.title, 'New title');
      const put = server.requests.find((entry) => entry.method === 'PUT' && entry.pathname === '/wiki/api/v2/pages/page-1');
      assert.equal(put.body.title, 'New title');
      assert.match(put.body.body.value, /Stable body/u);
      assert.equal(pages.get('page-1').payload().title, 'New title');
    });
  } finally {
    await server.close();
  }
});
