import {
  confluenceNativeBodiesEquivalent,
  nativeBodyFromPage,
} from './adf.js';
import {
  confluenceFetchBytesFromDownloadUrl,
  confluenceFetchJson,
  confluenceFetchMultipartJson,
} from './api.js';
import {
  normalizeConfluenceAttachments,
  normalizeConfluenceCommentItem,
  normalizeConfluencePageComments,
  normalizeConfluencePageHistory,
  normalizeConfluencePageReadResult,
  normalizeConfluencePageUpdateResult,
  normalizeConfluenceSearchResults,
  normalizePageTreeNode,
  normalizePagedTreeNodes,
} from './normalize.js';
import { formatConfluencePageUrl, parseConfluencePageUrl } from './url.js';

const quoteCql = (value) => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

const resolvedLocator = (settings, locator) =>
  locator.url === undefined ? locator : parseConfluencePageUrl(settings.config, locator.url);

const buildSearchCql = (request) => {
  const spaceClause = request.spaceKeys === undefined || request.spaceKeys.length === 0
    ? 'type = page'
    : request.spaceKeys.length === 1
      ? `space = ${quoteCql(request.spaceKeys[0])} AND type = page`
      : `space in (${request.spaceKeys.map((spaceKey) => quoteCql(spaceKey)).join(', ')}) AND type = page`;
  return `${spaceClause} AND text ~ ${quoteCql(request.query)}`;
};

const resolveLimit = (requested, configuredMax, fallback = configuredMax) => {
  const limit = requested ?? fallback;
  return Math.max(1, Math.min(configuredMax, Math.trunc(limit)));
};

const fetchPagedTree = async (settings, path, query) => {
  const nodes = [];
  let cursor = query.cursor;
  let nextCursor;
  for (let page = 0; page < 5; page += 1) {
    const payload = await confluenceFetchJson(settings, {
      method: 'GET',
      api: 'v2',
      path,
      query: { ...query, cursor, limit: query.limit ?? 25 },
    });
    const pageResult = normalizePagedTreeNodes(settings.config, payload);
    nodes.push(...pageResult.nodes);
    nextCursor = pageResult.nextCursor;
    if (nextCursor === undefined) break;
    cursor = nextCursor;
  }
  return { nodes, nextCursor };
};

const assertIdentifier = (value, label) => {
  const normalized = String(value).trim();
  if (normalized.length === 0) {
    throw new Error(`Confluence ${label} is required.`);
  }
  return normalized;
};

const labelQueryName = (label) =>
  label.prefix === undefined ? label.name : `${label.prefix}:${label.name}`;

const assertCurrentPage = (page) => {
  if (page.status !== 'current') {
    throw new Error(`Confluence lifecycle writes support current pages only; received status ${JSON.stringify(page.status)}.`);
  }
};

const bodiesUnchangedOnReadback = (expectedBody, readback) => {
  if (readback.bodyValue === expectedBody.value) return true;
  if (expectedBody.representation === 'atlas_doc_format' && readback.bodyFormat === 'atlas_doc_format') {
    return confluenceNativeBodiesEquivalent(expectedBody, nativeBodyFromPage(readback)).equivalent;
  }
  return false;
};

const readCommentForMutation = async (settings, { bodyFormat, commentId, kind, pageId }) => {
  const payload = await confluenceFetchJson(settings, {
    method: 'GET',
    api: 'v2',
    path: `/${kind}-comments/${encodeURIComponent(commentId)}`,
    query: { 'body-format': bodyFormat },
  });
  const comment = normalizeConfluenceCommentItem(payload, { bodyFormat, kind, pageId });
  if (comment.commentId !== commentId) {
    throw new TypeError(`Expected Confluence ${kind} comment id ${JSON.stringify(commentId)} but received ${JSON.stringify(comment.commentId)}.`);
  }
  return comment;
};

const updatePageBodyPayload = ({
  body,
  expectedCurrentVersionNumber,
  message,
  minorEdit,
  ownerId,
  page,
  title,
}) => ({
  id: page.pageId,
  status: page.status,
  title,
  body: {
    representation: body.representation,
    value: body.value,
  },
  ...(ownerId === undefined ? {} : { ownerId }),
  version: {
    number: expectedCurrentVersionNumber + 1,
    ...(message === undefined ? {} : { message }),
    ...(minorEdit === undefined ? {} : { minorEdit }),
  },
});

