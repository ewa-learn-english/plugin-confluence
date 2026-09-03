export const classifiedErrorCode = (message) => {
  if (/changed from v\d+ to v\d+/u.test(message) || /version (?:metadata|does not match|conflict)/iu.test(message)) {
    return 'stale_version';
  }
  if (/body changed since preview|body hash|body does not match/iu.test(message)) {
    return 'body_changed';
  }
  if (/draft that cannot be proven safe|non-equivalent draft|unsafe draft/iu.test(message)) {
    return 'unsafe_draft';
  }
  if (/Heading section .* was not found|Expected --heading/iu.test(message)) {
    return 'missing_heading';
  }
  if (/ambiguous_target|matched more than once|not found exactly once|multiple plausible|ambiguous/iu.test(message)) {
    return 'ambiguous_target';
  }
  if (/unsupported_|schema validation|protected or opaque|validation failed|Only atlas_doc_format/iu.test(message)) {
    return 'unsupported_adf';
  }
  return undefined;
};

const humanFacingError = (code, reason) => {
  const messages = {
    stale_version: 'Confluence changed after the preview was created. Read the page again, create a fresh preview, then apply that preview.',
    body_changed: 'The current page body no longer matches the preview base. Create a fresh preview before applying.',
    unsafe_draft: 'Confluence has an unresolved draft that cannot be proven safe to merge. Resolve the draft in Confluence before writing.',
    missing_heading: 'The requested heading section was not found. Read the page and use the exact heading text and level.',
    ambiguous_target: 'The edit target is ambiguous. Use a more specific section, heading level, or exact target evidence before retrying.',
    unsupported_adf: 'The requested Confluence edit is unsafe or unsupported. Preserve opaque content or use supported ADF.',
  };
  return messages[code] ?? reason;
};

export const failurePayload = ({ errorMessage }) => {
  const code = classifiedErrorCode(errorMessage);
  return {
    status: 'failed',
    ...(code === undefined ? {} : { code, humanMessage: humanFacingError(code, errorMessage) }),
    reason: errorMessage,
  };
};

export const previewWorkflowFields = (entry) => ({
  summaryPath: entry.summaryPath,
  previewDir: entry.previewDir ?? entry.previewPath?.replace(/\/preview\.json$/u, ''),
  ...(entry.pageUrl === undefined ? {} : { pageUrl: entry.pageUrl }),
  ...(entry.artifactsDir === undefined ? {} : { artifactsDir: entry.artifactsDir }),
  workflow: {
    defaultWritePath: 'preview_first',
    humanSummary: `Preview ${entry.previewId} is ${entry.status} for "${entry.pageTitle}". Show the diff, apply with --preview-dir, or roll back applied edits from the artifacts directory.`,
    nextActions: {
      showDiff: { command: 'edit-show-diff', previewDir: entry.previewDir ?? entry.previewPath?.replace(/\/preview\.json$/u, '') },
      applyPreview: { command: 'edit-apply', previewDir: entry.previewDir ?? entry.previewPath?.replace(/\/preview\.json$/u, '') },
      rollbackLastEdit: {
        command: 'edit-rollback',
        pageId: entry.pageId,
        range: 'last',
        ...(entry.artifactsDir === undefined ? {} : { artifactsDir: entry.artifactsDir }),
      },
    },
  },
});
