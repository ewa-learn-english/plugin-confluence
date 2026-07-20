# plugin-confluence

Standalone Confluence Cloud plugin for **Codex** and **Claude Code**. Read pages, search, inspect history and comments, and apply **preview-first** page edits with version and body-hash safety checks.

## Prerequisites

- Node.js 18+ (built-in `fetch`, ESM, `node:test`)
- Confluence Cloud site access
- Atlassian API token for your account

## Configuration

Set these environment variables (never commit token values):

| Variable | Description |
|----------|-------------|
| `CONFLUENCE_BASE_URL` | Site base URL, e.g. `https://your-domain.atlassian.net/wiki` |
| `CONFLUENCE_EMAIL` | Atlassian account email |
| `CONFLUENCE_API_TOKEN` | API token from Atlassian account settings |

Check configuration without revealing secrets (`doctor` exits non-zero when required variables are missing):

```sh
npm run doctor
```

When working from this repository root:

```sh
node skills/confluence/scripts/confluence.js doctor
```

## Local installation

Run these commands from the **repository root**. Do not point them at nested manifest directories such as `.codex-plugin` or `.claude-plugin`.

### Codex

```sh
codex plugin marketplace add .
codex plugin add plugin-confluence@plugin-confluence
```

Manifest: `.codex-plugin/plugin.json`  
Marketplace catalog: `.agents/plugins/marketplace.json`

Validation (when the Codex validators are available):

```sh
python3 ~/.codex/skills/.system/plugin-creator/scripts/validate_plugin.py .
python3 ~/.codex/skills/.system/skill-creator/scripts/quick_validate.py skills/confluence
```

### Claude Code

```sh
claude plugin marketplace add .
claude plugin install plugin-confluence@plugin-confluence
```

Manifest: `.claude-plugin/plugin.json`  
Marketplace catalog: `.claude-plugin/marketplace.json`

## CLI usage

When the skill is installed, resolve the CLI relative to the loaded skill directory (see `skills/confluence/SKILL.md`). The examples below assume you are at the **repository root**.

Entry point:

```sh
node skills/confluence/scripts/confluence.js help
```

### Read examples

```sh
export CONFLUENCE_BASE_URL="https://example.atlassian.net/wiki"
export CONFLUENCE_EMAIL="you@example.com"
export CONFLUENCE_API_TOKEN="..."

node skills/confluence/scripts/confluence.js read-url \
  "https://example.atlassian.net/wiki/spaces/DEMO/pages/123456/Example" \
  --output-dir ./artifacts/run-1

node skills/confluence/scripts/confluence.js search --query "runbook" --space DEMO --limit 5 --output-dir ./artifacts/run-1

node skills/confluence/scripts/confluence.js tree 123456 --space DEMO --output-dir ./artifacts/run-1
```

### Safe edit example

Preview-first workflow only: `materialize-edit` → `edit-preview-file` → `edit-apply`.

```sh
ARTIFACTS=./artifacts/confluence-edits

node skills/confluence/scripts/confluence.js materialize-edit 123456 --space DEMO \
  --scope heading-section --heading "Implementation" --artifacts-dir "$ARTIFACTS"

# Edit $ARTIFACTS/file-edits/file-.../editable.adf.json, or prepare after.adf.json

node skills/confluence/scripts/confluence.js edit-preview-file \
  --materialize-dir "$ARTIFACTS/file-edits/file-..." \
  --after ./after.adf.json \
  --summary "Update implementation section" \
  --artifacts-dir "$ARTIFACTS"

node skills/confluence/scripts/confluence.js edit-show-diff \
  --preview-dir "$ARTIFACTS/previews/preview-..."

node skills/confluence/scripts/confluence.js edit-apply \
  --preview-dir "$ARTIFACTS/previews/preview-..."
```

Rollback (when the latest applied edit matches current page state):

```sh
node skills/confluence/scripts/confluence.js edit-rollback 123456 --space DEMO \
  --artifacts-dir "$ARTIFACTS" --range last
```

## Safety model

- **Preview-first only** — materialize, preview, then apply; no immediate-apply shortcut.
- **Apply** reads `artifactsDir` from the preview manifest, refetches the live page, requires matching base **version** and **body hash**, validates ADF, publishes one version, then **readback-verifies** the result.
- **Rollback** only restores journaled before-bodies for contiguous applied edits in `--artifacts-dir`.
- **Draft guard** blocks apply/rollback when Confluence has a non-equivalent unpublished draft.
- **No hidden state**: previews, journals, and readback files live only in directories you pass explicitly.

## Data and privacy

- Credentials are read from environment variables for the current process only.
- Command output redacts common secret patterns from HTTP error bodies.
- Artifacts (page JSON, diffs, journals) are written locally under paths you choose; nothing is sent except Confluence REST API calls you invoke.

## Tests

Mocked HTTP fixtures only (no live Confluence):

```sh
npm test
```

## License

MIT — see [LICENSE](LICENSE).
