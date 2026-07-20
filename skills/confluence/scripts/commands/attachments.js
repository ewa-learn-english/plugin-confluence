import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { optionalOption, printJson } from '../lib/args.js';
import { createServiceSettings } from '../lib/config.js';
import { createConfluenceService, locatorFromArgument } from '../lib/service.js';

const hashBytesSha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export const attachmentsCommand = async (args, usage) => {
  const settings = createServiceSettings();
  const service = createConfluenceService(settings);
  const locator = locatorFromArgument(service, args, usage);
  const outputDirectory = path.resolve(
    optionalOption(args, 'output-dir') ?? optionalOption(args, 'run-dir')
    ?? (() => { throw new Error(`Expected --output-dir.\n\n${usage}`); })(),
  );
  const attachments = await service.listPageAttachments(locator);
  const downloadDirectory = path.join(outputDirectory, 'confluence', locator.pageId, 'attachments');
  await fs.mkdir(downloadDirectory, { recursive: true });
  const artifacts = [];
  for (const attachment of attachments) {
    const skipReason = attachment.byteSize !== undefined
      && attachment.byteSize > settings.config.maxAttachmentBytes
      ? 'exceeds_max_attachment_bytes'
      : undefined;
    if (skipReason !== undefined || attachment.downloadUrl === undefined) {
      artifacts.push({
        schemaVersion: 1,
        kind: 'confluence-attachment',
        attachmentId: attachment.attachmentId,
        pageId: locator.pageId,
        title: attachment.title,
        status: 'skipped',
        reason: skipReason ?? 'missing_download_url',
        fetchedAt: new Date().toISOString(),
      });
      continue;
    }
    try {
      const content = await service.downloadAttachment({
        attachmentId: attachment.attachmentId,
        downloadUrl: attachment.downloadUrl,
      });
      const filename = path.basename(attachment.title).replaceAll(/[^A-Za-z0-9._-]+/gu, '_') || `${attachment.attachmentId}.bin`;
      const localPath = path.join(downloadDirectory, filename);
      await fs.writeFile(localPath, content.bytes);
      artifacts.push({
        schemaVersion: 1,
        kind: 'confluence-attachment',
        attachmentId: attachment.attachmentId,
        pageId: locator.pageId,
        title: attachment.title,
        mediaType: attachment.mediaType ?? content.contentType,
        byteSize: content.bytes.byteLength,
        downloadUrl: attachment.downloadUrl,
        localPath,
        sha256: hashBytesSha256(content.bytes),
        status: 'downloaded',
        fetchedAt: new Date().toISOString(),
      });
    } catch (error) {
      artifacts.push({
        schemaVersion: 1,
        kind: 'confluence-attachment',
        attachmentId: attachment.attachmentId,
        pageId: locator.pageId,
        title: attachment.title,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
        fetchedAt: new Date().toISOString(),
      });
    }
  }
  const indexPath = path.join(outputDirectory, 'confluence', locator.pageId, 'attachments.json');
  await fs.mkdir(path.dirname(indexPath), { recursive: true });
  await fs.writeFile(indexPath, `${JSON.stringify(artifacts, undefined, 2)}\n`);
  printJson({
    status: 'ok',
    action: 'attachments',
    pageId: locator.pageId,
    count: attachments.length,
    downloaded: artifacts.filter((entry) => entry.status === 'downloaded').length,
    indexPath,
    artifacts,
  });
};
