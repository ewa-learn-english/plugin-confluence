import { createHash } from 'node:crypto';

export const isRecord = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isJsonValue = (value) => {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return true;
  }
  if (Array.isArray(value)) return value.every((entry) => isJsonValue(entry));
  if (!isRecord(value)) return false;
  return Object.values(value).every((entry) => isJsonValue(entry));
};

const sortedKeys = (record) => [...Object.keys(record)].sort((left, right) => left.localeCompare(right));

const stringifyCanonical = (value) => {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stringifyCanonical(entry)).join(',')}]`;
  }
  if (isRecord(value)) {
    const entries = sortedKeys(value)
      .map((key) => `${JSON.stringify(key)}:${stringifyCanonical(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

export const canonicalizeConfluenceNativeJson = (value) => {
  if (!isJsonValue(value)) throw new TypeError('Expected Confluence native JSON value.');
  return JSON.parse(stringifyCanonical(value));
};

export const hashConfluenceNativeJson = (value) => {
  if (!isJsonValue(value)) throw new TypeError('Expected Confluence native JSON value.');
  return createHash('sha256').update(stringifyCanonical(value)).digest('hex');
};

export const formatConfluenceNativeJson = (value) =>
  `${JSON.stringify(canonicalizeConfluenceNativeJson(value), undefined, 2)}\n`;

export const cloneJson = (value) => structuredClone(value);

export const mutableContent = (document) =>
  Array.isArray(document.content) ? document.content : undefined;

const EDITABLE_NODE_TYPES = new Set([
  'bulletList', 'codeBlock', 'doc', 'hardBreak', 'heading', 'listItem', 'orderedList', 'paragraph',
  'table', 'tableCell', 'tableHeader', 'tableRow', 'text',
]);

const EDITABLE_MARK_TYPES = new Set([
  'backgroundColor', 'code', 'em', 'fontSize', 'link', 'strike', 'strong', 'subsup', 'textColor', 'underline',
]);

const issue = (code, message) => ({ code, message });

export const textFromConfluenceAdfNode = (value) => {
  if (!isRecord(value)) return '';
  const ownText = typeof value.text === 'string' ? value.text : '';
  const childText = Array.isArray(value.content)
    ? value.content.map((child) => textFromConfluenceAdfNode(child)).join('')
    : '';
  return `${ownText}${childText}`;
};

export const renderConfluenceAdfReadableText = (body) => {
  if (body.representation !== 'atlas_doc_format') return '';
  try {
    const parsed = JSON.parse(body.value);
    if (!isRecord(parsed) || parsed.type !== 'doc') return '';
    const content = Array.isArray(parsed.content) ? parsed.content : [];
    return content.map((node) => readableNode(node, 0)).filter((line) => line.length > 0).join('\n');
  } catch {
    return '';
  }
};

const shortHash = (value) =>
  isJsonValue(value) ? hashConfluenceNativeJson(value).slice(0, 12) : 'non-json';

const readableNode = (value, depth) => {
  if (!isRecord(value)) return '';
  const type = typeof value.type === 'string' ? value.type : 'unknown';
  if (type === 'text') return typeof value.text === 'string' ? value.text : '';
  if (type === 'heading') {
    const level = isRecord(value.attrs) && typeof value.attrs.level === 'number' ? value.attrs.level : 1;
    return `${'#'.repeat(level)} ${textFromConfluenceAdfNode(value)}`;
  }
  if (type === 'paragraph') return textFromConfluenceAdfNode(value);
  if (type === 'codeBlock') return `\`\`\`${isRecord(value.attrs) ? value.attrs.language ?? '' : ''}\n${textFromConfluenceAdfNode(value)}\n\`\`\``;
  if (type === 'bulletList' || type === 'orderedList') {
    return (Array.isArray(value.content) ? value.content : [])
      .map((item, index) => `- ${textFromConfluenceAdfNode(item)}`)
      .join('\n');
  }
  if (EDITABLE_NODE_TYPES.has(type)) {
    return (Array.isArray(value.content) ? value.content : [])
      .map((child) => readableNode(child, depth + 1))
      .filter((line) => line.length > 0)
      .join('\n');
  }
  return `[opaque:${type}:${shortHash(value)}]`;
};

const validateNode = (node, path) => {
  const issues = [];
  if (!isRecord(node)) {
    issues.push(issue('invalid_body', `ADF node at ${path} is not an object.`));
    return issues;
  }
  if (typeof node.type !== 'string') {
    issues.push(issue('invalid_body', `ADF node at ${path} is missing type.`));
    return issues;
  }
  if (Array.isArray(node.marks)) {
    for (const [index, mark] of node.marks.entries()) {
      if (!isRecord(mark) || typeof mark.type !== 'string') {
        issues.push(issue('invalid_body', `ADF mark at ${path}.marks[${index}] is invalid.`));
      }
    }
  }
  if (Array.isArray(node.content)) {
    for (const [index, child] of node.content.entries()) {
      issues.push(...validateNode(child, `${path}.content[${index}]`));
    }
  }
  return issues;
};

export const validateConfluenceAdfSchema = (document) => {
  if (!isRecord(document) || document.type !== 'doc') {
    return { ok: false, errors: [{ path: '$', reason: 'root must be a doc node', keyword: 'type', schemaPath: '' }] };
  }
  if (!Array.isArray(document.content)) {
    return { ok: false, errors: [{ path: '$.content', reason: 'doc.content must be an array', keyword: 'type', schemaPath: '' }] };
  }
  const issues = validateNode(document, '$');
  if (issues.length > 0) {
    return {
      ok: false,
      errors: issues.map((entry) => ({
        path: '$',
        reason: entry.message,
        keyword: entry.code,
        schemaPath: '',
      })),
    };
  }
  return { ok: true, errors: [] };
};

export const confluenceAdfSchemaValidationIssues = (validation) =>
  validation.errors.map((entry) => issue('schema_validation', `${entry.path}: ${entry.reason}`));

export const collectConfluenceOpaqueFingerprints = (value, path = []) => {
  if (!isRecord(value)) return [];
  const type = typeof value.type === 'string' ? value.type : undefined;
  if (type !== undefined && !EDITABLE_NODE_TYPES.has(type) && isJsonValue(value)) {
    return [`${type}:${hashConfluenceNativeJson(value)}`];
  }
  const marks = Array.isArray(value.marks)
    ? value.marks.flatMap((mark, index) => {
      if (!isRecord(mark)) return [];
      if (typeof mark.type === 'string' && EDITABLE_MARK_TYPES.has(mark.type)) return [];
      if (!isJsonValue(mark)) return [];
      const markType = typeof mark.type === 'string' ? mark.type : 'unknown_mark';
      return [`${[...path, 'marks', String(index)].join('.')}:${markType}:${hashConfluenceNativeJson(mark)}`];
    })
    : [];
  const children = Array.isArray(value.content)
    ? value.content.flatMap((child, index) => collectConfluenceOpaqueFingerprints(child, [...path, 'content', String(index)]))
    : [];
  return [...marks, ...children].sort((left, right) => left.localeCompare(right));
};

const headingLevel = (value) => {
  const attributes = isRecord(value.attrs) ? value.attrs : undefined;
  const level = attributes?.level;
  return typeof level === 'number' && Number.isSafeInteger(level) && level > 0 ? level : 1;
};

export const selectConfluenceAdfHeadingSection = (document, scope) => {
  const content = mutableContent(document);
  if (content === undefined) {
    return { ok: false, issue: issue('invalid_body', 'Confluence ADF document content is not an array.') };
  }
  const matches = content.flatMap((node, index) => {
    if (!isRecord(node) || node.type !== 'heading') return [];
    const level = headingLevel(node);
    if (scope.headingLevel !== undefined && level !== scope.headingLevel) return [];
    return textFromConfluenceAdfNode(node) === scope.headingText ? [{ index, level }] : [];
  });
  if (matches.length === 0) {
    return { ok: false, issue: issue('target_not_found', `Heading section ${JSON.stringify(scope.headingText)} was not found.`) };
  }
  if (matches.length > 1) {
    return { ok: false, issue: issue('ambiguous_target', `Heading section ${JSON.stringify(scope.headingText)} matched more than once.`) };
  }
  const match = matches[0];
  const nextIndex = content.findIndex((node, index) =>
    index > match.index && isRecord(node) && node.type === 'heading' && headingLevel(node) <= match.level);
  return {
    ok: true,
    startIndex: match.index,
    endIndex: nextIndex === -1 ? content.length : nextIndex,
    headingLevel: match.level,
  };
};

export const confluenceAdfDocumentFromContent = (content) => {
  const document = { type: 'doc', version: 1, content: structuredClone(content) };
  if (!isJsonValue(document)) throw new TypeError('Expected Confluence ADF fragment to contain only JSON values.');
  return cloneJson(document);
};

export const hasConfluenceAdfTopLevelContent = (document) => (mutableContent(document) ?? []).length > 0;

const parseAdfDocument = (body) => {
  if (body.representation !== 'atlas_doc_format') {
    return { ok: false, issues: [issue('unsupported_body_format', 'Only atlas_doc_format pages are supported for file-like Confluence edits.')] };
  }
  try {
    const parsed = JSON.parse(body.value);
    if (!isJsonValue(parsed) || !isRecord(parsed) || parsed.type !== 'doc') {
      return { ok: false, issues: [issue('invalid_body', 'Confluence atlas_doc_format body is not an ADF document.')] };
    }
    const schemaValidation = validateConfluenceAdfSchema(parsed);
    if (!schemaValidation.ok) {
      return { ok: false, issues: confluenceAdfSchemaValidationIssues(schemaValidation) };
    }
    return { ok: true, document: cloneJson(parsed) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, issues: [issue('invalid_body', `Confluence atlas_doc_format body JSON could not be parsed: ${message}`)] };
  }
};

const confluenceBodyFromDocument = (document) => ({
  representation: 'atlas_doc_format',
  value: JSON.stringify(canonicalizeConfluenceNativeJson(document)),
});

const sortedFingerprintList = (values) => [...values].sort((a, b) => a.localeCompare(b));

const sameFingerprints = (left, right) =>
  JSON.stringify(sortedFingerprintList(left))
  === JSON.stringify(sortedFingerprintList(right));

export const materializeConfluenceFileEdit = ({ baseBody, scope }) => {
  const parsed = parseAdfDocument(baseBody);
  if (!parsed.ok) return { ok: false, issues: parsed.issues, scope };
  const beforeBodyHash = hashConfluenceNativeJson(parsed.document);
  const beforeText = renderConfluenceAdfReadableText(baseBody);
  const opaqueFingerprints = collectConfluenceOpaqueFingerprints(parsed.document);
  let editableDocument;
  if (scope.type === 'full') {
    editableDocument = cloneJson(parsed.document);
  } else {
    const selection = selectConfluenceAdfHeadingSection(parsed.document, scope);
    if (!selection.ok) {
      return { ok: false, issues: [selection.issue], scope, beforeBodyHash, beforeText, opaqueFingerprints };
    }
    const content = mutableContent(parsed.document) ?? [];
    editableDocument = confluenceAdfDocumentFromContent(content.slice(selection.startIndex, selection.endIndex));
  }
  const editableBody = confluenceBodyFromDocument(editableDocument);
  return {
    ok: true,
    issues: [],
    scope,
    beforeBodyHash,
    beforeText,
    editableBody,
    editableBodyHash: hashConfluenceNativeJson(editableDocument),
    editableText: renderConfluenceAdfReadableText(editableBody),
    opaqueFingerprints,
  };
};

const failed = (scope, issues, extra = {}) => ({ ok: false, issues: [...issues], scope, ...extra });

export const validateConfluenceFileEdit = ({ baseBody, replacementBody, scope }) => {
  const base = parseAdfDocument(baseBody);
  if (!base.ok) return failed(scope, base.issues);
  const replacement = parseAdfDocument(replacementBody);
  const beforeBodyHash = hashConfluenceNativeJson(base.document);
  const beforeText = renderConfluenceAdfReadableText(baseBody);
  const beforeOpaque = collectConfluenceOpaqueFingerprints(base.document);
  const context = { beforeBodyHash, beforeOpaque, beforeText };
  if (!replacement.ok) return failed(scope, replacement.issues, context);

  let afterDocument;
  if (scope.type === 'full') {
    if (hasConfluenceAdfTopLevelContent(base.document) && beforeOpaque.length > 0
      && !sameFingerprints(beforeOpaque, collectConfluenceOpaqueFingerprints(replacement.document))) {
      return failed(scope, [issue('protected_structure_changed', 'Full-document replacement would change protected or opaque Confluence content.')], context);
    }
    afterDocument = replacement.document;
  } else {
    const selection = selectConfluenceAdfHeadingSection(base.document, scope);
    if (!selection.ok) return failed(scope, [selection.issue], context);
    const baseContent = mutableContent(base.document);
    const replacementContent = mutableContent(replacement.document);
    if (baseContent === undefined || replacementContent === undefined) {
      return failed(scope, [issue('invalid_body', 'Confluence ADF document content is not an array.')], context);
    }
    const beforeTarget = confluenceAdfDocumentFromContent(baseContent.slice(selection.startIndex, selection.endIndex));
    const beforeTargetOpaque = collectConfluenceOpaqueFingerprints(beforeTarget);
    const afterTargetOpaque = collectConfluenceOpaqueFingerprints(replacement.document);
    if (beforeTargetOpaque.length > 0 && !sameFingerprints(beforeTargetOpaque, afterTargetOpaque)) {
      return failed(scope, [issue('protected_structure_changed', 'Heading-section replacement would change protected or opaque Confluence content inside the target section.')], context);
    }
    afterDocument = cloneJson(base.document);
    const afterContent = mutableContent(afterDocument);
    afterContent.splice(selection.startIndex, selection.endIndex - selection.startIndex, ...structuredClone(replacementContent));
  }

  const afterSchemaValidation = validateConfluenceAdfSchema(afterDocument);
  if (!afterSchemaValidation.ok) {
    return failed(scope, confluenceAdfSchemaValidationIssues(afterSchemaValidation), context);
  }
  const afterBody = confluenceBodyFromDocument(afterDocument);
  const afterBodyHash = hashConfluenceNativeJson(afterDocument);
  return {
    ok: true,
    issues: [],
    scope,
    beforeBodyHash,
    afterBodyHash,
    opaqueFingerprints: beforeOpaque,
    beforeText,
    afterText: renderConfluenceAdfReadableText(afterBody),
    body: afterBody,
  };
};

const MEDIA_READBACK_ONLY_ATTRIBUTES = new Set(['__fileMimeType', '__fileName', '__fileSize']);
const PLAIN_TEXT_LANGUAGE_ALIASES = new Set(['plain', 'plaintext', 'text', 'txt']);

const normalizeForEquivalence = (value, reasons = [], insideTableHeader = false) => {
  if (!isJsonValue(value)) return value;
  if (Array.isArray(value)) return value.map((entry) => normalizeForEquivalence(entry, reasons, insideTableHeader));
  if (!isRecord(value)) return value;
  const nestedInTableHeader = insideTableHeader || value.type === 'tableHeader';
  const normalized = { type: value.type };
  if (isRecord(value.attrs)) {
    const attrs = { ...value.attrs };
    if (typeof attrs.localId === 'string') {
      delete attrs.localId;
      reasons.push('node_local_id');
    }
    if (value.type === 'codeBlock' && typeof attrs.language === 'string'
      && PLAIN_TEXT_LANGUAGE_ALIASES.has(attrs.language.toLowerCase())) {
      attrs.language = 'plain';
      reasons.push('code_block_plain_text_language_alias');
    }
    if (value.type === 'media') {
      for (const key of MEDIA_READBACK_ONLY_ATTRIBUTES) delete attrs[key];
      reasons.push('media_readback_metadata');
    }
    if (value.type === 'mediaSingle' && attrs.widthType === 'pixel') {
      delete attrs.width;
      delete attrs.widthType;
      reasons.push('media_readback_metadata');
    }
    if (Object.keys(attrs).length > 0) normalized.attrs = attrs;
  }
  if (Array.isArray(value.content)) {
    normalized.content = value.content.map((entry) => normalizeForEquivalence(entry, reasons, nestedInTableHeader));
  }
  if (typeof value.text === 'string') normalized.text = value.text;
  if (Array.isArray(value.marks)) {
    const marks = nestedInTableHeader
      ? value.marks.filter((entry) => !isRecord(entry) || entry.type !== 'strong')
      : value.marks;
    const removedStrong = marks.length !== value.marks.length;
    if (removedStrong) reasons.push('table_header_strong_mark');
    if (!removedStrong || marks.length > 0) {
      normalized.marks = marks.map((entry) => normalizeForEquivalence(entry, reasons, nestedInTableHeader));
    }
  }
  return normalized;
};

export const confluenceNativeBodiesEquivalent = (expected, readback) => {
  const expectedParsed = JSON.parse(expected.value);
  const readbackParsed = JSON.parse(readback.value);
  const exactLeftHash = hashConfluenceNativeJson(expectedParsed);
  const exactRightHash = hashConfluenceNativeJson(readbackParsed);
  if (exactLeftHash === exactRightHash) {
    return { equivalent: true, mode: 'exact', exactLeftHash, exactRightHash, normalizedLeftHash: exactLeftHash, normalizedRightHash: exactRightHash, reasons: [] };
  }
  const leftReasons = [];
  const rightReasons = [];
  const normalizedLeftHash = hashConfluenceNativeJson(normalizeForEquivalence(expectedParsed, leftReasons));
  const normalizedRightHash = hashConfluenceNativeJson(normalizeForEquivalence(readbackParsed, rightReasons));
  const reasons = [...new Set([...leftReasons, ...rightReasons])];
  const equivalent = normalizedLeftHash === normalizedRightHash;
  return {
    equivalent,
    mode: equivalent ? 'roundtrip_normalized' : 'different',
    exactLeftHash,
    exactRightHash,
    normalizedLeftHash,
    normalizedRightHash,
    reasons,
    ...(equivalent ? {} : { readableDiff: renderConfluenceAdfReadableText(expected) + '\n---\n' + renderConfluenceAdfReadableText(readback) }),
  };
};

export const nativeBodyFromPage = (page) => ({
  representation: page.bodyFormat,
  value: page.bodyValue,
});

export const nativeBodyHash = (body) =>
  hashConfluenceNativeJson(JSON.parse(body.value));

export const nativeBodyFromAdfArtifact = async (filePath) => {
  const { readFile } = await import('node:fs/promises');
  const value = JSON.parse(await readFile(filePath, 'utf8'));
  return { representation: 'atlas_doc_format', value: JSON.stringify(value) };
};

export const writeNativeBodyArtifact = async (filePath, body) => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, formatConfluenceNativeJson(JSON.parse(body.value)));
};
