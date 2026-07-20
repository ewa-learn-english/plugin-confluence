import { fileURLToPath } from 'node:url';
import path from 'node:path';

const scriptPath = fileURLToPath(new URL('./confluence.js', import.meta.url));

export const usage = `Usage:
  node ${scriptPath} doctor
  node ${scriptPath} read-url URL --output-dir PATH
  node ${scriptPath} read-page PAGE_ID --space SPACE --output-dir PATH
  node ${scriptPath} tree PAGE_ID|URL [--space SPACE] [--ancestors-limit COUNT] [--children-limit COUNT] [--nearby-limit COUNT] [--output-dir PATH]
  node ${scriptPath} search --query QUERY [--space SPACE] [--limit COUNT] [--output-dir PATH]
  node ${scriptPath} attachments PAGE_ID --space SPACE --output-dir PATH
  node ${scriptPath} comments PAGE_ID|URL [--space SPACE] --output-dir PATH
  node ${scriptPath} comment-create PAGE_ID|URL [--space SPACE] --body-text TEXT|--body-file PATH [--body-format storage|atlas_doc_format] --output-dir PATH
  node ${scriptPath} comment-reply PAGE_ID|URL [--space SPACE] --parent-comment-id COMMENT_ID --comments-artifact PATH --body-text TEXT|--body-file PATH [--body-format storage|atlas_doc_format] --output-dir PATH
  node ${scriptPath} comment-resolve PAGE_ID|URL [--space SPACE] --kind inline --comment-id COMMENT_ID --expected-current-version VERSION --comments-artifact PATH [--body-format storage|atlas_doc_format] [--message TEXT] --output-dir PATH
  node ${scriptPath} lifecycle-preview PAGE_ID|URL [--space SPACE] --operation OPERATION [...operation args...] --artifacts-dir PATH
  node ${scriptPath} lifecycle-apply --preview-dir PATH
  node ${scriptPath} history PAGE_ID|URL [--space SPACE] [--limit COUNT] [--version VERSION] --output-dir PATH
  node ${scriptPath} upload-image PAGE_ID|URL [--space SPACE] --image PATH --output-dir PATH
  node ${scriptPath} materialize-edit PAGE_ID|URL [--space SPACE] --scope full|heading-section [--heading HEADING] [--heading-level LEVEL] --artifacts-dir PATH
  node ${scriptPath} edit-preview-file --materialize-dir PATH --after PATH [--summary SUMMARY] --artifacts-dir PATH
  node ${scriptPath} edit-show-diff --preview-dir PATH
  node ${scriptPath} edit-apply --preview-dir PATH --artifacts-dir PATH
  node ${scriptPath} apply-file-edit PAGE_ID|URL [--space SPACE] --after PATH --scope full|heading-section [--heading HEADING] [--summary SUMMARY] --immediate --artifacts-dir PATH
  node ${scriptPath} edit-rollback PAGE_ID|URL --range last|last:N|all [--space SPACE] --artifacts-dir PATH
  node ${scriptPath} help

Environment:
  CONFLUENCE_BASE_URL   Confluence Cloud site URL (e.g. https://example.atlassian.net/wiki)
  CONFLUENCE_EMAIL      Atlassian account email
  CONFLUENCE_API_TOKEN  Atlassian API token`;
