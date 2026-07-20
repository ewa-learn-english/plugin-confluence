import fs from 'node:fs/promises';
import path from 'node:path';
import { formatConfluenceNativeJson, hashConfluenceNativeJson } from './adf.js';

export const JOURNAL_FILENAME = 'journal.json';

export const previewDirectoryFromId = (artifactsDir, previewId) =>
  path.join(path.resolve(artifactsDir), 'previews', previewId);

export const readJournal = async (artifactsDir) => {
  const journalPath = path.join(path.resolve(artifactsDir), JOURNAL_FILENAME);
  try {
    const raw = await fs.readFile(journalPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed?.kind !== 'confluence-edit-journal' || !Array.isArray(parsed.entries)) {
      return { schemaVersion: 1, kind: 'confluence-edit-journal', entries: [] };
    }
    return parsed;
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { schemaVersion: 1, kind: 'confluence-edit-journal', entries: [] };
    }
    throw error;
  }
};

export const writeJournal = async (artifactsDir, journal) => {
  const journalPath = path.join(path.resolve(artifactsDir), JOURNAL_FILENAME);
  await fs.mkdir(path.dirname(journalPath), { recursive: true });
  await fs.writeFile(journalPath, `${JSON.stringify(journal, undefined, 2)}\n`);
};

export const upsertJournalEntry = async (artifactsDir, entry) => {
  const journal = await readJournal(artifactsDir);
  const entries = journal.entries.filter((existing) => existing.previewId !== entry.previewId);
  const updated = {
    schemaVersion: 1,
    kind: 'confluence-edit-journal',
    entries: [...entries, entry],
  };
  await writeJournal(artifactsDir, updated);
  return updated;
};

export const readPreviewArtifact = async (previewDir) => {
  const previewPath = path.join(path.resolve(previewDir), 'preview.json');
  const raw = await fs.readFile(previewPath, 'utf8');
  return JSON.parse(raw);
};

export const requirePreviewArtifactsDir = (preview, previewDir) => {
  const resolvedPreviewDir = path.resolve(previewDir);
  if (typeof preview.previewDir === 'string' && path.resolve(preview.previewDir) !== resolvedPreviewDir) {
    throw new Error('Preview directory does not match preview.json previewDir.');
  }
  if (typeof preview.artifactsDir !== 'string' || preview.artifactsDir.trim().length === 0) {
    throw new Error('Preview manifest is missing artifactsDir; recreate the preview with edit-preview-file.');
  }
  return path.resolve(preview.artifactsDir);
};

const lineDiff = (beforeLines, afterLines) => {
  const lcs = Array.from({ length: beforeLines.length + 1 }, () =>
    Array.from({ length: afterLines.length + 1 }, () => 0));
  for (let beforeIndex = beforeLines.length - 1; beforeIndex >= 0; beforeIndex -= 1) {
    for (let afterIndex = afterLines.length - 1; afterIndex >= 0; afterIndex -= 1) {
      lcs[beforeIndex][afterIndex] = beforeLines[beforeIndex] === afterLines[afterIndex]
        ? lcs[beforeIndex + 1][afterIndex + 1] + 1
        : Math.max(lcs[beforeIndex + 1][afterIndex], lcs[beforeIndex][afterIndex + 1]);
    }
  }
  const result = [];
  let beforeIndex = 0;
  let afterIndex = 0;
  while (beforeIndex < beforeLines.length && afterIndex < afterLines.length) {
    if (beforeLines[beforeIndex] === afterLines[afterIndex]) {
      result.push({ kind: 'equal', value: beforeLines[beforeIndex] });
      beforeIndex += 1;
      afterIndex += 1;
      continue;
    }
    if (lcs[beforeIndex + 1][afterIndex] >= lcs[beforeIndex][afterIndex + 1]) {
      result.push({ kind: 'remove', value: beforeLines[beforeIndex] });
      beforeIndex += 1;
    } else {
      result.push({ kind: 'add', value: afterLines[afterIndex] });
      afterIndex += 1;
    }
  }
  while (beforeIndex < beforeLines.length) {
    result.push({ kind: 'remove', value: beforeLines[beforeIndex] });
    beforeIndex += 1;
  }
  while (afterIndex < afterLines.length) {
    result.push({ kind: 'add', value: afterLines[afterIndex] });
    afterIndex += 1;
  }
  return result;
};

