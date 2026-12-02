import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServiceSettings } from '../skills/confluence/scripts/lib/config.js';
import { createConfluenceService } from '../skills/confluence/scripts/lib/service.js';
import {
  createFooterComment,
  createInlineComment,
  createMutationPage,
  startMutationMockServer,
} from './helpers/mutation-mock-server.js';
import { parseJsonStdout, runCli } from './helpers/run-cli.js';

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

test('uploadPageAttachment sends X-Atlassian-Token: nocheck header and multipart minorEdit field', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Page' })]]);
  const server = await startMutationMockServer({ pages });
  try {
    await withService(server.url, async (service) => {
      const result = await service.uploadPageAttachment({
        locator: { pageId: 'page-1', spaceKey: 'DEMO' },
        filename: 'diagram.png',
        mediaType: 'image/png',
        bytes: Uint8Array.from([137, 80, 78, 71]),
      });
      assert.equal(result.filename, 'diagram.png');
      assert.equal(result.attachment.title, 'diagram.png');
      const upload = server.requests.find((entry) =>
        entry.method === 'POST'
        && entry.pathname === '/wiki/rest/api/content/page-1/child/attachment');
      assert.ok(upload);
      assertAuthorizedRequest(upload);
      assert.equal(upload.headers['x-atlassian-token'], 'nocheck');
      assert.match(String(upload.headers['content-type'] ?? ''), /^multipart\/form-data;/u);
      assert.equal(upload.query.minorEdit, undefined);
      assert.match(upload.rawBody ?? '', /name="minorEdit"\r?\n\r?\nfalse/u);

      await service.uploadPageAttachment({
        locator: { pageId: 'page-1', spaceKey: 'DEMO' },
        filename: 'updated.png',
        mediaType: 'image/png',
        bytes: Uint8Array.from([137, 80, 78, 71]),
        minorEdit: true,
      });
      const uploads = server.requests.filter((entry) =>
        entry.method === 'POST'
        && entry.pathname === '/wiki/rest/api/content/page-1/child/attachment');
      assert.equal(uploads.length, 2);
      assert.equal(uploads[1].headers['x-atlassian-token'], 'nocheck');
      assert.equal(uploads[1].query.minorEdit, undefined);
      assert.match(uploads[1].rawBody ?? '', /name="minorEdit"\r?\n\r?\ntrue/u);
    });
  } finally {
    await server.close();
  }
});

const tableAdfDocument = () => ({
  type: 'doc',
  version: 1,
  content: [{
    type: 'table',
    attrs: { layout: 'default' },
    content: [
      {
        type: 'tableRow',
        content: [{
          type: 'tableHeader',
          attrs: { colspan: 1, rowspan: 1 },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Column' }] }],
        }],
      },
      {
        type: 'tableRow',
        content: [{
          type: 'tableCell',
          attrs: { colspan: 1, rowspan: 1 },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Value' }] }],
        }],
      },
    ],
  }],
});

const simulateConfluenceNormalization = (rawBody) => {
  const doc = JSON.parse(rawBody);
  doc.content[0].attrs = { ...doc.content[0].attrs, localId: 'table-local-1' };
  const headerParagraph = doc.content[0].content[0].content[0].content[0];
  headerParagraph.attrs = { localId: 'para-local-1' };
  headerParagraph.content[0].marks = [{ type: 'strong' }];
  return JSON.stringify(doc);
};

test('renamePageTitle and setPageOwner accept Confluence-normalized ADF readback', async () => {
  const initialBody = JSON.stringify(tableAdfDocument());
  const pages = new Map([
    ['page-rename', createMutationPage({
      id: 'page-rename',
      title: 'Old title',
      bodyValue: initialBody,
      onUpdateBody: simulateConfluenceNormalization,
    })],
    ['page-owner', createMutationPage({
      id: 'page-owner',
      title: 'Owned page',
      ownerId: 'owner-old',
      bodyValue: initialBody,
      onUpdateBody: simulateConfluenceNormalization,
    })],
  ]);
  const server = await startMutationMockServer({ pages });
  try {
    await withService(server.url, async (service) => {
      const renamed = await service.renamePageTitle({
        locator: { pageId: 'page-rename', spaceKey: 'DEMO' },
        title: 'Renamed title',
      });
      assert.equal(renamed.title, 'Renamed title');

      const owned = await service.setPageOwner({
        locator: { pageId: 'page-owner', spaceKey: 'DEMO' },
        ownerId: 'owner-new',
      });
      assert.equal(owned.ownerId, 'owner-new');
    });
  } finally {
    await server.close();
  }
});

test('renamePageTitle and setPageOwner still reject semantic body changes on readback', async () => {
  const mutateText = (rawBody) => {
    const doc = JSON.parse(rawBody);
    doc.content[0].content[0].text = 'Mutated unexpectedly';
    return JSON.stringify(doc);
  };
  const pages = new Map([
    ['page-rename', createMutationPage({ id: 'page-rename', title: 'Old title', onUpdateBody: mutateText })],
    ['page-owner', createMutationPage({ id: 'page-owner', title: 'Owned page', ownerId: 'owner-old', onUpdateBody: mutateText })],
  ]);
  const server = await startMutationMockServer({ pages });
  try {
    await withService(server.url, async (service) => {
      await assert.rejects(
        () => service.renamePageTitle({
          locator: { pageId: 'page-rename', spaceKey: 'DEMO' },
          title: 'New title',
        }),
        /body changed during title rename readback/u,
      );
      await assert.rejects(
        () => service.setPageOwner({
          locator: { pageId: 'page-owner', spaceKey: 'DEMO' },
          ownerId: 'owner-new',
        }),
        /body changed during owner update readback/u,
      );
    });
  } finally {
    await server.close();
  }
});

test('comments CLI accepts --run-dir fallback and rejects when both --output-dir and --run-dir are omitted', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Page' })]]);
  const comments = new Map([['parent-1', createFooterComment({ commentId: 'parent-1', pageId: 'page-1' })]]);
  const server = await startMutationMockServer({ pages, comments });
  const runDir = await fs.mkdtemp(path.join(os.tmpdir(), 'confluence-comments-rundir-'));
  const env = testEnv(server.url);
  try {
    const readResult = await runCli(['comments', 'page-1', '--space', 'DEMO', '--run-dir', runDir], env);
    assert.equal(readResult.status, 0);
    const readPayload = parseJsonStdout(readResult);
    assert.equal(readPayload.action, 'comments');
    assert.equal(readPayload.count, 1);
    await fs.access(readPayload.artifactPath);
    await fs.access(readPayload.summaryPath);

    const createResult = await runCli([
      'comment-create', 'page-1', '--space', 'DEMO', '--body-text', 'New comment', '--run-dir', runDir,
    ], env);
    assert.equal(createResult.status, 0);
    const createPayload = parseJsonStdout(createResult);
    assert.equal(createPayload.action, 'comment-create');
    await fs.access(createPayload.artifactPath);

    const missingDirResult = await runCli(['comments', 'page-1', '--space', 'DEMO'], env);
    assert.notEqual(missingDirResult.status, 0);
    const missingPayload = parseJsonStdout(missingDirResult);
    assert.equal(missingPayload.status, 'failed');
    assert.match(missingPayload.reason, /Expected --output-dir/u);
  } finally {
    await server.close();
    await fs.rm(runDir, { recursive: true, force: true });
  }
});
