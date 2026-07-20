export const expectedRollbackCurrentBodyHash = (entry) =>
  entry.resultingBodyHash ?? entry.afterBodyHash;

export const selectedRollbackEntries = (entries, range) => {
  const applied = entries.filter((entry) => entry.status === 'applied' || entry.status === 'applied_unverified');
  if (range === 'all') return applied;
  if (range === 'last') return applied.slice(-1);
  const match = /^last:(\d+)$/u.exec(range);
  if (match !== null) {
    const count = Number.parseInt(match[1], 10);
    if (!Number.isSafeInteger(count) || count <= 0) {
      throw new Error('Rollback last:N range must use a positive integer.');
    }
    return applied.slice(-count);
  }
  throw new Error('Rollback range must be last, last:N, or all.');
};

export const assertContiguousAppliedSuffix = (entries) => {
  if (entries.length === 0) {
    throw new Error('No matching applied Confluence edits are available to roll back.');
  }
  for (let index = 1; index < entries.length; index += 1) {
    const previous = entries[index - 1];
    const current = entries[index];
    if (previous.resultingVersionNumber === undefined
      || current.baseVersionNumber !== previous.resultingVersionNumber) {
      throw new Error('Selected Confluence rollback range is not a contiguous applied edit range.');
    }
  }
};
