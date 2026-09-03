import { formatConfluencePageUrl } from './url.js';

const isRecord = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requireRecord = (value, label) => {
  if (!isRecord(value)) throw new TypeError(`Expected Confluence ${label} to be an object.`);
  return value;
};

const requireString = (value, label) => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`Expected Confluence ${label} to be a non-empty string.`);
  }
  return value;
};

const optionalString = (value) =>
  typeof value === 'string' && value.trim().length > 0 ? value : undefined;

const optionalBodyString = (value) => (typeof value === 'string' ? value : undefined);

const optionalNumber = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const normalizedVersionMetadata = (version) => ({
  ...(optionalNumber(version?.number) === undefined ? {} : { versionNumber: optionalNumber(version.number) }),
  ...(optionalString(version?.createdAt) === undefined ? {} : { versionCreatedAt: optionalString(version.createdAt) }),
  ...(optionalString(version?.message) === undefined ? {} : { versionMessage: optionalString(version.message) }),
  ...(optionalString(version?.authorId) === undefined ? {} : { versionAuthorId: optionalString(version.authorId) }),
});

const pageBodyValue = (page, bodyFormat) => {
  const body = requireRecord(page.body, 'page body');
  const formatBody = requireRecord(body[bodyFormat], `page body.${bodyFormat}`);
  return optionalBodyString(formatBody.value);
};

const requirePageBodyValue = (page, bodyFormat) =>
  pageBodyValue(page, bodyFormat) ?? requireString(undefined, `page body.${bodyFormat}.value`);

export const normalizeConfluencePageReadResult = (payload, input) => {
  const page = requireRecord(payload, 'page response');
  const links = isRecord(page._links) ? page._links : undefined;
  const version = isRecord(page.version) ? page.version : undefined;
  const pageId = requireString(page.id ?? input.locator.pageId, 'page id');
  const spaceKey = input.locator.spaceKey ?? optionalString(page.spaceKey);
  const title = requireString(page.title, 'page title');
  const sourceUrl = formatConfluencePageUrl(input.settings, {
    pageId,
    spaceKey,
    webUi: optionalString(links?.webui),
  });
  return {
    pageId,
    ...(spaceKey === undefined ? {} : { spaceKey }),
    ...(optionalString(page.spaceId) === undefined ? {} : { spaceId: optionalString(page.spaceId) }),
    title,
    sourceUrl,
    status: requireString(page.status, 'page status'),
    ...(optionalString(page.parentId) === undefined ? {} : { parentId: optionalString(page.parentId) }),
    ...(optionalString(page.ownerId) === undefined ? {} : { ownerId: optionalString(page.ownerId) }),
    ...normalizedVersionMetadata(version),
    bodyFormat: input.bodyFormat,
    bodyValue: requirePageBodyValue(page, input.bodyFormat),
    raw: payload,
  };
};

export const normalizeConfluencePageUpdateResult = (payload, bodyFormat) => {
  const page = requireRecord(payload, 'page update response');
  const version = isRecord(page.version) ? page.version : undefined;
  const pageId = requireString(page.id, 'page id');
  const bodyValue = bodyFormat === undefined || !isRecord(page.body?.[bodyFormat])
    ? undefined
    : optionalBodyString(page.body[bodyFormat].value);
  return {
    pageId,
    title: requireString(page.title, 'page title'),
    status: requireString(page.status, 'page status'),
    ...(optionalString(page.spaceKey) === undefined ? {} : { spaceKey: optionalString(page.spaceKey) }),
    ...(optionalString(page.spaceId) === undefined ? {} : { spaceId: optionalString(page.spaceId) }),
    ...(optionalString(page.parentId) === undefined ? {} : { parentId: optionalString(page.parentId) }),
    ...(optionalString(page.ownerId) === undefined ? {} : { ownerId: optionalString(page.ownerId) }),
    ...normalizedVersionMetadata(version),
    ...(bodyValue === undefined ? {} : {
      bodyFormat,
      bodyValue,
    }),
    raw: payload,
  };
};

