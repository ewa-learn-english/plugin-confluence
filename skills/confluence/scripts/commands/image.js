import fs from 'node:fs/promises';
import path from 'node:path';
import { optionalOption, printJson, requireOption } from '../lib/args.js';
import { createServiceSettings } from '../lib/config.js';
import { createConfluenceService, locatorFromArgument } from '../lib/service.js';

const IMAGE_MEDIA_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

export const uploadImageCommand = async (args, usage) => {
  const service = createConfluenceService(createServiceSettings());
  const locator = locatorFromArgument(service, args, usage);
  const imagePath = path.resolve(requireOption(args, 'image', usage));
  const outputDirectory = path.resolve(
    optionalOption(args, 'output-dir') ?? optionalOption(args, 'run-dir')
    ?? (() => { throw new Error(`Expected --output-dir.\n\n${usage}`); })(),
  );
  const ext = path.extname(imagePath).toLowerCase();
  const mediaType = IMAGE_MEDIA_TYPES[ext];
  if (mediaType === undefined) {
    throw new Error('Unsupported image type. Allowed: PNG, JPG/JPEG, WebP, GIF, SVG.');
  }
  const bytes = await fs.readFile(imagePath);
  const settings = createServiceSettings();
  if (bytes.byteLength > settings.config.maxAttachmentBytes) {
    throw new Error('Image exceeds configured max attachment size.');
  }
  const filename = path.basename(imagePath);
  const upload = await service.uploadPageAttachment({
    locator,
    filename,
    mediaType,
    bytes,
  });
  const uploadId = `upload-${Date.now()}`;
  const uploadDirectory = path.join(outputDirectory, 'confluence', locator.pageId, 'uploads', uploadId);
  await fs.mkdir(uploadDirectory, { recursive: true });
  const artifactPath = path.join(uploadDirectory, 'upload.json');
  await fs.writeFile(artifactPath, `${JSON.stringify({
    schemaVersion: 1,
    kind: 'confluence-image-upload',
    uploadId,
    pageId: locator.pageId,
    filename,
    mediaType,
    attachment: upload.attachment,
    fetchedAt: new Date().toISOString(),
  }, undefined, 2)}\n`);
  printJson({
    status: 'ok',
    action: 'upload-image',
    pageId: locator.pageId,
    uploadId,
    artifactPath,
    attachment: upload.attachment,
  });
};
