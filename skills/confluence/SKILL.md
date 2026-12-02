---
name: confluence
description: Read and safely edit Confluence Cloud pages with preview-first ADF workflows. Use when a task needs page read/search/tree/history, attachments, comments, lifecycle changes, or guarded page body edits via explicit local preview artifact directories.
---

# Confluence

Connect to Confluence Cloud with `CONFLUENCE_BASE_URL`, `CONFLUENCE_EMAIL`, and `CONFLUENCE_API_TOKEN`. Run `doctor` first when configuration may be missing. Never print or commit secret values.

## CLI path

Installed skills must not assume the process cwd is the plugin repository. Resolve the helper script from the directory containing this `SKILL.md` file:

```sh
SKILL_DIR="<absolute path to the directory containing this SKILL.md>"
CONFLUENCE_CLI="$SKILL_DIR/scripts/confluence.js"
```

Always invoke `"$CONFLUENCE_CLI"` with absolute paths for `--output-dir`, `--artifacts-dir`, `--materialize-dir`, `--preview-dir`, and `--after`.

## Read workflows

Use read commands to gather evidence under an explicit `--output-dir`:

- `read-url`, `read-page`, `tree`, `search`, `attachments`, `comments`, `history`
- Search may return multiple candidates; read the selected page before answering from contents.
- `tree` is read-only navigation (ancestors, parent, direct children, nearby siblings).
- When sharing a page, copy the returned `url` or `pageUrl`; never construct one from a page ID.

## Safe edit workflow

Page body edits are preview-first only:

1. `materialize-edit --artifacts-dir PATH` — capture base ADF for `full` or `heading-section` scope
2. Edit `editable.adf.json` or prepare a replacement `--after` ADF file
3. `edit-preview-file --materialize-dir PATH --after PATH --artifacts-dir PATH` — writes a preview directory, records `artifactsDir` in `preview.json`, and updates `journal.json`
4. `edit-show-diff --preview-dir PATH`
5. `edit-apply --preview-dir PATH` — reads `artifactsDir` from the preview manifest, refetches the page, checks version/body hash, publishes, readback-verifies, and updates the journal
6. `edit-rollback PAGE --artifacts-dir PATH --range last|last:N|all` — restores journaled before bodies

Always materialize and preview before apply.

Lifecycle writes use `lifecycle-preview --artifacts-dir PATH` then `lifecycle-apply --preview-dir PATH`.

Comment writes: read `comments` first, then `comment-create`, `comment-reply`, or `comment-resolve` with the retained comments artifact.

## Helper

```sh
SKILL_DIR="<absolute path to the directory containing this SKILL.md>"
CONFLUENCE_CLI="$SKILL_DIR/scripts/confluence.js"

node "$CONFLUENCE_CLI" help
node "$CONFLUENCE_CLI" doctor
node "$CONFLUENCE_CLI" read-page PAGE_ID --space SPACE --output-dir /abs/artifacts/run
```

## ADF editing notes

- Updates use `atlas_doc_format` (ADF), not storage HTML or Markdown as authoring input.
- `--scope full` replaces the whole document; on non-empty pages with opaque Confluence content, full replacement must preserve opaque fingerprints.
- `--scope heading-section --heading "Exact Heading"` requires a unique heading match.
- Uploaded images: `upload-image` or embed through supported ADF media nodes after upload.

## Data and privacy

- Commands write local artifacts only under directories you pass (`--output-dir`, `--artifacts-dir`, preview directories).
- No background services, hidden global state, telemetry, or credential storage beyond environment variables for the current process.
