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
    await fs.access(payload.artifact.rawArtifactPath);
    await fs.access(payload.artifact.bodyArtifactPath);
  } finally {
    await server.close();
  }
});

test('search writes search artifact when output dir provided', async () => {
  const pages = new Map();
  const server = await startMockConfluenceServer(pages);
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
    assert.ok(payload.artifactPath);
    await fs.access(payload.artifactPath);
  } finally {
    await server.close();
  }
});
