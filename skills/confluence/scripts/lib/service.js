import {
  confluenceFetchBytesFromDownloadUrl,
  confluenceFetchJson,
  confluenceFetchMultipartJson,
} from './api.js';
import {
  normalizeConfluenceAttachments,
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
        ...(request.getDraft === undefined ? {} : { 'get-draft': request.getDraft }),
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
    if (request.comment !== undefined) form.append('comment', request.comment);
    const uploadPayload = await confluenceFetchMultipartJson(settings, {
      method: 'POST',
      api: 'rest',
      path: `/content/${encodeURIComponent(locator.pageId)}/child/attachment`,
      form,
      query: {
        ...(request.minorEdit === undefined ? {} : { minorEdit: request.minorEdit }),
      },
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
    const payload = await confluenceFetchJson(settings, {
      method: 'POST',
      api: 'v2',
      path: `/pages/${encodeURIComponent(locator.pageId)}/footer-comments`,
      body: {
        body: {
          representation: request.body.representation,
          value: request.body.value,
        },
      },
    });
    return normalizeConfluencePageComments({
      bodyFormat: request.body.representation,
      footerPayload: { results: [payload] },
      inlinePayload: { results: [] },
      pageId: locator.pageId,
    }).comments[0];
  },
  replyToFooterComment: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const payload = await confluenceFetchJson(settings, {
      method: 'POST',
      api: 'v2',
      path: `/footer-comments/${encodeURIComponent(request.parentCommentId)}/children`,
      body: {
        body: {
          representation: request.body.representation,
          value: request.body.value,
        },
      },
    });
    return normalizeConfluencePageComments({
      bodyFormat: request.body.representation,
      footerPayload: { results: [payload] },
      inlinePayload: { results: [] },
      pageId: locator.pageId,
    }).comments[0];
  },
  resolveComment: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    if (request.kind !== 'inline') {
      throw new Error('Footer comment resolve is not supported by Confluence Cloud API.');
    }
    const payload = await confluenceFetchJson(settings, {
      method: 'PUT',
      api: 'v2',
      path: `/inline-comments/${encodeURIComponent(request.commentId)}`,
      body: {
        version: { number: request.expectedCurrentVersionNumber + 1 },
        ...(request.message === undefined ? {} : { version: { number: request.expectedCurrentVersionNumber + 1, message: request.message } }),
        resolved: true,
      },
    });
    return normalizeConfluencePageComments({
      bodyFormat: request.bodyFormat ?? 'storage',
      footerPayload: { results: [] },
      inlinePayload: { results: [payload] },
      pageId: locator.pageId,
    }).comments[0];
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
    return normalizeConfluencePageReadResult(payload, {
      bodyFormat: request.body.representation,
      locator: { pageId: payload.id, spaceKey: parent.spaceKey },
      settings: settings.config,
    });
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
    for (const label of request.labels) {
      await confluenceFetchJson(settings, {
        method: 'DELETE',
        api: 'rest',
        path: `/content/${encodeURIComponent(locator.pageId)}/label`,
        query: { name: label.name, ...(label.prefix === undefined ? {} : { prefix: label.prefix }) },
      });
    }
    return { pageId: locator.pageId, labels: request.labels, raw: {} };
  },
  renamePageTitle: async (request) => {
    const page = await createConfluenceService(settings).readPage({
      locator: request.locator,
      bodyFormat: request.bodyFormat ?? 'atlas_doc_format',
      includeVersions: true,
    });
    return createConfluenceService(settings).updatePage({
      pageId: page.pageId,
      title: request.title,
      status: page.status,
      body: { representation: page.bodyFormat, value: page.bodyValue },
      expectedCurrentVersionNumber: page.versionNumber,
      message: request.message,
    });
  },
  movePage: async (request) => {
    const locator = resolvedLocator(settings, request.locator);
    const targetParent = resolvedLocator(settings, request.targetParent);
    const payload = await confluenceFetchJson(settings, {
      method: 'PUT',
      api: 'v2',
      path: `/pages/${encodeURIComponent(locator.pageId)}/move`,
      body: {
        parentId: targetParent.pageId,
        ...(request.targetSpaceKey === undefined ? {} : { spaceKey: request.targetSpaceKey }),
      },
    });
    return { pageId: locator.pageId, targetParentId: targetParent.pageId, raw: payload };
  },
  setPageOwner: async (request) => {
    const page = await createConfluenceService(settings).readPage({
      locator: request.locator,
      bodyFormat: request.bodyFormat ?? 'atlas_doc_format',
      includeVersions: true,
    });
    const payload = await confluenceFetchJson(settings, {
      method: 'PUT',
      api: 'v2',
      path: `/pages/${encodeURIComponent(page.pageId)}`,
      body: {
        id: page.pageId,
        status: page.status,
        title: page.title,
        ownerId: request.ownerId,
        version: { number: page.versionNumber + 1 },
      },
    });
    return normalizeConfluencePageUpdateResult(payload, page.bodyFormat);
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
