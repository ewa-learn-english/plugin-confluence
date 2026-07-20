import {
  confluenceNativeBodiesEquivalent,
  nativeBodyFromPage,
  nativeBodyHash,
} from './adf.js';

export const assertNoUnsafeDraft = async ({ locator, page, service }) => {
  const draft = await service.readPage({
    locator,
    bodyFormat: 'atlas_doc_format',
    getDraft: true,
  });
  if (draft.status !== 'draft') return;
  const draftBody = nativeBodyFromPage(draft);
  const pageBody = nativeBodyFromPage(page);
  const equivalent = nativeBodyHash(draftBody) === nativeBodyHash(pageBody)
    || confluenceNativeBodiesEquivalent(draftBody, pageBody).equivalent;
  if (!equivalent) {
    throw new Error('Confluence page has a draft that cannot be proven safe to merge.');
  }
};

export const rollbackUnsafeDraftWarning = async ({ locator, page, service }) => {
  const draft = await service.readPage({
    locator,
    bodyFormat: 'atlas_doc_format',
    getDraft: true,
  });
  if (draft.status !== 'draft') return undefined;
  const draftBody = nativeBodyFromPage(draft);
  const pageBody = nativeBodyFromPage(page);
  const equivalent = nativeBodyHash(draftBody) === nativeBodyHash(pageBody)
    || confluenceNativeBodiesEquivalent(draftBody, pageBody).equivalent;
  if (equivalent) return undefined;
  return 'Confluence has a non-equivalent draft; rollback restored only the current published page and did not merge the draft.';
};
