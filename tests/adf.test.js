import assert from 'node:assert/strict';
import test from 'node:test';
import { validateConfluenceFileEdit } from '../skills/confluence/scripts/lib/adf.js';

const body = (document) => ({
  representation: 'atlas_doc_format',
  value: JSON.stringify(document),
});

const cell = (content, attrs = {}) => ({ type: 'tableCell', attrs, content });
const paragraph = (content) => ({ type: 'paragraph', content });
const text = (value, marks) => ({ type: 'text', text: value, ...(marks === undefined ? {} : { marks }) });

const row = (source, status) => ({
  type: 'tableRow',
  content: [
    cell([paragraph([text(source)])], { colspan: 1, rowspan: 1 }),
    cell([paragraph([text(status)])], { colspan: 1, rowspan: 1 }),
  ],
});

const tableDocument = () => ({
  type: 'doc',
  version: 1,
  content: [{
    type: 'table',
    attrs: { displayMode: 'default', isNumberColumnEnabled: false, layout: 'center', width: 900 },
    content: [
      {
        type: 'tableRow',
        content: [
          {
            type: 'tableHeader',
            attrs: { colspan: 1, rowspan: 1 },
            content: [paragraph([text('Source', [{ type: 'strong' }])])],
          },
          {
            type: 'tableHeader',
            attrs: { colspan: 1, rowspan: 1 },
            content: [paragraph([text('Status', [{ type: 'strong' }])])],
          },
        ],
      },
      {
        type: 'tableRow',
        content: [
          cell([paragraph([text('Complaint', [{
            type: 'link',
            attrs: { href: 'https://example.com/complaint' },
          }])])], { colspan: 1, rowspan: 1 }),
          cell([
            paragraph([text('Open')]),
            paragraph([{ type: 'inlineCard', attrs: { url: 'https://example.com/source' } }]),
          ], { colspan: 1, rowspan: 1 }),
        ],
      },
    ],
  }],
});

const validate = (baseDocument, replacementDocument) => validateConfluenceFileEdit({
  baseBody: body(baseDocument),
  replacementBody: body(replacementDocument),
  scope: { type: 'full' },
});

test('full table edit appends rows while preserving attributes, marks, and opaque descendants', () => {
  const baseDocument = tableDocument();
  const replacementDocument = structuredClone(baseDocument);
  replacementDocument.content[0].content.push(row('New complaint', 'Open'));

  const result = validate(baseDocument, replacementDocument);

  assert.equal(result.ok, true);
  const resultDocument = JSON.parse(result.body.value);
  assert.deepEqual(resultDocument.content[0].attrs, baseDocument.content[0].attrs);
  assert.deepEqual(
    resultDocument.content[0].content[1].content[0].content[0].content[0].marks,
    baseDocument.content[0].content[1].content[0].content[0].content[0].marks,
  );
  assert.equal(resultDocument.content[0].content.length, 3);
});

test('full table edit rejects changed or removed opaque descendants', () => {
  const baseDocument = tableDocument();
  const changedDocument = structuredClone(baseDocument);
  changedDocument.content[0].content[1].content[1].content[1].content[0].attrs.url = 'https://example.com/changed';
  const removedDocument = structuredClone(baseDocument);
  removedDocument.content[0].content[1].content[1].content.pop();

  for (const replacementDocument of [changedDocument, removedDocument]) {
    const result = validate(baseDocument, replacementDocument);
    assert.equal(result.ok, false);
    assert.equal(result.issues[0].code, 'protected_structure_changed');
  }
});
