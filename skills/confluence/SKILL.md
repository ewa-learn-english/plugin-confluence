---
name: confluence
description: Read and safely edit Confluence Cloud pages with preview-first ADF workflows. Use when a task needs page read/search/tree/history, attachments, comments, lifecycle changes, or guarded page body edits via explicit local preview artifact directories.
---

# Confluence

Connect to Confluence Cloud with `CONFLUENCE_BASE_URL`, `CONFLUENCE_EMAIL`, and `CONFLUENCE_API_TOKEN`. Run `doctor` first when configuration may be missing. Never print or commit secret values.

## Read workflows

Use read commands to gather evidence under an explicit `--output-dir`:

- `read-url`, `read-page`, `tree`, `search`, `attachments`, `comments`, `history`
- Search may return multiple candidates; read the selected page before answering from contents.
- `tree` is read-only navigation (ancestors, parent, direct children, nearby siblings).

## Safe edit workflow

Mutations require explicit preview artifact directories under `--artifacts-dir`:

1. `materialize-edit` — capture base ADF for `full` or `heading-section` scope
2. Edit `editable.adf.json` or provide `--after` ADF
3. `edit-preview-file` — writes a preview directory and updates `journal.json`
4. `edit-show-diff --preview-dir PATH`
5. `edit-apply --preview-dir PATH --artifacts-dir PATH` — refetches page, checks version/body hash, publishes, readback-verifies
6. `edit-rollback PAGE --artifacts-dir PATH --range last|last:N|all` — restores journaled before bodies

`apply-file-edit ... --immediate` still creates preview/readback artifacts locally before applying.

Lifecycle writes use `lifecycle-preview` then `lifecycle-apply --preview-dir PATH`.

Comment writes: read `comments` first, then `comment-create`, `comment-reply`, or `comment-resolve` with the retained comments artifact.

## Helper

```sh
node skills/confluence/scripts/confluence.js help
node skills/confluence/scripts/confluence.js doctor
```

## ADF editing notes

- Updates use `atlas_doc_format` (ADF), not storage HTML or Markdown as authoring input.
- `--scope full` replaces the whole document; on non-empty pages with opaque Confluence content, full replacement must preserve opaque fingerprints.
- `--scope heading-section --heading "Exact Heading"` requires a unique heading match.
- Uploaded images: `upload-image` or embed through supported ADF media nodes after upload.

## Data and privacy

- Commands write local artifacts only under directories you pass (`--output-dir`, `--artifacts-dir`, preview directories).
- No background services, hidden global state, telemetry, or credential storage beyond environment variables for the current process.
