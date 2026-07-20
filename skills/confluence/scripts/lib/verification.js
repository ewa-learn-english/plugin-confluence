import path from 'node:path';
import {
  confluenceNativeBodiesEquivalent,
  nativeBodyFromPage,
  nativeBodyHash,
  writeNativeBodyArtifact,
} from './adf.js';

class ConfluenceWriteVerificationError extends Error {
  constructor(message, { cause, readback } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ConfluenceWriteVerificationError';
    this.readback = readback;
  }
}

const readResultingPage = async ({ readNativePage, locator, operation, service }) => {
  try {
    return await readNativePage({ locator, service });
  } catch (error) {
    throw new ConfluenceWriteVerificationError(
      `Confluence accepted the ${operation} but verification readback failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
};

export const verifyAcceptedWrite = async ({
  expectedBody,
  expectedCurrentVersionNumber,
  locator,
  operation,
  readNativePage,
  service,
  update,
}) => {
  const expectedResultingVersion = expectedCurrentVersionNumber + 1;
  if (update.versionNumber !== undefined && update.versionNumber !== expectedResultingVersion) {
    throw new Error(
      `Confluence accepted the ${operation} but reported v${update.versionNumber}; expected v${expectedResultingVersion}.`,
    );
  }
  const page = await readResultingPage({ readNativePage, locator, operation, service });
  if (page.versionNumber === undefined) {
    throw new ConfluenceWriteVerificationError(
      `Confluence accepted the ${operation} but readback did not include resulting version metadata.`,
    );
  }
  if (page.versionNumber !== expectedResultingVersion) {
    throw new ConfluenceWriteVerificationError(
      `Confluence accepted the ${operation} but readback returned v${page.versionNumber}; expected v${expectedResultingVersion}.`,
      { readback: { page, readbackBody: nativeBodyFromPage(page), bodyHash: nativeBodyHash(nativeBodyFromPage(page)), resultingVersionNumber: page.versionNumber } },
    );
  }
  const readbackBody = nativeBodyFromPage(page);
  const bodyHash = nativeBodyHash(readbackBody);
  const equivalence = confluenceNativeBodiesEquivalent(expectedBody, readbackBody);
  const verificationMode = equivalence.mode === 'exact'
    ? 'exact'
    : equivalence.equivalent ? 'roundtrip_normalized' : 'readback_diff';
  return {
    bodyHash,
    page,
    readbackBody,
    resultingVersionNumber: page.versionNumber,
    verificationMode,
    ...(equivalence.readableDiff === undefined ? {} : { readbackDiff: equivalence.readableDiff }),
  };
};

export const writeReadbackArtifacts = async ({ bodyHash, previewDir, page, readbackBody, readbackDiff, verificationMode }) => {
  const readbackBodyPath = path.join(path.resolve(previewDir), 'readback.adf.json');
  const readbackPath = path.join(path.resolve(previewDir), 'readback.json');
  const { writeFile } = await import('node:fs/promises');
  await Promise.all([
    writeNativeBodyArtifact(readbackBodyPath, readbackBody),
    writeFile(readbackPath, `${JSON.stringify({
      schemaVersion: 1,
      kind: 'confluence-readback',
      pageId: page.pageId,
      pageTitle: page.title,
      status: page.status,
      ...(page.versionNumber === undefined ? {} : { versionNumber: page.versionNumber }),
      bodyHash,
      bodyPath: readbackBodyPath,
      ...(readbackDiff === undefined ? {} : { readbackDiff }),
      ...(verificationMode === undefined ? {} : { verificationMode }),
      fetchedAt: new Date().toISOString(),
    }, undefined, 2)}\n`),
  ]);
  return { readbackBodyPath, readbackPath };
};

export { ConfluenceWriteVerificationError };
