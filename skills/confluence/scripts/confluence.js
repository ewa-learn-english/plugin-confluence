#!/usr/bin/env node
import { parseArguments, printJson } from './lib/args.js';
import { failurePayload } from './lib/errors.js';
import { usage } from './usage.js';
import { doctorCommand } from './commands/doctor.js';
import {
  readCommentsCommand,
  createFooterCommentCommand,
  replyToFooterCommentCommand,
  resolveCommentCommand,
} from './commands/comments.js';
import { attachmentsCommand } from './commands/attachments.js';
import {
  readUrlCommand,
  readPageCommand,
  searchCommand,
  readPageTreeCommand,
  readHistoryCommand,
} from './commands/read.js';
import {
  materializeEditCommand,
  editPreviewFileCommand,
  editShowDiffCommand,
  editApplyCommand,
  applyFileEditCommand,
  editRollbackCommand,
  lifecyclePreviewCommand,
  lifecycleApplyCommand,
} from './commands/edit.js';
import { uploadImageCommand } from './commands/image.js';

const ERROR_EXIT_CODE = 1;

const fail = (message) => {
  throw new Error(`${message}\n\n${usage}`);
};

const main = async () => {
  const args = parseArguments(process.argv.slice(2));
  if (args.command === 'help' || args.command === undefined) {
    process.stdout.write(`${usage}\n`);
    return;
  }

  const handlers = {
    doctor: () => doctorCommand(),
    'read-url': () => readUrlCommand(args, usage),
    'read-page': () => readPageCommand(args, usage),
    tree: () => readPageTreeCommand(args, usage),
    search: () => searchCommand(args, usage),
    attachments: () => attachmentsCommand(args, usage),
    comments: () => readCommentsCommand(args, usage),
    'comment-create': () => createFooterCommentCommand(args, usage),
    'comment-reply': () => replyToFooterCommentCommand(args, usage),
    'comment-resolve': () => resolveCommentCommand(args, usage),
    history: () => readHistoryCommand(args, usage),
    'upload-image': () => uploadImageCommand(args, usage),
    'materialize-edit': () => materializeEditCommand(args, usage),
    'edit-preview-file': () => editPreviewFileCommand(args, usage),
    'edit-show-diff': () => editShowDiffCommand(args, usage),
    'edit-apply': () => editApplyCommand(args, usage),
    'apply-file-edit': () => applyFileEditCommand(args, usage),
    'edit-rollback': () => editRollbackCommand(args, usage),
    'lifecycle-preview': () => lifecyclePreviewCommand(args, usage),
    'lifecycle-apply': () => lifecycleApplyCommand(args, usage),
  };

  const handler = handlers[args.command];
  if (handler === undefined) {
    fail(`Unknown command ${JSON.stringify(args.command)}.`);
  }
  await handler();
};

await main().catch((error) => {
  printJson(failurePayload({ errorMessage: error instanceof Error ? error.message : String(error) }));
  process.exitCode = ERROR_EXIT_CODE;
});
