const ENV_BASE_URL = 'CONFLUENCE_BASE_URL';
const ENV_EMAIL = 'CONFLUENCE_EMAIL';
const ENV_API_TOKEN = 'CONFLUENCE_API_TOKEN';

export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_SEARCH_RESULTS = 25;
export const DEFAULT_MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

const stripTrailingSlashes = (raw) => {
  let value = raw.trim();
  while (value.endsWith('/')) {
    value = value.slice(0, -1);
  }
  return value;
};

export const loadConfigFromEnv = () => {
  const baseUrl = process.env[ENV_BASE_URL]?.trim() ?? '';
  const email = process.env[ENV_EMAIL]?.trim() ?? '';
  const apiToken = process.env[ENV_API_TOKEN]?.trim() ?? '';
  return {
    baseUrl: baseUrl.length > 0 ? stripTrailingSlashes(baseUrl) : undefined,
    email: email.length > 0 ? email : undefined,
    apiToken: apiToken.length > 0 ? apiToken : undefined,
    requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
    maxSearchResults: DEFAULT_MAX_SEARCH_RESULTS,
    maxAttachmentBytes: DEFAULT_MAX_ATTACHMENT_BYTES,
  };
};

export const configDoctorReport = () => {
  const config = loadConfigFromEnv();
  const missing = [];
  if (config.baseUrl === undefined) missing.push(ENV_BASE_URL);
  if (config.email === undefined) missing.push(ENV_EMAIL);
  if (config.apiToken === undefined) missing.push(ENV_API_TOKEN);
  return {
    status: missing.length === 0 ? 'ok' : 'missing_configuration',
    configured: {
      baseUrl: config.baseUrl !== undefined,
      email: config.email !== undefined,
      apiToken: config.apiToken !== undefined,
    },
    missingEnvironmentVariables: missing,
    hints: missing.length === 0
      ? ['All required Confluence environment variables are set.']
      : [
        `Set ${missing.join(', ')} before calling Confluence.`,
        'Use an Atlassian API token with access to the target Confluence Cloud site.',
        'Never print or commit secret values.',
      ],
  };
};

export const requireConfig = () => {
  const report = configDoctorReport();
  if (report.status !== 'ok') {
    throw new Error(
      `Confluence is not configured. Missing environment variables: ${report.missingEnvironmentVariables.join(', ')}.`,
    );
  }
  const config = loadConfigFromEnv();
  return {
    baseUrl: config.baseUrl,
    email: config.email,
    apiToken: config.apiToken,
    requestTimeoutMs: config.requestTimeoutMs,
    maxSearchResults: config.maxSearchResults,
    maxAttachmentBytes: config.maxAttachmentBytes,
  };
};

export const createServiceSettings = (overrides = {}) => {
  const config = { ...requireConfig(), ...overrides };
  return {
    config,
    secrets: {
      basicAuthUser: config.email,
      basicAuthToken: config.apiToken,
    },
  };
};
