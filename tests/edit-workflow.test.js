import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { adfValue, createEditablePage, startMockConfluenceServer } from './helpers/mock-server.js';
import { createMutationPage, startMutationMockServer } from './helpers/mutation-mock-server.js';
import { parseJsonStdout, runCli } from './helpers/run-cli.js';

const writeAfterAdf = async (dir, text) => {
  const filePath = path.join(dir, 'after.adf.json');
  await fs.writeFile(filePath, adfValue(text));
  return filePath;
};

test('preview apply rollback workflow uses explicit artifact directories', async () => {
  const pages = new Map([['123', createEditablePage({ id: '123', title: 'Editable', text: 'Before edit' })]]);
  const server = await startMockConfluenceServer(pages);
  const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'confluence-edit-'));
  try {
    const env = {
      CONFLUENCE_BASE_URL: server.url,
      CONFLUENCE_EMAIL: 'user@example.com',
      CONFLUENCE_API_TOKEN: 'token',
    };

    const materialized = parseJsonStdout(await runCli([
      'materialize-edit', '123', '--space', 'DEMO', '--scope', 'full', '--artifacts-dir', artifactsDir,
    ], env));
    assert.equal(materialized.action, 'materialize-edit');

    const afterPath = await writeAfterAdf(artifactsDir, 'After edit');
    const preview = parseJsonStdout(await runCli([
      'edit-preview-file',
      '--materialize-dir', materialized.materializeDir,
      '--after', afterPath,
      '--summary', 'Test edit',
      '--artifacts-dir', artifactsDir,
    ], env));
    assert.equal(preview.action, 'edit-preview-file');
    assert.ok(preview.previewDir);

    const diff = parseJsonStdout(await runCli(['edit-show-diff', '--preview-dir', preview.previewDir], env));
    assert.match(diff.diff, /After edit/u);

    const applied = parseJsonStdout(await runCli([
      'edit-apply', '--preview-dir', preview.previewDir,
    ], env));
    assert.equal(applied.action, 'edit-apply');
    assert.equal(applied.resultingVersionNumber, 2);

    const rolledBack = parseJsonStdout(await runCli([
      'edit-rollback', '123', '--space', 'DEMO', '--artifacts-dir', artifactsDir, '--range', 'last',
    ], env));
    assert.equal(rolledBack.action, 'edit-rollback');
    assert.equal(rolledBack.resultingVersionNumber, 3);
  } finally {
    await server.close();
  }
});

test('apply rejects stale preview when page version changed', async () => {
  const page = createEditablePage({ id: '123', title: 'Editable', text: 'Before edit' });
  const pages = new Map([['123', page]]);
  const server = await startMockConfluenceServer(pages);
  const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'confluence-stale-'));
  try {
    const env = {
      CONFLUENCE_BASE_URL: server.url,
      CONFLUENCE_EMAIL: 'user@example.com',
      CONFLUENCE_API_TOKEN: 'token',
    };
    const materialized = parseJsonStdout(await runCli([
      'materialize-edit', '123', '--space', 'DEMO', '--scope', 'full', '--artifacts-dir', artifactsDir,
    ], env));
    const afterPath = await writeAfterAdf(artifactsDir, 'After edit');
    const preview = parseJsonStdout(await runCli([
      'edit-preview-file',
      '--materialize-dir', materialized.materializeDir,
      '--after', afterPath,
      '--artifacts-dir', artifactsDir,
    ], env));
    page.applyUpdate({ body: { representation: 'atlas_doc_format', value: adfValue('External change') } });
    const failed = parseJsonStdout(await runCli([
      'edit-apply', '--preview-dir', preview.previewDir,
    ], env));
    assert.equal(failed.status, 'failed');
    assert.match(failed.reason, /changed from v1 to v2/u);
  } finally {
    await server.close();
  }
});

test('lifecycle-apply rejects re-applying an already applied preview', async () => {
  const pages = new Map([['page-1', createMutationPage({ id: 'page-1', title: 'Parent Page' })]]);
  const server = await startMutationMockServer({ pages });
  const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'confluence-lifecycle-idempotent-'));
  const env = {
    CONFLUENCE_BASE_URL: server.url,
    CONFLUENCE_EMAIL: 'user@example.com',
    CONFLUENCE_API_TOKEN: 'token',
  };
  try {
    const createPreview = parseJsonStdout(await runCli([
      'lifecycle-preview', 'page-1', '--space', 'DEMO',
      '--operation', 'create-page',
      '--title', 'Child Page',
      '--body-text', 'Child content',
      '--artifacts-dir', artifactsDir,
    ], env));
    assert.equal(createPreview.status, 'ok');

    const firstCreateApply = await runCli(['lifecycle-apply', '--preview-dir', createPreview.previewDir], env);
    assert.equal(firstCreateApply.status, 0);
    assert.equal(parseJsonStdout(firstCreateApply).action, 'lifecycle-apply');

    const savedCreatePreview = JSON.parse(await fs.readFile(path.join(createPreview.previewDir, 'preview.json'), 'utf8'));
    assert.equal(savedCreatePreview.status, 'applied');

    const requestCountAfterFirstCreate = server.requests.length;
    const secondCreateApply = await runCli(['lifecycle-apply', '--preview-dir', createPreview.previewDir], env);
    assert.notEqual(secondCreateApply.status, 0);
    const secondCreatePayload = parseJsonStdout(secondCreateApply);
    assert.equal(secondCreatePayload.status, 'failed');
    assert.match(secondCreatePayload.reason, /is not pending/u);
    assert.equal(server.requests.length, requestCountAfterFirstCreate);

    const labelPreview = parseJsonStdout(await runCli([
      'lifecycle-preview', 'page-1', '--space', 'DEMO',
      '--operation', 'add-page-labels',
      '--labels', 'release,docs',
      '--artifacts-dir', artifactsDir,
    ], env));
    assert.equal(labelPreview.status, 'ok');

    const firstLabelApply = await runCli(['lifecycle-apply', '--preview-dir', labelPreview.previewDir], env);
    assert.equal(firstLabelApply.status, 0);

    const requestCountAfterFirstLabel = server.requests.length;
    const secondLabelApply = await runCli(['lifecycle-apply', '--preview-dir', labelPreview.previewDir], env);
    assert.notEqual(secondLabelApply.status, 0);
    const secondLabelPayload = parseJsonStdout(secondLabelApply);
    assert.equal(secondLabelPayload.status, 'failed');
    assert.match(secondLabelPayload.reason, /is not pending/u);
    assert.equal(server.requests.length, requestCountAfterFirstLabel);

    // Previews applied by 0.2.0 left preview.json as pending while writing apply.json.
    const legacyPreview = parseJsonStdout(await runCli([
      'lifecycle-preview', 'page-1', '--space', 'DEMO',
      '--operation', 'add-page-labels',
      '--labels', 'legacy',
      '--artifacts-dir', artifactsDir,
    ], env));
    await fs.writeFile(path.join(legacyPreview.previewDir, 'apply.json'), '{"status":"applied"}\n');
    const requestCountBeforeLegacy = server.requests.length;
    const legacyReplay = await runCli(['lifecycle-apply', '--preview-dir', legacyPreview.previewDir], env);
    assert.notEqual(legacyReplay.status, 0);
    assert.match(parseJsonStdout(legacyReplay).reason, /is not pending/u);
    assert.equal(server.requests.length, requestCountBeforeLegacy);
  } finally {
    await server.close();
    await fs.rm(artifactsDir, { recursive: true, force: true });
  }
});