export const normalizeConfluenceSearchResults = (payload, settings) => {
  const response = requireRecord(payload, 'search response');
  if (!Array.isArray(response.results)) {
    throw new TypeError('Expected Confluence search results to be an array.');
  }
  return response.results.map((item) => {
    const result = requireRecord(item, 'search result');
    const content = isRecord(result.content) ? result.content : undefined;
    const links = isRecord(content?._links)
      ? content._links
      : isRecord(result._links) ? result._links : undefined;
    const pageId = requireString(content?.id ?? result.id, 'search result page id');
    const spaceKey = optionalString(content?.spaceKey ?? result.spaceKey);
    const title = requireString(content?.title ?? result.title, 'search result title');
    return {
      pageId,
      ...(spaceKey === undefined ? {} : { spaceKey }),
      title,
      url: formatConfluencePageUrl(settings, {
        pageId,
        spaceKey,
        webUi: optionalString(links?.webui),
      }),
      ...(optionalString(result.excerpt) === undefined ? {} : { excerpt: optionalString(result.excerpt) }),
      ...(optionalString(result.lastModified) === undefined ? {} : { lastModified: optionalString(result.lastModified) }),
    };
  });
};

export const normalizeConfluenceAttachments = (payload, pageId) => {
  const response = requireRecord(payload, 'attachments response');
  if (!Array.isArray(response.results)) return [];
  return response.results.map((item) => {
    const attachment = requireRecord(item, 'attachment');
    const links = isRecord(attachment._links) ? attachment._links : undefined;
    return {
      attachmentId: requireString(attachment.id, 'attachment id'),
      pageId,
      title: requireString(attachment.title ?? attachment.fileName, 'attachment title'),
      ...(optionalString(attachment.fileId) === undefined ? {} : { fileId: optionalString(attachment.fileId) }),
      ...(optionalString(attachment.mediaType) === undefined ? {} : { mediaType: optionalString(attachment.mediaType) }),
      ...(optionalNumber(attachment.fileSize ?? attachment.byteSize) === undefined
        ? {}
        : { byteSize: optionalNumber(attachment.fileSize ?? attachment.byteSize) }),
      ...(optionalString(links?.download) === undefined ? {} : { downloadUrl: optionalString(links.download) }),
      ...(optionalString(links?.webui) === undefined ? {} : { webUrl: optionalString(links.webui) }),
      ...(optionalNumber(attachment.version?.number) === undefined
        ? {}
        : { versionNumber: optionalNumber(attachment.version.number) }),
      ...(optionalString(attachment.createdAt) === undefined ? {} : { createdAt: optionalString(attachment.createdAt) }),
    };
  });
};

export const normalizeConfluenceCommentItem = (item, input) => {
  const comment = requireRecord(item, 'comment');
  const version = isRecord(comment.version) ? comment.version : undefined;
  const links = isRecord(comment._links) ? comment._links : undefined;
  const bodyFormat = input.bodyFormat;
  const bodyValue = pageBodyValue(comment, bodyFormat);
  return {
    commentId: requireString(comment.id, 'comment id'),
    kind: input.kind,
    pageId: input.pageId,
    ...(optionalString(comment.parentId) === undefined ? {} : { parentCommentId: optionalString(comment.parentId) }),
    ...(optionalString(comment.status) === undefined ? {} : { status: optionalString(comment.status) }),
    ...(optionalString(comment.title) === undefined ? {} : { title: optionalString(comment.title) }),
    ...normalizedVersionMetadata(version),
    ...(typeof comment.resolved === 'boolean' ? { resolved: comment.resolved } : {}),
    bodyFormat,
    ...(bodyValue === undefined ? {} : { bodyValue }),
    ...(optionalString(links?.webui) === undefined ? {} : { webUrl: optionalString(links.webui) }),
    raw: item,
  };
};

