import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJsonStdout, runCli } from './helpers/run-cli.js';

test('doctor reports missing configuration without secrets', async () => {
  const result = await runCli(['doctor'], {
    CONFLUENCE_BASE_URL: '',
    CONFLUENCE_EMAIL: '',
    CONFLUENCE_API_TOKEN: '',
  });
  assert.equal(result.status, 1);
  const payload = parseJsonStdout(result);
  assert.equal(payload.action, 'doctor');
  assert.equal(payload.status, 'missing_configuration');
  assert.equal(payload.configured.baseUrl, false);
  assert.equal(payload.configured.email, false);
  assert.equal(payload.configured.apiToken, false);
  assert.deepEqual(payload.missingEnvironmentVariables, [
    'CONFLUENCE_BASE_URL',
    'CONFLUENCE_EMAIL',
    'CONFLUENCE_API_TOKEN',
  ]);
  assert.match(JSON.stringify(payload), /CONFLUENCE_API_TOKEN/u);
  assert.doesNotMatch(JSON.stringify(payload), /secret-token/u);
});

test('doctor reports ok when env is configured', async () => {
  const result = await runCli(['doctor'], {
    CONFLUENCE_BASE_URL: 'https://example.atlassian.net/wiki',
    CONFLUENCE_EMAIL: 'user@example.com',
    CONFLUENCE_API_TOKEN: 'secret-token',
  });
  assert.equal(result.status, 0);
  const payload = parseJsonStdout(result);
  assert.equal(payload.status, 'ok');
  assert.equal(payload.configured.baseUrl, true);
  assert.equal(payload.configured.email, true);
  assert.equal(payload.configured.apiToken, true);
  assert.doesNotMatch(JSON.stringify(payload), /secret-token/u);
});
