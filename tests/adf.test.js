import assert from 'node:assert/strict';
import test from 'node:test';
import {
  confluenceNativeBodiesEquivalent,
  validateConfluenceFileEdit,
} from '../skills/confluence/scripts/lib/adf.js';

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

const semanticDocument = () => ({
  type: 'doc',
  version: 1,
  content: [
    paragraph([text('Complaint', [{ type: 'link', attrs: { href: 'https://example.com/source' } }])]),
    {
      type: 'bulletList',
      content: [{ type: 'listItem', content: [paragraph([text('Open')])] }],
    },
    tableDocument().content[0],
  ],
});

const withGeneratedLocalIds = (document) => {
  const result = structuredClone(document);
  let nextId = 1;
  const addIds = (node) => {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return;
    if (typeof node.type === 'string' && node.type !== 'text') {
      node.attrs = { ...(node.attrs ?? {}), localId: `generated-${nextId}` };
      nextId += 1;
    }
    for (const child of node.content ?? []) addIds(child);
  };
  addIds(result);
  return result;
};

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

test('semantic comparison ignores generated localId attributes on ADF nodes', () => {
  const comparison = confluenceNativeBodiesEquivalent(
    body(semanticDocument()),
    body(withGeneratedLocalIds(semanticDocument())),
  );

  assert.equal(comparison.equivalent, true);
  assert.ok(comparison.reasons.includes('node_local_id'));
});

test('semantic comparison ignores Confluence-added strong marks only inside table headers', () => {
  const plainHeaders = tableDocument();
  for (const header of plainHeaders.content[0].content[0].content) delete header.content[0].content[0].marks;
  assert.equal(confluenceNativeBodiesEquivalent(body(plainHeaders), body(tableDocument())).equivalent, true);

  const original = semanticDocument();
  const emphasized = semanticDocument();
  emphasized.content[0].content[0].marks.push({ type: 'strong' });
  assert.equal(confluenceNativeBodiesEquivalent(body(original), body(emphasized)).equivalent, false);
});

test('semantic comparison preserves text, links, and other attributes', () => {
  const original = semanticDocument();
  const changes = [
    (document) => { document.content[0].content[0].text = 'Changed complaint'; },
    (document) => { document.content[0].content[0].marks[0].attrs.href = 'https://example.com/changed'; },
    (document) => { document.content[2].attrs.layout = 'wide'; },
  ];

  for (const change of changes) {
    const changed = withGeneratedLocalIds(original);
    change(changed);
    assert.equal(confluenceNativeBodiesEquivalent(body(original), body(changed)).equivalent, false);
  }
});
