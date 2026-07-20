import { Buffer } from 'node:buffer';

export const normalizeConfluenceBaseUrl = (raw) => {
  let value = raw.trim();
  while (value.endsWith('/')) {
    value = value.slice(0, -1);
  }
  return value;
};

const apiPrefix = (api) => (api === 'v2' ? '/api/v2' : '/rest/api');

const normalizedBasePath = (settings) => {
  const baseUrl = new URL(normalizeConfluenceBaseUrl(settings.config.baseUrl));
  const path = normalizeConfluenceBaseUrl(baseUrl.pathname);
  return path === '/' ? '' : path;
};

export const createConfluenceUrl = (settings, request) => {
  const path = request.path.startsWith('/') ? request.path : `/${request.path}`;
  const url = new URL(`${normalizeConfluenceBaseUrl(settings.config.baseUrl)}${apiPrefix(request.api)}${path}`);
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
};

const allowedDownloadPathPrefixes = (basePath) => [
  `${basePath}/download/`,
  `${basePath}/rest/api/content/`,
  `${basePath}/api/v2/attachments/`,
];

const requiresConfiguredBasePath = (rawPath) =>
  rawPath.startsWith('/download/')
  || rawPath.startsWith('/rest/api/')
  || rawPath.startsWith('/api/v2/');

export const createConfluenceDownloadUrl = (settings, rawDownloadUrl) => {
  const trimmed = rawDownloadUrl.trim();
  if (trimmed.length === 0) {
    throw new Error('Confluence attachment download URL is empty.');
  }
  const baseUrl = new URL(normalizeConfluenceBaseUrl(settings.config.baseUrl));
  const basePath = normalizedBasePath(settings);
  const pathWithContext = requiresConfiguredBasePath(trimmed)
    ? `${basePath}${trimmed}`
    : trimmed;
  const url = new URL(pathWithContext, baseUrl);
  if (url.origin !== baseUrl.origin) {
    throw new Error('Confluence attachment download URL origin is not allowed.');
  }
  if (!allowedDownloadPathPrefixes(basePath).some((prefix) => url.pathname.startsWith(prefix))) {
    throw new Error('Confluence attachment download URL path is not allowed.');
  }
  return url;
};

const resolveBasicAuthHeader = (settings) => {
  const credentials = `${settings.secrets.basicAuthUser}:${settings.secrets.basicAuthToken}`;
  return `Basic ${Buffer.from(credentials).toString('base64')}`;
};

const readResponseText = async (response) => {
  try {
    return await response.text();
  } catch {
    return '';
  }
};

const redactResponseText = (body, settings) => {
  const trimmed = body.trim();
  if (trimmed.length === 0) return '';
  const secretValues = [
    settings.secrets.basicAuthUser,
    settings.secrets.basicAuthToken,
  ].filter((value) => value.trim().length > 0);
  let redacted = trimmed;
  for (const secret of secretValues) {
    redacted = redacted.replaceAll(secret, '[redacted]');
  }
  return redacted
    .replaceAll(/Basic\s+[A-Za-z0-9+/=._-]+/gu, 'Basic [redacted]')
    .replaceAll(/Bearer\s+[A-Za-z0-9+/=._-]+/gu, 'Bearer [redacted]')
    .replaceAll(/([?&](?:token|api_token|password|secret)=)[^&\s]+/giu, '$1[redacted]');
};

const confluenceHttpErrorMessage = ({ body, method, settings, status, url }) => {
  const path = `${url.pathname}${url.search}`;
  if ([401, 403, 404].includes(status)) {
    return `Confluence HTTP ${status} access denied or unavailable for ${method} ${path}.`;
  }
  const redactedBody = redactResponseText(body, settings);
  const suffix = redactedBody.length > 0 ? `: ${redactedBody}` : '';
  return `Confluence HTTP ${status} ${method} ${path}${suffix}`;
};

const fetchWithTimeout = async (url, init, timeoutMs) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const confluenceFetch = async (settings, url, init) => {
  const response = await fetchWithTimeout(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      Authorization: resolveBasicAuthHeader(settings),
      ...(init.headers ?? {}),
    },
  }, settings.config.requestTimeoutMs);
  if (!response.ok) {
    const body = await readResponseText(response);
    throw new Error(confluenceHttpErrorMessage({
      body,
      method: init.method ?? 'GET',
      settings,
      status: response.status,
      url,
    }));
  }
  return response;
};

export const confluenceFetchJson = async (settings, request) => {
  const url = createConfluenceUrl(settings, request);
  const response = await confluenceFetch(settings, url, {
    method: request.method,
    headers: request.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
  });
  const text = await response.text();
  if (text.trim().length === 0) return undefined;
  return JSON.parse(text);
};

export const confluenceFetchOptionalJson = async (settings, request) => {
  const url = createConfluenceUrl(settings, request);
  const response = await confluenceFetch(settings, url, {
    method: request.method,
    headers: request.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
  });
  const text = await response.text();
  if (text.trim().length === 0) return undefined;
  return JSON.parse(text);
};

export const confluenceFetchBytesFromDownloadUrl = async (settings, request) => {
  const url = createConfluenceDownloadUrl(settings, request.url);
  const response = await confluenceFetch(settings, url, { method: 'GET' });
  const bytes = new Uint8Array(await response.arrayBuffer());
  const contentType = response.headers.get('content-type') ?? undefined;
  return { bytes, contentType };
};

export const confluenceFetchMultipartJson = async (settings, request) => {
  const url = createConfluenceUrl(settings, request);
  const response = await confluenceFetch(settings, url, {
    method: request.method,
    body: request.form,
  });
  const text = await response.text();
  if (text.trim().length === 0) return undefined;
  return JSON.parse(text);
};
