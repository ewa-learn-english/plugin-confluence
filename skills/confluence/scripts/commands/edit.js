import fs from 'node:fs/promises';
import path from 'node:path';
import {
  fileEditScopeFromArguments,
  optionalOption,
  printJson,
  requireFlag,
  requireOption,
} from '../lib/args.js';
import {
  materializeConfluenceFileEdit,
  nativeBodyFromAdfArtifact,
  nativeBodyFromPage,
  nativeBodyHash,
  validateConfluenceAdfSchema,
  validateConfluenceFileEdit,
  confluenceAdfSchemaValidationIssues,
  confluenceNativeBodiesEquivalent,
  writeNativeBodyArtifact,
} from '../lib/adf.js';
import { createServiceSettings } from '../lib/config.js';
import { assertNoUnsafeDraft, rollbackUnsafeDraftWarning } from '../lib/draft-safety.js';
import { previewWorkflowFields } from '../lib/errors.js';
import {
  createFileEditId,
  createLifecyclePreviewId,
  createPreviewId,
  readJournal,
  readPreviewArtifact,
  upsertJournalEntry,
  writeJournal,
  writePreviewBundle,
} from '../lib/preview.js';
import {
  assertContiguousAppliedSuffix,
  expectedRollbackCurrentBodyHash,
  selectedRollbackEntries,
} from '../lib/rollback.js';
import {
  createConfluenceService,
  locatorFromArgument,
  requireVersionNumber,
} from '../lib/service.js';
import { buildTextBody } from './read.js';
import {
  ConfluenceWriteVerificationError,
  verifyAcceptedWrite,
  writeReadbackArtifacts,
} from '../lib/verification.js';

const readNativePage = async ({ locator, service }) =>
  service.readPage({ locator, bodyFormat: 'atlas_doc_format', includeVersions: true });

const previewPageMetadata = (page) => ({
  pageId: page.pageId,
  pageTitle: page.title,
  ...(page.sourceUrl === undefined ? {} : { pageUrl: page.sourceUrl }),
  versionNumber: requireVersionNumber(page),
});

const materializeDirectory = (artifactsDir, editId) =>
  path.join(path.resolve(artifactsDir), 'file-edits', editId);

const lifecyclePreviewDirectory = (artifactsDir, previewId) =>
  path.join(path.resolve(artifactsDir), 'lifecycle-previews', previewId);

const parseLabels = (raw) =>
  raw.split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0).map((entry) => {
    const [prefix, name] = entry.includes(':') ? entry.split(':', 2) : [undefined, entry];
    return prefix === undefined ? { name } : { prefix, name };
  });

const readBodyInput = async (args, usage) => {
  const bodyFile = optionalOption(args, 'body-file');
  const bodyText = optionalOption(args, 'body-text');
  if (bodyFile !== undefined) return await fs.readFile(bodyFile, 'utf8');
  if (bodyText !== undefined) return bodyText;
  throw new Error('Expected --body-text or --body-file.\n\n' + usage);
};

