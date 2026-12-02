import fs from 'node:fs/promises';
import path from 'node:path';
import {
  optionalOption,
  optionalPositiveIntegerOption,
  printJson,
  requireOption,
} from '../lib/args.js';
import { createServiceSettings } from '../lib/config.js';
import { createConfluenceService, locatorFromArgument } from '../lib/service.js';
import { buildTextBody } from './read.js';

const outputDir = (args, usage) => {
  const dir = optionalOption(args, 'output-dir') ?? optionalOption(args, 'run-dir');
  if (dir === undefined) throw new Error(`Expected --output-dir.\n\n${usage}`);
  return path.resolve(dir);
};

const readBodyText = async (args, usage) => {
  const bodyFile = optionalOption(args, 'body-file');
  const bodyText = optionalOption(args, 'body-text');
  if (bodyFile !== undefined) return await fs.readFile(bodyFile, 'utf8');
  if (bodyText !== undefined) return bodyText;
  throw new Error('Expected --body-text or --body-file.\n\n' + usage);
};

const bodyFormat = (args) => optionalOption(args, 'body-format') ?? 'storage';

export const readCommentsCommand = async (args, usage) => {
  const service = createConfluenceService(createServiceSettings());
  const locator = locatorFromArgument(service, args, usage);
  const directory = path.join(outputDir(args, usage), 'confluence', locator.pageId);
  const comments = await service.readPageComments({
    locator,
    bodyFormat: bodyFormat(args),
    limit: optionalPositiveIntegerOption(args, 'limit', usage),
  });
  await fs.mkdir(directory, { recursive: true });
  const artifactPath = path.join(directory, 'comments.json');
  const summaryPath = path.join(directory, 'comments.md');
  const summary = [
    `# Comments for page ${locator.pageId}`,
    '',
    ...comments.comments.map((comment) =>
      `- [${comment.kind}] ${comment.commentId}${comment.bodyValue === undefined ? '' : `: ${comment.bodyValue}`}`),
    '',
  ].join('\n');
  await fs.writeFile(artifactPath, `${JSON.stringify({
    schemaVersion: 1,
    kind: 'confluence-comments',
    pageId: locator.pageId,
    comments: comments.comments,
    fetchedAt: new Date().toISOString(),
  }, undefined, 2)}\n`);
  await fs.writeFile(summaryPath, summary);
  printJson({
    status: 'ok',
    action: 'comments',
    pageId: locator.pageId,
    count: comments.comments.length,
    artifactPath,
    summaryPath,
  });
};

export const createFooterCommentCommand = async (args, usage) => {
  const service = createConfluenceService(createServiceSettings());
  const locator = locatorFromArgument(service, args, usage);
  const text = await readBodyText(args, usage);
  const format = bodyFormat(args);
  const outputDirectory = outputDir(args, usage);
  const operationsRoot = path.join(outputDirectory, 'confluence', locator.pageId, 'comment-operations');
  await fs.mkdir(operationsRoot, { recursive: true });
  const comment = await service.createFooterComment({
    locator,
    body: buildTextBody(text, format),
  });
  const operationId = `comment-${Date.now()}`;
  const operationDirectory = path.join(operationsRoot, operationId);
  await fs.mkdir(operationDirectory, { recursive: true });
  const artifactPath = path.join(operationDirectory, 'operation.json');
  await fs.writeFile(artifactPath, `${JSON.stringify({
    schemaVersion: 1,
    kind: 'confluence-comment-operation',
    operation: 'create',
    pageId: locator.pageId,
    comment,
    fetchedAt: new Date().toISOString(),
  }, undefined, 2)}\n`);
  printJson({ status: 'ok', action: 'comment-create', pageId: locator.pageId, commentId: comment.commentId, artifactPath });
};

export const replyToFooterCommentCommand = async (args, usage) => {
  const service = createConfluenceService(createServiceSettings());
  const locator = locatorFromArgument(service, args, usage);
  const parentCommentId = requireOption(args, 'parent-comment-id', usage);
  const commentsArtifactPath = requireOption(args, 'comments-artifact', usage);
  const commentsArtifact = JSON.parse(await fs.readFile(commentsArtifactPath, 'utf8'));
  const parent = commentsArtifact.comments?.find((entry) => entry.commentId === parentCommentId);
  if (parent === undefined) {
    throw new Error(`Parent comment ${JSON.stringify(parentCommentId)} was not found in the comments artifact.`);
  }
  const text = await readBodyText(args, usage);
  const comment = await service.replyToFooterComment({
    locator,
    parentCommentId,
    body: buildTextBody(text, bodyFormat(args)),
  });
  printJson({ status: 'ok', action: 'comment-reply', pageId: locator.pageId, commentId: comment.commentId, parentCommentId });
};

export const resolveCommentCommand = async (args, usage) => {
  const service = createConfluenceService(createServiceSettings());
  const locator = locatorFromArgument(service, args, usage);
  const kind = requireOption(args, 'kind', usage);
  const commentId = requireOption(args, 'comment-id', usage);
  const expectedVersion = Number.parseInt(requireOption(args, 'expected-current-version', usage), 10);
  const commentsArtifactPath = requireOption(args, 'comments-artifact', usage);
  const commentsArtifact = JSON.parse(await fs.readFile(commentsArtifactPath, 'utf8'));
  const target = commentsArtifact.comments?.find((entry) => entry.commentId === commentId);
  if (target === undefined) {
    throw new Error(`Comment ${JSON.stringify(commentId)} was not found in the comments artifact.`);
  }
  const comment = await service.resolveComment({
    locator,
    kind,
    commentId,
    expectedCurrentVersionNumber: expectedVersion,
    bodyFormat: bodyFormat(args),
    message: optionalOption(args, 'message'),
  });
  printJson({ status: 'ok', action: 'comment-resolve', pageId: locator.pageId, commentId: comment.commentId, kind });
};
