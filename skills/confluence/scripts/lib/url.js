import { normalizeConfluenceBaseUrl } from './api.js';

const decodePathSegment = (segment) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

const splitPath = (pathName) =>
  pathName
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => decodePathSegment(segment));

export const parseConfluencePageUrl = (settings, rawUrl) => {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (error) {
    throw new Error(`Invalid Confluence page URL ${JSON.stringify(rawUrl)}.`, { cause: error });
  }
  const base = new URL(normalizeConfluenceBaseUrl(settings.baseUrl));
  if (parsed.origin !== base.origin) {
    throw new Error(`Confluence URL origin ${JSON.stringify(parsed.origin)} does not match configured base URL.`);
  }
  const baseSegments = splitPath(base.pathname);
  const pageSegments = splitPath(parsed.pathname);
  if (!baseSegments.every((segment, index) => pageSegments[index] === segment)) {
    throw new Error('Confluence URL is outside the configured base path.');
  }
  const relativeSegments = pageSegments.slice(baseSegments.length);
  const spacesIndex = relativeSegments.indexOf('spaces');
  const pagesIndex = relativeSegments.indexOf('pages');
  const spaceKey = spacesIndex === -1 ? undefined : relativeSegments[spacesIndex + 1];
  const pageId = pagesIndex === -1 ? undefined : relativeSegments[pagesIndex + 1];
  if (typeof pageId !== 'string' || pageId.trim().length === 0) {
    throw new Error('Confluence URL does not contain a page id.');
  }
  return {
    pageId,
    ...(spaceKey === undefined ? {} : { spaceKey }),
    url: rawUrl,
  };
};

export const formatConfluencePageUrl = (settings, input) => {
  const base = normalizeConfluenceBaseUrl(settings.baseUrl);
  const pageId = encodeURIComponent(input.pageId);
  if (input.webUi !== undefined) {
    return isUrlLike(input.webUi)
      ? input.webUi
      : `${base}/${input.webUi.replace(/^\/+/u, '')}`;
  }
  if (input.spaceKey === undefined) {
    throw new Error('Confluence page URL metadata is required.');
  }
  return `${base}/spaces/${encodeURIComponent(input.spaceKey)}/pages/${pageId}`;
};

export const isUrlLike = (value) => /^https?:\/\//u.test(value);
