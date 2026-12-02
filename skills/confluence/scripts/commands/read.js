import fs from 'node:fs/promises';
import path from 'node:path';
import { isRecord, nativeBodyFromPage, renderConfluenceAdfReadableText } from '../lib/adf.js';
import { optionalOption, optionalPositiveIntegerOption, optionalSpaceKeys, printJson, requireOption } from '../lib/args.js';
import { createServiceSettings } from '../lib/config.js';
import { createConfluenceService, locatorFromArgument } from '../lib/service.js';
import { formatConfluencePageUrl } from '../lib/url.js';

const htmlToReadableText = (html) =>
  html
    .replaceAll(/<br\s*\/?>/giu, '\n')
    .replaceAll(/<\/p>/giu, '\n\n')
    .replaceAll(/<[^<>]*>/gu, '')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll(/\n{3,}/gu, '\n\n')
    .trim();

const renderAdfPageBody = (page) => {
  try {
    const parsed = JSON.parse(page.bodyValue);
    if (!isRecord(parsed) || parsed.type !== 'doc' || !Array.isArray(parsed.content)) {
      return page.bodyValue;
    }
  } catch {
    return page.bodyValue;
  }
  return renderConfluenceAdfReadableText(nativeBodyFromPage(page));
};

const renderPageMarkdown = (page) => [
  `# ${page.title}`,
  '',
  `Page ID: ${page.pageId}`,
  ...(page.spaceKey === undefined ? [] : [`Space: ${page.spaceKey}`]),
  ...(page.sourceUrl === undefined ? [] : [`Source: ${page.sourceUrl}`]),
  ...(page.versionNumber === undefined ? [] : [`Version: ${page.versionNumber}`]),
  '',
  page.bodyFormat === 'atlas_doc_format'
    ? renderAdfPageBody(page)
    : htmlToReadableText(page.bodyValue),
  '',
].join('\n');

const outputDir = (args, usage) => {
  const dir = optionalOption(args, 'output-dir') ?? optionalOption(args, 'run-dir');
  if (dir === undefined) throw new Error(`Expected --output-dir.\n\n${usage}`);
  return path.resolve(dir);
};

const writePageArtifacts = async ({ locator, page, outputDirectory }) => {
  const pageDirectory = path.join(outputDirectory, 'confluence', page.pageId);
  const bodyArtifactPath = path.join(pageDirectory, 'page.md');
  const rawArtifactPath = path.join(pageDirectory, 'page.json');
  const attachmentsIndexPath = path.join(pageDirectory, 'attachments.json');
  await fs.mkdir(pageDirectory, { recursive: true });
  await fs.writeFile(bodyArtifactPath, renderPageMarkdown(page));
  await fs.writeFile(attachmentsIndexPath, '[]\n');
  const pageUrl = page.sourceUrl ?? locator.url;
  if (pageUrl === undefined) {
    throw new Error('Confluence page URL metadata is required for the retained page artifact.');
  }
  const artifact = {
    schemaVersion: 1,
    kind: 'confluence-page',
    ...(locator.url === undefined ? {} : { sourceUrl: locator.url }),
    url: pageUrl,
    pageId: page.pageId,
    ...(page.spaceKey === undefined ? {} : { spaceKey: page.spaceKey }),
    title: page.title,
    status: page.status,
    ...(page.versionNumber === undefined ? {} : { versionNumber: page.versionNumber }),
    ...(page.versionCreatedAt === undefined ? {} : { versionCreatedAt: page.versionCreatedAt }),
    bodyFormat: page.bodyFormat,
    bodyArtifactPath,
    rawArtifactPath,
    attachmentsIndexPath,
    fetchedAt: new Date().toISOString(),
    warnings: [],
    raw: page.raw,
  };
  await fs.writeFile(rawArtifactPath, `${JSON.stringify(artifact, undefined, 2)}\n`);
  return artifact;
};

const loadService = (args) => createConfluenceService(createServiceSettings());

export const readUrlCommand = async (args, usage) => {
  const service = loadService(args);
  const targetUrl = args.positionals[0]?.trim();
  if (targetUrl === undefined || targetUrl.length === 0) {
    throw new Error(`Expected URL.\n\n${usage}`);
  }
  const locator = service.parsePageUrl(targetUrl);
  const page = await service.readPage({ locator, bodyFormat: 'atlas_doc_format', includeVersions: true });
  const artifact = await writePageArtifacts({
    locator,
    page,
    outputDirectory: outputDir(args, usage),
  });
  printJson({ status: 'ok', action: 'read-url', pageId: page.pageId, title: page.title, url: artifact.url, artifact });
};

export const readPageCommand = async (args, usage) => {
  const service = loadService(args);
  const locator = locatorFromArgument(service, args, usage);
  const page = await service.readPage({ locator, bodyFormat: 'atlas_doc_format', includeVersions: true });
  const artifact = await writePageArtifacts({
    locator,
    page,
    outputDirectory: outputDir(args, usage),
  });
  printJson({ status: 'ok', action: 'read-page', pageId: page.pageId, title: page.title, url: artifact.url, artifact });
};