const renderUnifiedDiff = ({ after, before, fromLabel, toLabel }) => {
  if (before === after) {
    return [`--- ${fromLabel}`, `+++ ${toLabel}`, '@@', ' # No human-readable text changes detected', ''].join('\n');
  }
  const beforeLines = before.length === 0 ? [] : before.split('\n');
  const afterLines = after.length === 0 ? [] : after.split('\n');
  const lines = lineDiff(beforeLines, afterLines).map((line) =>
    `${line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}${line.value}`);
  return [`--- ${fromLabel}`, `+++ ${toLabel}`, '@@', ...lines, ''].join('\n');
};

export const writePreviewBundle = async (input) => {
  const previewDir = path.resolve(input.previewDir);
  const beforeBodyPath = path.join(previewDir, 'before.adf.json');
  const afterBodyPath = path.join(previewDir, 'after.adf.json');
  const validationPath = path.join(previewDir, 'validation.json');
  const diffPath = path.join(previewDir, 'preview.diff');
  const summaryPath = path.join(previewDir, 'summary.md');
  const previewPath = path.join(previewDir, 'preview.json');
  await fs.mkdir(previewDir, { recursive: true });
  const diff = renderUnifiedDiff({
    after: input.afterText,
    before: input.beforeText,
    fromLabel: `${input.page.pageTitle} v${input.page.versionNumber}`,
    toLabel: `${input.page.pageTitle} preview ${input.previewId}`,
  });
  const summary = [
    '# Confluence Edit Preview',
    '',
    `Page: ${input.page.pageTitle}`,
    ...(input.page.pageUrl === undefined ? [] : [`URL: ${input.page.pageUrl}`]),
    `Preview ID: ${input.previewId}`,
    'Status: pending',
    `Base version: ${input.page.versionNumber}`,
    `Edit scope: ${JSON.stringify(input.editScope)}`,
    `Preview directory: ${previewDir}`,
    '',
    'Next actions:',
    `- Show diff: confluence edit-show-diff --preview-dir ${previewDir}`,
    `- Apply preview: confluence edit-apply --preview-dir ${previewDir}`,
    `- Roll back after apply: confluence edit-rollback ${input.page.pageId} --artifacts-dir ${input.artifactsDir} --range last`,
    '',
    'Summary:',
    input.summary,
    '',
  ].join('\n');
  const beforeJson = JSON.parse(input.beforeBody.value);
  const afterJson = JSON.parse(input.afterBody.value);
  await Promise.all([
    fs.writeFile(beforeBodyPath, formatConfluenceNativeJson(beforeJson)),
    fs.writeFile(afterBodyPath, formatConfluenceNativeJson(afterJson)),
    fs.writeFile(validationPath, `${JSON.stringify(input.validation, undefined, 2)}\n`),
    fs.writeFile(diffPath, diff),
    fs.writeFile(summaryPath, summary),
  ]);
  const artifact = {
    schemaVersion: 1,
    kind: 'confluence-preview',
    previewId: input.previewId,
    previewDir,
    artifactsDir: path.resolve(input.artifactsDir),
    pageId: input.page.pageId,
    pageTitle: input.page.pageTitle,
    ...(input.page.pageUrl === undefined ? {} : { pageUrl: input.page.pageUrl }),
    baseVersionNumber: input.page.versionNumber,
    baseBodyHash: input.beforeBodyHash,
    afterBodyHash: input.afterBodyHash,
    editScope: input.editScope,
    summary: input.summary,
    status: 'pending',
    beforeBodyPath,
    afterBodyPath,
    validationPath,
    diffPath,
    summaryPath,
    previewPath,
    createdAt: new Date().toISOString(),
    ...(input.uploadedAttachments === undefined ? {} : { uploadedAttachments: input.uploadedAttachments }),
  };
  await fs.writeFile(previewPath, `${JSON.stringify(artifact, undefined, 2)}\n`);
  return artifact;
};

export const createPreviewId = ({ pageId, summary, versionNumber }) => {
  const hash = hashConfluenceNativeJson({ pageId, summary, versionNumber, at: Date.now() }).slice(0, 12);
  return `preview-${pageId}-${versionNumber}-${hash}`;
};

export const createFileEditId = ({ pageId, scope, versionNumber }) => {
  const hash = hashConfluenceNativeJson({ pageId, scope, versionNumber, at: Date.now() }).slice(0, 12);
  return `file-${pageId}-${versionNumber}-${hash}`;
};

export const createLifecyclePreviewId = ({ operation, pageId }) => {
  const hash = hashConfluenceNativeJson({ operation, pageId, at: Date.now() }).slice(0, 12);
  return `lifecycle-${pageId}-${operation}-${hash}`;
};
