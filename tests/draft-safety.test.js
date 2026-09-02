import assert from 'node:assert/strict';
import test from 'node:test';
import { assertNoUnsafeDraft } from '../skills/confluence/scripts/lib/draft-safety.js';

const body = (content) => ({
  representation: 'atlas_doc_format',
  value: JSON.stringify({ type: 'doc', version: 1, content }),
});

const page = (status, pageBody) => ({
  status,
  bodyFormat: pageBody.representation,
  bodyValue: pageBody.value,
});

const serviceWithDraft = (draft) => ({ readPage: async () => draft });

const tableHeader = (marks) => [{
  type: 'table',
  content: [{
    type: 'tableRow',
    content: [{
      type: 'tableHeader',
      content: [{
        type: 'paragraph',
        content: [{ type: 'text', text: 'Status', ...(marks === undefined ? {} : { marks }) }],
      }],
    }],
  }],
}];

test('draft guard ignores Confluence-added strong marks inside table headers', async () => {
  const current = page('current', body(tableHeader()));
  const draft = page('draft', body(tableHeader([{ type: 'strong' }])));

  await assert.doesNotReject(() => assertNoUnsafeDraft({
    locator: { pageId: '123' },
    page: current,
    service: serviceWithDraft(draft),
  }));
});

test('draft guard preserves strong marks as changes outside table headers', async () => {
  const current = page('current', body([{
    type: 'paragraph',
    content: [{ type: 'text', text: 'Status' }],
  }]));
  const draft = page('draft', body([{
    type: 'paragraph',
    content: [{ type: 'text', text: 'Status', marks: [{ type: 'strong' }] }],
  }]));

  await assert.rejects(() => assertNoUnsafeDraft({
    locator: { pageId: '123' },
    page: current,
    service: serviceWithDraft(draft),
  }), /cannot be proven safe/u);
});