export const createConfluenceService = (settings) => ({
  parsePageUrl: (url) => parseConfluencePageUrl(settings.config, url),
  readPage: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const bodyFormat = request.bodyFormat ?? 'atlas_doc_format';
    const payload = await confluenceFetchJson(settings, {
      method: 'GET',
      api: 'v2',
      path: `/pages/${encodeURIComponent(locator.pageId)}`,
      query: {
        'body-format': bodyFormat,
        ...(request.versionNumber === undefined ? {} : { version: request.versionNumber }),
        ...(request.includeVersions === undefined ? {} : { 'include-versions': request.includeVersions }),
      },
    });
    return normalizeConfluencePageReadResult(payload, { bodyFormat, locator, settings: settings.config });
  },
  readPageTree: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const ancestorsLimit = resolveLimit(request.ancestorsLimit, 25, 10);
    const childrenLimit = resolveLimit(request.childrenLimit, 25, 10);
    const nearbyLimit = resolveLimit(request.nearbyLimit, 25, 10);
    const pagePath = `/pages/${encodeURIComponent(locator.pageId)}`;
    const [pagePayload, ancestorsPayload, childrenPayload] = await Promise.all([
      confluenceFetchJson(settings, { method: 'GET', api: 'v2', path: pagePath }),
      confluenceFetchJson(settings, {
        method: 'GET',
        api: 'v2',
        path: `${pagePath}/ancestors`,
        query: { limit: ancestorsLimit },
      }),
      fetchPagedTree(settings, `${pagePath}/children`, { limit: childrenLimit, cursor: request.childrenCursor }),
    ]);
    const page = normalizePageTreeNode(settings.config, pagePayload);
    const ancestors = (Array.isArray(ancestorsPayload?.results) ? ancestorsPayload.results : [])
      .map((item) => normalizePageTreeNode(settings.config, item));
    const parent = ancestors.at(-1);
    let nearby = [];
    let nearbyNextCursor;
    if (parent !== undefined) {
      const siblings = await fetchPagedTree(settings, `/pages/${encodeURIComponent(parent.pageId)}/children`, {
        limit: nearbyLimit,
        cursor: request.nearbyCursor,
      });
      nearby = siblings.nodes.filter((node) => node.pageId !== locator.pageId);
      nearbyNextCursor = siblings.nextCursor;
    }
    return {
      page,
      ancestors,
      ...(parent === undefined ? {} : { parent }),
      children: childrenPayload.nodes,
      nearby,
      ...(childrenPayload.nextCursor === undefined ? {} : { childrenNextCursor: childrenPayload.nextCursor }),
      ...(nearbyNextCursor === undefined ? {} : { nearbyNextCursor }),
      raw: { page: pagePayload, ancestors: ancestorsPayload, children: childrenPayload.rawPages, nearby: nearby },
    };
  },
  readPageComments: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const bodyFormat = request.bodyFormat ?? 'storage';
    const limit = resolveLimit(request.limit, settings.config.maxSearchResults);
    const query = {
      'body-format': bodyFormat,
      ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
      limit,
    };
    const [footerPayload, inlinePayload] = await Promise.all([
      confluenceFetchJson(settings, {
        method: 'GET',
        api: 'v2',
        path: `/pages/${encodeURIComponent(locator.pageId)}/footer-comments`,
        query,
      }),
      confluenceFetchJson(settings, {
        method: 'GET',
        api: 'v2',
        path: `/pages/${encodeURIComponent(locator.pageId)}/inline-comments`,
        query,
      }),
    ]);
    return normalizeConfluencePageComments({ bodyFormat, footerPayload, inlinePayload, pageId: locator.pageId });
  },
  readPageHistory: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const limit = resolveLimit(request.limit, settings.config.maxSearchResults);
    const versionsPayload = await confluenceFetchJson(settings, {
      method: 'GET',
      api: 'v2',
      path: `/pages/${encodeURIComponent(locator.pageId)}/versions`,
      query: {
        limit,
        ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
        ...(request.sort === undefined ? {} : { sort: request.sort }),
      },
    });
    const detailPayload = request.detailVersionNumber === undefined
      ? undefined
      : await confluenceFetchJson(settings, {
        method: 'GET',
        api: 'v2',
        path: `/pages/${encodeURIComponent(locator.pageId)}/versions/${request.detailVersionNumber}`,
      });
    return normalizeConfluencePageHistory({
      bodyFormat: request.bodyFormat ?? 'storage',
      detailPayload,
      pageId: locator.pageId,
      versionsPayload,
    });
  },
  searchPages: async (request) => {
    const limit = resolveLimit(request.limit, settings.config.maxSearchResults);
    const payload = await confluenceFetchJson(settings, {
      method: 'GET',
      api: 'rest',
      path: '/content/search',
      query: {
        cql: buildSearchCql(request),
        limit,
      },
    });
    return normalizeConfluenceSearchResults(payload, settings.config);
  },
  listPageAttachments: async (locatorInput) => {
    const locator = resolvedLocator(settings, locatorInput);
    const payload = await confluenceFetchJson(settings, {
      method: 'GET',
      api: 'v2',
      path: `/pages/${encodeURIComponent(locator.pageId)}/attachments`,
    });
    return normalizeConfluenceAttachments(payload, locator.pageId);
  },
  downloadAttachment: async (request) => {
    const content = await confluenceFetchBytesFromDownloadUrl(settings, { url: request.downloadUrl });
    return { bytes: content.bytes, contentType: content.contentType };
  },
  uploadPageAttachment: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const form = new FormData();
    form.append('file', new Blob([request.bytes], { type: request.mediaType }), request.filename);
    form.append('minorEdit', String(request.minorEdit ?? false));
    if (request.comment !== undefined) form.append('comment', request.comment);
    const uploadPayload = await confluenceFetchMultipartJson(settings, {
      method: 'POST',
      api: 'rest',
      path: `/content/${encodeURIComponent(locator.pageId)}/child/attachment`,
      headers: {
        'X-Atlassian-Token': 'nocheck',
      },
      form,
    });
    const attachmentsPayload = await confluenceFetchJson(settings, {
      method: 'GET',
      api: 'v2',
      path: `/pages/${encodeURIComponent(locator.pageId)}/attachments`,
    });
    const attachments = normalizeConfluenceAttachments(attachmentsPayload, locator.pageId);
    const attachment = attachments.find((entry) => entry.title === request.filename) ?? attachments.at(-1);
    if (attachment === undefined) throw new Error('Confluence attachment upload succeeded but attachment metadata was not found.');
    return {
      pageId: locator.pageId,
      filename: request.filename,
      attachment,
      raw: { upload: uploadPayload, attachments: attachmentsPayload },
    };
  },
  updatePage: async (request) => {
    const payload = await confluenceFetchJson(settings, {
      method: 'PUT',
      api: 'v2',
      path: `/pages/${encodeURIComponent(request.pageId)}`,
      query: { 'body-format': request.body.representation },
      body: {
        id: request.pageId,
        status: request.status,
        title: request.title,
        body: {
          representation: request.body.representation,
          value: request.body.value,
        },
        version: {
          number: request.expectedCurrentVersionNumber + 1,
          ...(request.message === undefined ? {} : { message: request.message }),
          ...(request.minorEdit === undefined ? {} : { minorEdit: request.minorEdit }),
        },
      },
    });
    return normalizeConfluencePageUpdateResult(payload, request.body.representation);
  },
  createFooterComment: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const pageId = assertIdentifier(locator.pageId, 'page id');
    const body = request.body;
    if (body.value.trim().length === 0) {
      throw new Error('Confluence comment body is required.');
    }
    const payload = await confluenceFetchJson(settings, {
      method: 'POST',
      api: 'v2',
      path: '/footer-comments',
      body: {
        pageId,
        body: {
          representation: body.representation,
          value: body.value,
        },
      },
    });
    return normalizeConfluenceCommentItem(payload, {
      bodyFormat: body.representation,
      kind: 'footer',
      pageId,
    });
  },
  replyToFooterComment: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const pageId = assertIdentifier(locator.pageId, 'page id');
    const parentCommentId = assertIdentifier(request.parentCommentId, 'parent comment id');
    const body = request.body;
    if (body.value.trim().length === 0) {
      throw new Error('Confluence comment body is required.');
    }
    await readCommentForMutation(settings, {
      bodyFormat: body.representation,
      commentId: parentCommentId,
      kind: 'footer',
      pageId,
    });
    const payload = await confluenceFetchJson(settings, {
      method: 'POST',
      api: 'v2',
      path: '/footer-comments',
      body: {
        parentCommentId,
        body: {
          representation: body.representation,
          value: body.value,
        },
      },
    });
    return normalizeConfluenceCommentItem(payload, {
      bodyFormat: body.representation,
      kind: 'footer',
      pageId,
    });
  },
  resolveComment: async (request) => {
    if (request.kind === 'footer') {
      throw new Error('Confluence footer comment resolve is unsupported because no verified non-destructive footer resolve operation is available.');
    }
    const locator = resolvedLocator(settings, request.locator);
    const pageId = assertIdentifier(locator.pageId, 'page id');
    const commentId = assertIdentifier(request.commentId, 'comment id');
    const expectedCurrentVersionNumber = request.expectedCurrentVersionNumber;
    if (!Number.isInteger(expectedCurrentVersionNumber) || expectedCurrentVersionNumber < 1) {
      throw new Error('Confluence comment expected current version number must be a positive integer.');
    }
    const bodyFormat = request.bodyFormat ?? 'storage';
    const currentComment = await readCommentForMutation(settings, {
      bodyFormat,
      commentId,
      kind: 'inline',
      pageId,
    });
    if (currentComment.versionNumber !== expectedCurrentVersionNumber) {
      throw new Error(
        `Confluence inline comment ${JSON.stringify(commentId)} version ${currentComment.versionNumber ?? 'unknown'}`
        + ` does not match expected current version ${expectedCurrentVersionNumber}.`,
      );
    }
    const payload = await confluenceFetchJson(settings, {
      method: 'PUT',
      api: 'v2',
      path: `/inline-comments/${encodeURIComponent(commentId)}`,
      body: {
        resolved: true,
        version: {
          number: expectedCurrentVersionNumber + 1,
          ...(request.message === undefined ? {} : { message: request.message }),
        },
      },
    });
    return normalizeConfluenceCommentItem(payload, {
      bodyFormat,
      kind: 'inline',
      pageId,
    });
  },
  createPage: async (request) => {
    const parent = await createConfluenceService(settings).readPage({
      locator: request.parent,
      bodyFormat: request.body.representation,
    });
    const payload = await confluenceFetchJson(settings, {
      method: 'POST',
      api: 'v2',
      path: '/pages',
      body: {
        spaceId: parent.spaceId,
        status: 'current',
        title: request.title,
        parentId: parent.pageId,
        body: {
          representation: request.body.representation,
          value: request.body.value,
        },
      },
    });
    const hasResponseBody = typeof payload?.body?.[request.body.representation]?.value === 'string';
    const normalizedPayload = typeof payload !== 'object' || payload === null || Array.isArray(payload) || hasResponseBody
      ? payload
      : {
        ...payload,
        body: {
          ...(typeof payload.body === 'object' && payload.body !== null && !Array.isArray(payload.body) ? payload.body : {}),
          [request.body.representation]: {
            ...(typeof payload.body?.[request.body.representation] === 'object' && payload.body?.[request.body.representation] !== null
              ? payload.body[request.body.representation]
              : {}),
            value: request.body.value,
          },
        },
      };
    const normalized = normalizeConfluencePageReadResult(normalizedPayload, {
      bodyFormat: request.body.representation,
      locator: { pageId: payload?.id, spaceKey: parent.spaceKey },
      settings: settings.config,
    });
    return { ...normalized, raw: payload };
  },
  addPageLabels: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const payload = await confluenceFetchJson(settings, {
      method: 'POST',
      api: 'rest',
      path: `/content/${encodeURIComponent(locator.pageId)}/label`,
      body: request.labels.map((label) => ({
        ...(label.prefix === undefined ? {} : { prefix: label.prefix }),
        name: label.name,
      })),
    });
    return { pageId: locator.pageId, labels: request.labels, raw: payload };
  },
  removePageLabels: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const mutationPayloads = [];
    for (const label of request.labels) {
      const payload = await confluenceFetchJson(settings, {
        method: 'DELETE',
        api: 'rest',
        path: `/content/${encodeURIComponent(locator.pageId)}/label`,
        query: { name: labelQueryName(label) },
      });
      mutationPayloads.push(payload);
    }
    return { pageId: locator.pageId, labels: request.labels, raw: mutationPayloads };
  },
  renamePageTitle: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const bodyFormat = request.bodyFormat ?? 'atlas_doc_format';
    const service = createConfluenceService(settings);
    const current = await service.readPage({
      locator,
      bodyFormat,
      includeVersions: true,
    });
    assertCurrentPage(current);
    const body = { representation: current.bodyFormat, value: current.bodyValue };
    const title = assertIdentifier(request.title, 'new page title');
    const expectedCurrentVersionNumber = requireVersionNumber(current);
    await confluenceFetchJson(settings, {
      method: 'PUT',
      api: 'v2',
      path: `/pages/${encodeURIComponent(current.pageId)}`,
      query: { 'body-format': body.representation },
      body: updatePageBodyPayload({
        body,
        expectedCurrentVersionNumber,
        message: request.message,
        minorEdit: request.minorEdit,
        page: current,
        title,
      }),
    });
    const readback = await service.readPage({
      locator: { pageId: current.pageId, ...(current.spaceKey === undefined ? {} : { spaceKey: current.spaceKey }) },
      bodyFormat,
      includeVersions: true,
    });
    if (readback.title !== title) {
      throw new Error(`Confluence page title readback did not match ${JSON.stringify(title)}.`);
    }
    if (!bodiesUnchangedOnReadback(body, readback)) {
      throw new Error(`Confluence page ${JSON.stringify(current.pageId)} body changed during title rename readback.`);
    }
    return normalizeConfluencePageUpdateResult(readback.raw, bodyFormat);
  },
  movePage: async (request) => {
    const service = createConfluenceService(settings);
    const sourceLocator = resolvedLocator(settings, request.locator);
    const targetParentLocator = resolvedLocator(settings, request.targetParent);
    const source = await service.readPage({ locator: sourceLocator, includeVersions: true });
    const targetParent = await service.readPage({ locator: targetParentLocator, includeVersions: true });
    assertCurrentPage(source);
    assertCurrentPage(targetParent);
    if (source.pageId === targetParent.pageId) {
      throw new Error('Confluence page cannot be moved under itself.');
    }
    const movePayload = await confluenceFetchJson(settings, {
      method: 'PUT',
      api: 'rest',
      path: `/content/${encodeURIComponent(source.pageId)}/move/append/${encodeURIComponent(targetParent.pageId)}`,
    });
    const readback = await service.readPage({
      locator: { pageId: source.pageId, ...(source.spaceKey === undefined ? {} : { spaceKey: source.spaceKey }) },
      includeVersions: true,
    });
    if (readback.parentId !== targetParent.pageId) {
      throw new Error(
        `Confluence move readback parentId ${JSON.stringify(readback.parentId ?? 'unknown')}`
        + ` did not match target parent ${JSON.stringify(targetParent.pageId)}.`,
      );
    }
    return {
      pageId: readback.pageId,
      parentId: readback.parentId,
      title: readback.title,
      ...(readback.spaceKey === undefined ? {} : { spaceKey: readback.spaceKey }),
      ...(readback.spaceId === undefined ? {} : { spaceId: readback.spaceId }),
      raw: { source: source.raw, targetParent: targetParent.raw, move: movePayload, readback: readback.raw },
    };
  },
  setPageOwner: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const bodyFormat = request.bodyFormat ?? 'atlas_doc_format';
    const service = createConfluenceService(settings);
    const current = await service.readPage({
      locator,
      bodyFormat,
      includeVersions: true,
    });
    assertCurrentPage(current);
    const body = { representation: current.bodyFormat, value: current.bodyValue };
    const ownerId = assertIdentifier(request.ownerId, 'owner id');
    const expectedCurrentVersionNumber = requireVersionNumber(current);
    await confluenceFetchJson(settings, {
      method: 'PUT',
      api: 'v2',
      path: `/pages/${encodeURIComponent(current.pageId)}`,
      query: { 'body-format': body.representation },
      body: updatePageBodyPayload({
        body,
        expectedCurrentVersionNumber,
        message: request.message,
        minorEdit: request.minorEdit,
        ownerId,
        page: current,
        title: current.title,
      }),
    });
    const readback = await service.readPage({
      locator: { pageId: current.pageId, ...(current.spaceKey === undefined ? {} : { spaceKey: current.spaceKey }) },
      bodyFormat,
      includeVersions: true,
    });
    if (readback.ownerId !== ownerId) {
      throw new Error(
        `Confluence owner readback ${JSON.stringify(readback.ownerId ?? 'unknown')}`
        + ` did not match expected owner ${JSON.stringify(ownerId)}.`,
      );
    }
    if (!bodiesUnchangedOnReadback(body, readback)) {
      throw new Error(`Confluence page ${JSON.stringify(current.pageId)} body changed during owner update readback.`);
    }
    return normalizeConfluencePageUpdateResult(readback.raw, bodyFormat);
  },
});

import { isUrlLike } from './url.js';

export const locatorFromArgument = (service, args, usage) => {
  const target = args.positionals[0]?.trim();
  if (target === undefined || target.length === 0) {
    throw new Error(`Expected PAGE_ID|URL.\n\n${usage}`);
  }
  if (isUrlLike(target)) {
    return service.parsePageUrl(target);
  }
  const space = args.options.space;
  if (typeof space !== 'string' || space.trim().length === 0) {
    throw new Error(`Expected --space.\n\n${usage}`);
  }
  return { pageId: target, spaceKey: space.trim() };
};

export const requireVersionNumber = (page) => {
  if (page.versionNumber === undefined) {
    throw new Error('Confluence page version metadata is required for this operation.');
  }
  return page.versionNumber;
};