export const materializeEditCommand = async (args, usage) => {
  const artifactsDir = requireOption(args, 'artifacts-dir', usage);
  const service = createConfluenceService(createServiceSettings());
  const locator = locatorFromArgument(service, args, usage);
  const scope = fileEditScopeFromArguments(args, usage);
  const page = await readNativePage({ locator, service });
  await assertNoUnsafeDraft({ locator, page, service });
  const baseBody = nativeBodyFromPage(page);
  const materialized = materializeConfluenceFileEdit({ baseBody, scope });
  if (!materialized.ok) {
    throw new Error(`Confluence file edit materialization failed: ${materialized.issues.map((entry) => entry.message).join('; ')}`);
  }
  const editId = createFileEditId({
    pageId: page.pageId,
    scope,
    versionNumber: requireVersionNumber(page),
  });
  const directory = materializeDirectory(artifactsDir, editId);
  await fs.mkdir(directory, { recursive: true });
  const manifest = {
    schemaVersion: 1,
    kind: 'confluence-file-edit-session',
    editId,
    pageId: page.pageId,
    pageTitle: page.title,
    ...(page.sourceUrl === undefined ? {} : { pageUrl: page.sourceUrl }),
    baseVersionNumber: requireVersionNumber(page),
    baseBodyHash: materialized.beforeBodyHash,
    editableBodyHash: materialized.editableBodyHash,
    editScope: scope,
    manifestPath: path.join(directory, 'manifest.json'),
    beforeBodyPath: path.join(directory, 'before.adf.json'),
    editableBodyPath: path.join(directory, 'editable.adf.json'),
    editableTextPath: path.join(directory, 'editable.md'),
    createdAt: new Date().toISOString(),
  };
  await Promise.all([
    writeNativeBodyArtifact(manifest.beforeBodyPath, baseBody),
    writeNativeBodyArtifact(manifest.editableBodyPath, materialized.editableBody),
    fs.writeFile(manifest.editableTextPath, materialized.editableText ?? ''),
    fs.writeFile(manifest.manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`),
  ]);
  printJson({
    status: 'ok',
    action: 'materialize-edit',
    editId,
    materializeDir: directory,
    ...manifest,
  });
};

const createPreviewFromAfter = async (args, usage, { afterPath, materializeDir, summary }) => {
  const artifactsDir = requireOption(args, 'artifacts-dir', usage);
  const manifest = JSON.parse(await fs.readFile(path.join(materializeDir, 'manifest.json'), 'utf8'));
  const service = createConfluenceService(createServiceSettings());
  const locator = { pageId: manifest.pageId, ...(manifest.pageUrl === undefined ? {} : { url: manifest.pageUrl }) };
  const page = await readNativePage({ locator, service });
  await assertNoUnsafeDraft({ locator, page, service });
  if (requireVersionNumber(page) !== manifest.baseVersionNumber) {
    throw new Error(`Confluence page changed from v${manifest.baseVersionNumber} to v${requireVersionNumber(page)}; create a fresh materialization.`);
  }
  const baseBody = nativeBodyFromPage(page);
  if (nativeBodyHash(baseBody) !== manifest.baseBodyHash) {
    throw new Error('Confluence page body changed since materialization; create a fresh materialization.');
  }
  const replacementBody = await nativeBodyFromAdfArtifact(afterPath);
  const validation = validateConfluenceFileEdit({
    baseBody,
    replacementBody,
    scope: manifest.editScope,
  });
  if (!validation.ok) {
    throw new Error(`Confluence file preview validation failed: ${validation.issues.map((entry) => entry.message).join('; ')}`);
  }
  const previewId = createPreviewId({
    pageId: page.pageId,
    summary,
    versionNumber: requireVersionNumber(page),
  });
  const previewDir = path.join(path.resolve(artifactsDir), 'previews', previewId);
  const preview = await writePreviewBundle({
    previewId,
    previewDir,
    artifactsDir,
    page: previewPageMetadata(page),
    beforeBody: baseBody,
    afterBody: validation.body,
    beforeBodyHash: validation.beforeBodyHash,
    afterBodyHash: validation.afterBodyHash,
    beforeText: validation.beforeText,
    afterText: validation.afterText,
    editScope: manifest.editScope,
    summary,
    validation,
  });
  const entry = {
    ...preview,
    status: 'pending',
    materializeDir,
    editId: manifest.editId,
  };
  await upsertJournalEntry(artifactsDir, entry);
  return entry;
};

export const editPreviewFileCommand = async (args, usage) => {
  const materializeDir = path.resolve(requireOption(args, 'materialize-dir', usage));
  const afterPath = path.resolve(requireOption(args, 'after', usage));
  const summary = optionalOption(args, 'summary') ?? 'File-like Confluence edit';
  const entry = await createPreviewFromAfter(args, usage, { afterPath, materializeDir, summary });
  printJson({
    status: 'ok',
    action: 'edit-preview-file',
    previewId: entry.previewId,
    previewDir: entry.previewDir,
    ...previewWorkflowFields(entry),
  });
};

export const editShowDiffCommand = async (args, usage) => {
  const previewDir = path.resolve(requireOption(args, 'preview-dir', usage));
  const preview = await readPreviewArtifact(previewDir);
  const [diff, summaryMarkdown] = await Promise.all([
    fs.readFile(preview.diffPath, 'utf8'),
    fs.readFile(preview.summaryPath, 'utf8'),
  ]);
  printJson({
    status: 'ok',
    action: 'edit-show-diff',
    previewId: preview.previewId,
    previewStatus: preview.status,
    previewDir,
    diff,
    summaryMarkdown,
    ...previewWorkflowFields(preview),
  });
};

const applyPreviewEntry = async ({ preview, service }) => {
  if (preview.status !== 'pending') {
    throw new Error(`Confluence preview ${preview.previewId} is not pending.`);
  }
  const locator = {
    pageId: preview.pageId,
    ...(preview.pageUrl === undefined ? {} : { url: preview.pageUrl }),
  };
  const current = await readNativePage({ locator, service });
  await assertNoUnsafeDraft({ locator, page: current, service });
  if (requireVersionNumber(current) !== preview.baseVersionNumber) {
    throw new Error(`Confluence page changed from v${preview.baseVersionNumber} to v${requireVersionNumber(current)}; not applying preview.`);
  }
  const currentBody = nativeBodyFromPage(current);
  if (nativeBodyHash(currentBody) !== preview.baseBodyHash) {
    throw new Error('Confluence page body changed since preview; not applying preview.');
  }
  const body = await nativeBodyFromAdfArtifact(preview.afterBodyPath);
  const schemaValidation = validateConfluenceAdfSchema(JSON.parse(body.value));
  if (!schemaValidation.ok) {
    throw new Error(`Confluence preview validation failed before apply: ${confluenceAdfSchemaValidationIssues(schemaValidation).map((entry) => entry.message).join('; ')}`);
  }
  if (nativeBodyHash(body) !== preview.afterBodyHash) {
    throw new Error('Confluence preview after body artifact hash does not match preview metadata; not applying preview.');
  }
  const marker = `confluence-plugin preview=${preview.previewId}`;
  const update = await service.updatePage({
    pageId: current.pageId,
    title: current.title,
    status: current.status,
    body,
    expectedCurrentVersionNumber: requireVersionNumber(current),
    message: marker,
    minorEdit: false,
  });
  const verified = await verifyAcceptedWrite({
    expectedBody: body,
    expectedCurrentVersionNumber: requireVersionNumber(current),
    locator,
    operation: 'preview apply',
    readNativePage,
    service,
    update,
  });
  const readback = await writeReadbackArtifacts({
    bodyHash: verified.bodyHash,
    previewDir: preview.previewDir,
    page: verified.page,
    readbackBody: verified.readbackBody,
    ...(verified.readbackDiff === undefined ? {} : { readbackDiff: verified.readbackDiff }),
    verificationMode: verified.verificationMode,
  });
  return {
    ...preview,
    status: 'applied',
    appliedAt: new Date().toISOString(),
    readbackBodyHash: verified.bodyHash,
    readbackBodyPath: readback.readbackBodyPath,
    readbackPath: readback.readbackPath,
    resultingBodyHash: verified.bodyHash,
    resultingVersionNumber: verified.resultingVersionNumber,
    verificationMode: verified.verificationMode,
    versionMessage: marker,
  };
};

export const editApplyCommand = async (args, usage) => {
  const previewDir = path.resolve(requireOption(args, 'preview-dir', usage));
  const artifactsDir = requireOption(args, 'artifacts-dir', usage);
  const preview = await readPreviewArtifact(previewDir);
  const service = createConfluenceService(createServiceSettings());
  const applied = await applyPreviewEntry({ preview: { ...preview, previewDir }, service });
  await upsertJournalEntry(artifactsDir, applied);
  await fs.writeFile(path.join(previewDir, 'preview.json'), `${JSON.stringify(applied, undefined, 2)}\n`);
  printJson({
    status: 'ok',
    action: 'edit-apply',
    previewId: applied.previewId,
    previewDir,
    resultingVersionNumber: applied.resultingVersionNumber,
    verificationMode: applied.verificationMode,
    ...previewWorkflowFields(applied),
  });
};

export const applyFileEditCommand = async (args, usage) => {
  requireFlag(args, 'immediate', usage);
  const artifactsDir = requireOption(args, 'artifacts-dir', usage);
  const service = createConfluenceService(createServiceSettings());
  const locator = locatorFromArgument(service, args, usage);
  const scope = fileEditScopeFromArguments(args, usage);
  const afterPath = path.resolve(requireOption(args, 'after', usage));
  const page = await readNativePage({ locator, service });
  await assertNoUnsafeDraft({ locator, page, service });
  const baseBody = nativeBodyFromPage(page);
  const replacementBody = await nativeBodyFromAdfArtifact(afterPath);
  const validation = validateConfluenceFileEdit({ baseBody, replacementBody, scope });
  if (!validation.ok) {
    throw new Error(`Confluence file preview validation failed: ${validation.issues.map((entry) => entry.message).join('; ')}`);
  }
  const previewId = createPreviewId({
    pageId: page.pageId,
    summary: optionalOption(args, 'summary') ?? 'Immediate file-like Confluence edit',
    versionNumber: requireVersionNumber(page),
  });
  const previewDir = path.join(path.resolve(artifactsDir), 'previews', previewId);
  const preview = await writePreviewBundle({
    previewId,
    previewDir,
    artifactsDir,
    page: previewPageMetadata(page),
    beforeBody: baseBody,
    afterBody: validation.body,
    beforeBodyHash: validation.beforeBodyHash,
    afterBodyHash: validation.afterBodyHash,
    beforeText: validation.beforeText,
    afterText: validation.afterText,
    editScope: scope,
    summary: optionalOption(args, 'summary') ?? 'Immediate file-like Confluence edit',
    validation,
  });
  const applied = await applyPreviewEntry({ preview: { ...preview, previewDir }, service });
  await upsertJournalEntry(artifactsDir, applied);
  await fs.writeFile(path.join(previewDir, 'preview.json'), `${JSON.stringify(applied, undefined, 2)}\n`);
  printJson({
    status: 'ok',
    action: 'apply-file-edit',
    previewId: applied.previewId,
    previewDir,
    resultingVersionNumber: applied.resultingVersionNumber,
    ...previewWorkflowFields(applied),
  });
};

export const editRollbackCommand = async (args, usage) => {
  const service = createConfluenceService(createServiceSettings());
  const locator = locatorFromArgument(service, args, usage);
  const artifactsDir = requireOption(args, 'artifacts-dir', usage);
  const range = requireOption(args, 'range', usage);
  const journal = await readJournal(artifactsDir);
  const selected = selectedRollbackEntries(
    journal.entries.filter((entry) => entry.pageId === locator.pageId),
    range,
  );
  assertContiguousAppliedSuffix(selected);
  const current = await readNativePage({ locator, service });
  const latest = selected.at(-1);
  if (latest.resultingVersionNumber !== undefined && latest.resultingVersionNumber !== requireVersionNumber(current)) {
    throw new Error('Current Confluence version does not match the latest selected edit; not rolling back.');
  }
  const currentBody = nativeBodyFromPage(current);
  const latestBody = await nativeBodyFromAdfArtifact(latest.readbackBodyPath ?? latest.afterBodyPath);
  if (
    nativeBodyHash(currentBody) !== expectedRollbackCurrentBodyHash(latest)
    && !confluenceNativeBodiesEquivalent(currentBody, latestBody).equivalent
  ) {
    throw new Error('Current Confluence page body does not match the latest selected edit; not rolling back.');
  }
  const unsafeDraftWarning = await rollbackUnsafeDraftWarning({ locator, page: current, service });
  const first = selected[0];
  const beforeBody = await nativeBodyFromAdfArtifact(first.beforeBodyPath);
  const marker = `confluence-plugin rollback range=${range}`;
  const update = await service.updatePage({
    pageId: current.pageId,
    title: current.title,
    status: current.status,
    body: beforeBody,
    expectedCurrentVersionNumber: requireVersionNumber(current),
    message: marker,
    minorEdit: false,
  });
  const verified = await verifyAcceptedWrite({
    expectedBody: beforeBody,
    expectedCurrentVersionNumber: requireVersionNumber(current),
    locator,
    operation: 'rollback',
    readNativePage,
    service,
    update,
  });
  if (verified.verificationMode === 'readback_diff') {
    throw new Error('Confluence accepted the rollback but readback body did not match the intended rollback body.');
  }
  const rolledBackIds = new Set(selected.map((entry) => entry.previewId));
  const updatedJournal = {
    schemaVersion: 1,
    kind: 'confluence-edit-journal',
    entries: journal.entries.map((entry) =>
      rolledBackIds.has(entry.previewId)
        ? { ...entry, status: 'rolled_back', rolledBackAt: new Date().toISOString(), rollbackVersionNumber: verified.resultingVersionNumber }
        : entry),
  };
  await writeJournal(artifactsDir, updatedJournal);
  printJson({
    status: 'ok',
    action: 'edit-rollback',
    pageId: current.pageId,
    pageTitle: current.title,
    rolledBackPreviewIds: selected.map((entry) => entry.previewId),
    resultingVersionNumber: verified.resultingVersionNumber,
    ...(unsafeDraftWarning === undefined ? {} : { warnings: [unsafeDraftWarning] }),
  });
};

export const lifecyclePreviewCommand = async (args, usage) => {
  const artifactsDir = requireOption(args, 'artifacts-dir', usage);
  const service = createConfluenceService(createServiceSettings());
  const locator = locatorFromArgument(service, args, usage);
  const operation = requireOption(args, 'operation', usage);
  const previewId = createLifecyclePreviewId({ operation, pageId: locator.pageId });
  const previewDir = lifecyclePreviewDirectory(artifactsDir, previewId);
  await fs.mkdir(previewDir, { recursive: true });
  const page = await readNativePage({ locator, service });
  const preview = {
    schemaVersion: 1,
    kind: 'confluence-lifecycle-preview',
    previewId,
    previewDir,
    operation,
    pageId: locator.pageId,
    pageTitle: page.title,
    baseVersionNumber: requireVersionNumber(page),
    status: 'pending',
    createdAt: new Date().toISOString(),
    request: {},
  };
  if (operation === 'create-page') {
    preview.request = {
      title: requireOption(args, 'title', usage),
      bodyText: await readBodyInput(args, usage),
      parentLocator: locator,
    };
  } else if (operation === 'add-page-labels' || operation === 'remove-page-labels') {
    preview.request = { labels: parseLabels(requireOption(args, 'labels', usage)) };
  } else if (operation === 'rename-page-title') {
    preview.request = { title: requireOption(args, 'title', usage) };
  } else if (operation === 'move-page') {
    preview.request = {
      targetParent: requireOption(args, 'target-parent', usage),
      ...(optionalOption(args, 'target-space') === undefined ? {} : { targetSpaceKey: optionalOption(args, 'target-space') }),
    };
  } else if (operation === 'set-page-owner') {
    preview.request = { ownerId: requireOption(args, 'owner-id', usage) };
  } else {
    throw new Error(`Unsupported lifecycle operation ${JSON.stringify(operation)}.`);
  }
  await fs.writeFile(path.join(previewDir, 'preview.json'), `${JSON.stringify(preview, undefined, 2)}\n`);
  await fs.writeFile(path.join(previewDir, 'summary.md'), `# Lifecycle preview ${previewId}\n\nOperation: ${operation}\n`);
  printJson({ status: 'ok', action: 'lifecycle-preview', previewId, previewDir, operation });
};

export const lifecycleApplyCommand = async (args, usage) => {
  const previewDir = path.resolve(requireOption(args, 'preview-dir', usage));
  const preview = JSON.parse(await fs.readFile(path.join(previewDir, 'preview.json'), 'utf8'));
  const service = createConfluenceService(createServiceSettings());
  const locator = { pageId: preview.pageId };
  const current = await readNativePage({ locator, service });
  if (requireVersionNumber(current) !== preview.baseVersionNumber) {
    throw new Error('Confluence page changed since lifecycle preview; create a fresh preview.');
  }
  let result;
  if (preview.operation === 'create-page') {
    result = await service.createPage({
      parent: preview.request.parentLocator,
      title: preview.request.title,
      body: buildTextBody(preview.request.bodyText, optionalOption(args, 'body-format') ?? 'storage'),
    });
  } else if (preview.operation === 'add-page-labels') {
    result = await service.addPageLabels({ locator, labels: preview.request.labels });
  } else if (preview.operation === 'remove-page-labels') {
    result = await service.removePageLabels({ locator, labels: preview.request.labels });
  } else if (preview.operation === 'rename-page-title') {
    result = await service.renamePageTitle({ locator, title: preview.request.title });
  } else if (preview.operation === 'move-page') {
    result = await service.movePage({
      locator,
      targetParent: { pageId: preview.request.targetParent },
      ...(preview.request.targetSpaceKey === undefined ? {} : { targetSpaceKey: preview.request.targetSpaceKey }),
    });
  } else if (preview.operation === 'set-page-owner') {
    result = await service.setPageOwner({ locator, ownerId: preview.request.ownerId });
  }
  const applied = { ...preview, status: 'applied', appliedAt: new Date().toISOString(), result };
  await fs.writeFile(path.join(previewDir, 'apply.json'), `${JSON.stringify(applied, undefined, 2)}\n`);
  printJson({ status: 'ok', action: 'lifecycle-apply', previewId: preview.previewId, previewDir, operation: preview.operation, result });
};