export const searchCommand = async (args, usage) => {
  const service = loadService(args);
  const query = requireOption(args, 'query', usage);
  const spaceKeys = optionalSpaceKeys(args);
  const limit = optionalPositiveIntegerOption(args, 'limit', usage);
  const results = await service.searchPages({ query, spaceKeys, limit });
  const ambiguous = results.length > 1;
  const outputDirectory = optionalOption(args, 'output-dir') ?? optionalOption(args, 'run-dir');
  let artifactPath;
  if (outputDirectory !== undefined) {
    const searchDirectory = path.join(path.resolve(outputDirectory), 'confluence');
    await fs.mkdir(searchDirectory, { recursive: true });
    artifactPath = path.join(searchDirectory, 'search.json');
    await fs.writeFile(artifactPath, `${JSON.stringify({
      schemaVersion: 1,
      kind: 'confluence-search',
      query,
      ...(spaceKeys === undefined ? {} : { spaceKeys }),
      ...(limit === undefined ? {} : { limit }),
      ambiguous,
      results,
      fetchedAt: new Date().toISOString(),
      warnings: ambiguous ? ['Multiple plausible search results remain; read the selected page before answering from contents.'] : [],
    }, undefined, 2)}\n`);
  }
  printJson({
    status: 'ok',
    action: 'search',
    query,
    ambiguous,
    count: results.length,
    results,
    ...(artifactPath === undefined ? {} : { artifactPath }),
  });
};

export const readPageTreeCommand = async (args, usage) => {
  const service = loadService(args);
  const locator = locatorFromArgument(service, args, usage);
  const tree = await service.readPageTree({
    locator,
    ancestorsLimit: optionalPositiveIntegerOption(args, 'ancestors-limit', usage),
    childrenLimit: optionalPositiveIntegerOption(args, 'children-limit', usage),
    nearbyLimit: optionalPositiveIntegerOption(args, 'nearby-limit', usage),
  });
  const outputDirectory = optionalOption(args, 'output-dir') ?? optionalOption(args, 'run-dir');
  let artifactPath;
  let summaryPath;
  if (outputDirectory !== undefined) {
    const pageDirectory = path.join(path.resolve(outputDirectory), 'confluence', locator.pageId);
    await fs.mkdir(pageDirectory, { recursive: true });
    artifactPath = path.join(pageDirectory, 'tree.json');
    summaryPath = path.join(pageDirectory, 'tree.md');
    const summary = [
      `# ${tree.page.title}`,
      '',
      '## Ancestors',
      ...tree.ancestors.map((node) => `- ${node.title} (${node.pageId})`),
      '',
      '## Parent',
      tree.parent === undefined ? '_none_' : `${tree.parent.title} (${tree.parent.pageId})`,
      '',
      '## Children',
      ...tree.children.map((node) => `- ${node.title} (${node.pageId})`),
      '',
      '## Nearby siblings',
      ...tree.nearby.map((node) => `- ${node.title} (${node.pageId})`),
      '',
    ].join('\n');
    await fs.writeFile(artifactPath, `${JSON.stringify({
      schemaVersion: 1,
      kind: 'confluence-page-tree',
      page: tree.page,
      ancestors: tree.ancestors,
      ...(tree.parent === undefined ? {} : { parent: tree.parent }),
      children: tree.children,
      nearby: tree.nearby,
      fetchedAt: new Date().toISOString(),
      warnings: [],
      raw: tree.raw,
    }, undefined, 2)}\n`);
    await fs.writeFile(summaryPath, summary);
  }
  printJson({
    status: 'ok',
    action: 'tree',
    pageId: locator.pageId,
    pageTitle: tree.page.title,
    pageUrl: tree.page.url,
    ancestorCount: tree.ancestors.length,
    childCount: tree.children.length,
    nearbyCount: tree.nearby.length,
    ...(artifactPath === undefined ? {} : { artifactPath, summaryPath }),
  });
};

export const readHistoryCommand = async (args, usage) => {
  const service = loadService(args);
  const locator = locatorFromArgument(service, args, usage);
  const history = await service.readPageHistory({
    locator,
    limit: optionalPositiveIntegerOption(args, 'limit', usage),
    detailVersionNumber: optionalPositiveIntegerOption(args, 'version', usage),
  });
  const outputDirectory = outputDir(args, usage);
  const historyDirectory = path.join(outputDirectory, 'confluence', locator.pageId);
  await fs.mkdir(historyDirectory, { recursive: true });
  const artifactPath = path.join(historyDirectory, 'history.json');
  await fs.writeFile(artifactPath, `${JSON.stringify({
    schemaVersion: 1,
    kind: 'confluence-page-history',
    pageId: locator.pageId,
    versions: history.versions,
    ...(history.detail === undefined ? {} : { detail: history.detail }),
    fetchedAt: new Date().toISOString(),
    raw: history.raw,
  }, undefined, 2)}\n`);
  printJson({ status: 'ok', action: 'history', pageId: locator.pageId, versionCount: history.versions.length, artifactPath });
};

export const buildTextBody = (text, format = 'storage') => ({
  representation: format,
  value: format === 'storage' ? `<p>${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</p>` : text,
});

export { formatConfluencePageUrl };
