import {
  confluenceNativeBodiesEquivalent,
  nativeBodyFromPage,
} from './adf.js';

const pagesHaveEquivalentBodies = (left, right) =>
  confluenceNativeBodiesEquivalent(nativeBodyFromPage(left), nativeBodyFromPage(right)).equivalent;

export const assertNoUnsafeDraft = async ({ locator, page, service }) => {
  const draft = await service.readPage({
    locator,
    bodyFormat: 'atlas_doc_format',
    getDraft: true,
  });
  if (draft.status !== 'draft') return;
  if (!pagesHaveEquivalentBodies(draft, page)) {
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
  if (pagesHaveEquivalentBodies(draft, page)) return undefined;
  return 'Confluence has a non-equivalent draft; rollback restored only the current published page and did not merge the draft.';
};