export const normalizeConfluencePageComments = ({ bodyFormat, footerPayload, inlinePayload, pageId }) => {
  const footerResults = isRecord(footerPayload) && Array.isArray(footerPayload.results) ? footerPayload.results : [];
  const inlineResults = isRecord(inlinePayload) && Array.isArray(inlinePayload.results) ? inlinePayload.results : [];
  const footerNextCursor = isRecord(footerPayload?._links) ? optionalString(footerPayload._links.next) : undefined;
  const inlineNextCursor = isRecord(inlinePayload?._links) ? optionalString(inlinePayload._links.next) : undefined;
  return {
    pageId,
    comments: [
      ...footerResults.map((item) => normalizeConfluenceCommentItem(item, { bodyFormat, kind: 'footer', pageId })),
      ...inlineResults.map((item) => normalizeConfluenceCommentItem(item, { bodyFormat, kind: 'inline', pageId })),
    ],
    ...(footerNextCursor === undefined ? {} : { footerNextCursor }),
    ...(inlineNextCursor === undefined ? {} : { inlineNextCursor }),
    raw: { footer: footerPayload, inline: inlinePayload },
  };
};

export const normalizeConfluencePageHistory = ({ bodyFormat, detailPayload, pageId, versionsPayload }) => {
  const versionsResponse = requireRecord(versionsPayload, 'page history versions');
  if (!Array.isArray(versionsResponse.results)) {
    throw new TypeError('Expected Confluence page history results to be an array.');
  }
  const versions = versionsResponse.results.map((item) => {
    const version = requireRecord(item, 'page version');
    const versionNumber = optionalNumber(version.number);
    if (versionNumber === undefined) {
      throw new TypeError('Expected Confluence page version number to be a number.');
    }
    return {
      versionNumber,
      ...(optionalString(version.createdAt) === undefined ? {} : { createdAt: optionalString(version.createdAt) }),
      ...(optionalString(version.message) === undefined ? {} : { message: optionalString(version.message) }),
      ...(typeof version.minorEdit === 'boolean' ? { minorEdit: version.minorEdit } : {}),
      ...(optionalString(version.authorId) === undefined ? {} : { authorId: optionalString(version.authorId) }),
      raw: item,
    };
  });
  return {
    pageId,
    versions,
    ...(detailPayload === undefined ? {} : {
      detail: {
        versionNumber: Number(requireRecord(detailPayload, 'version detail').number),
        raw: detailPayload,
      },
    }),
    raw: { versions: versionsPayload, ...(detailPayload === undefined ? {} : { detail: detailPayload }) },
  };
};

export const normalizePageTreeNode = (settings, item) => {
  const page = requireRecord(item, 'page tree node');
  const links = isRecord(page._links) ? page._links : undefined;
  const pageId = requireString(page.id, 'page tree node id');
  const spaceKey = optionalString(page.spaceKey);
  const title = requireString(page.title, 'page tree node title');
  return {
    pageId,
    ...(spaceKey === undefined ? {} : { spaceKey }),
    title,
    url: formatConfluencePageUrl(settings, {
      pageId,
      spaceKey,
      webUi: optionalString(links?.webui),
    }),
    ...(optionalString(page.status) === undefined ? {} : { status: optionalString(page.status) }),
    ...(optionalNumber(page.position) === undefined ? {} : { position: optionalNumber(page.position) }),
  };
};

export const normalizePagedTreeNodes = (settings, payload) => {
  const response = requireRecord(payload, 'page tree paged response');
  const results = Array.isArray(response.results) ? response.results : [];
  const links = isRecord(response._links) ? response._links : undefined;
  let nextCursor;
  const next = optionalString(links?.next);
  if (next !== undefined) {
    try {
      const url = new URL(next, 'https://example.invalid');
      nextCursor = optionalString(url.searchParams.get('cursor') ?? undefined);
    } catch {
      nextCursor = undefined;
    }
  }
  return {
    nodes: results.map((item) => normalizePageTreeNode(settings, item)),
    ...(nextCursor === undefined ? {} : { nextCursor }),
    rawPages: results,
  };
};
