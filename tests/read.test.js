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
    const markdown = await fs.readFile(payload.artifact.bodyArtifactPath, 'utf8');
    assert.match(markdown, /\nWorld\n$/u);
    assert.ok(!markdown.includes('"type":"doc"'));
  } finally {
    await server.close();
  }
});

test('read-page renders readable text from ADF in page.md instead of raw JSON', async () => {
  const richAdf = JSON.stringify({
    type: 'doc',
    version: 1,
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Overview' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'First paragraph.' }] },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item one' }] }] },
        ],
      },
    ],
  });
  const pages = new Map([['123', createEditablePage({ id: '123', title: 'Guide', bodyValue: richAdf })]]);
  const server = await startMockConfluenceServer(pages);
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'confluence-read-adf-'));
  try {
    const result = await runCli(['read-page', '123', '--space', 'DEMO', '--output-dir', outputDir], {
      CONFLUENCE_BASE_URL: server.url,
      CONFLUENCE_EMAIL: 'user@example.com',
      CONFLUENCE_API_TOKEN: 'token',
    });
    assert.equal(result.status, 0);
    const payload = parseJsonStdout(result);
    const markdown = await fs.readFile(payload.artifact.bodyArtifactPath, 'utf8');
    assert.match(markdown, /^# Guide\n/u);
    assert.match(markdown, /## Overview\nFirst paragraph\.\n- Item one/u);
    assert.ok(!markdown.includes('"type":"doc"'));
  } finally {
    await server.close();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('read-page renders empty valid ADF without dumping JSON and falls back on malformed ADF', async () => {
  const emptyAdf = JSON.stringify({ type: 'doc', version: 1, content: [] });
  const malformedAdf = '{not-valid-adf-json';
  const invalidStructureAdf = JSON.stringify({ type: 'doc', version: 1, content: 'not-an-array' });
  const pages = new Map([
    ['124', createEditablePage({ id: '124', title: 'Empty', bodyValue: emptyAdf })],
    ['125', createEditablePage({ id: '125', title: 'Malformed', bodyValue: malformedAdf })],
    ['126', createEditablePage({ id: '126', title: 'InvalidStructure', bodyValue: invalidStructureAdf })],
  ]);
  const server = await startMockConfluenceServer(pages);
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'confluence-read-fallback-'));
  const env = {
    CONFLUENCE_BASE_URL: server.url,
    CONFLUENCE_EMAIL: 'user@example.com',
    CONFLUENCE_API_TOKEN: 'token',
  };
  try {
    const emptyResult = await runCli(['read-page', '124', '--space', 'DEMO', '--output-dir', outputDir], env);
    assert.equal(emptyResult.status, 0);
    const emptyPayload = parseJsonStdout(emptyResult);
    const emptyMarkdown = await fs.readFile(emptyPayload.artifact.bodyArtifactPath, 'utf8');
    assert.ok(!emptyMarkdown.includes('"type":"doc"'));

    const fallbackResult = await runCli(['read-page', '125', '--space', 'DEMO', '--output-dir', outputDir], env);
    assert.equal(fallbackResult.status, 0);
    const fallbackPayload = parseJsonStdout(fallbackResult);
    const fallbackMarkdown = await fs.readFile(fallbackPayload.artifact.bodyArtifactPath, 'utf8');
    assert.ok(fallbackMarkdown.includes(malformedAdf));

    const invalidStructureResult = await runCli(['read-page', '126', '--space', 'DEMO', '--output-dir', outputDir], env);
    assert.equal(invalidStructureResult.status, 0);
    const invalidStructurePayload = parseJsonStdout(invalidStructureResult);
    const invalidStructureMarkdown = await fs.readFile(invalidStructurePayload.artifact.bodyArtifactPath, 'utf8');
    assert.ok(invalidStructureMarkdown.includes(invalidStructureAdf));
  } finally {
    await server.close();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});
