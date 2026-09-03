import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createEditablePage, startMockConfluenceServer } from './helpers/mock-server.js';
import { parseJsonStdout, runCli } from './helpers/run-cli.js';

test('read-page writes local artifacts', async () => {
  const pages = new Map([['123', createEditablePage({ id: '123', title: 'Hello', text: 'World' })]]);
  const server = await startMockConfluenceServer(pages);
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'confluence-read-'));
  try {
    const result = await runCli(['read-page', '123', '--space', 'DEMO', '--output-dir', outputDir], {
      CONFLUENCE_BASE_URL: server.url,
      CONFLUENCE_EMAIL: 'user@example.com',
      CONFLUENCE_API_TOKEN: 'token',
    });
    assert.equal(result.status, 0);
    const payload = parseJsonStdout(result);
    assert.equal(payload.action, 'read-page');
    assert.equal(payload.pageId, '123');
    assert.equal(payload.url, `${server.url}/spaces/DEMO/pages/123/Hello`);
    await fs.access(payload.artifact.rawArtifactPath);
    await fs.access(payload.artifact.bodyArtifactPath);
  } finally {
    await server.close();
  }
});

test('search writes search artifact when output dir provided', async () => {
  const pages = new Map();
  const server = await startMockConfluenceServer(pages, [{
    id: '123',
    title: 'Hello',
    _links: { webui: '/spaces/DEMO/pages/123/Hello' },
  }]);
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'confluence-search-'));
  try {
    const result = await runCli(['search', '--query', 'hello', '--space', 'DEMO', '--output-dir', outputDir], {
      CONFLUENCE_BASE_URL: server.url,
      CONFLUENCE_EMAIL: 'user@example.com',
      CONFLUENCE_API_TOKEN: 'token',
    });
    assert.equal(result.status, 0);
    const payload = parseJsonStdout(result);
    assert.equal(payload.action, 'search');
    assert.equal(payload.results[0].url, `${server.url}/spaces/DEMO/pages/123/Hello`);
    assert.ok(payload.artifactPath);
    await fs.access(payload.artifactPath);
  } finally {
    await server.close();
  }
});

test('read-url replaces a non-browser page path with Confluence web UI metadata', async () => {
  const pages = new Map([['123', createEditablePage({ id: '123', title: 'Hello', text: 'World' })]]);
  const server = await startMockConfluenceServer(pages);
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'confluence-read-url-'));
  try {
    const result = await runCli(['read-url', `${server.url}/pages/123`, '--output-dir', outputDir], {
      CONFLUENCE_BASE_URL: server.url,
      CONFLUENCE_EMAIL: 'user@example.com',
      CONFLUENCE_API_TOKEN: 'token',
    });
    const payload = parseJsonStdout(result);
    assert.equal(payload.url, `${server.url}/spaces/DEMO/pages/123/Hello`);
    assert.equal(payload.artifact.sourceUrl, `${server.url}/pages/123`);
    assert.equal(payload.artifact.url, payload.url);
  } finally {
    await server.close();
  }
});
