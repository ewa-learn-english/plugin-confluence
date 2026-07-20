export const parseArguments = (argv) => {
  const [command, ...rest] = argv;
  const options = {};
  const positionals = [];
  for (let index = 0; index < rest.length; index += 1) {
    const raw = rest[index];
    if (!raw.startsWith('--')) {
      positionals.push(raw);
      continue;
    }
    const option = raw.slice(2);
    const equalsIndex = option.indexOf('=');
    if (equalsIndex !== -1) {
      options[option.slice(0, equalsIndex)] = option.slice(equalsIndex + 1);
      continue;
    }
    const next = rest[index + 1];
    if (index + 1 >= rest.length || next.startsWith('--')) {
      options[option] = true;
      continue;
    }
    options[option] = next;
    index += 1;
  }
  return { command, options, positionals };
};

export const optionalOption = (args, name) => {
  const value = args.options[name];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
};

export const requireOption = (args, name, usage) => {
  const value = optionalOption(args, name);
  if (value === undefined) {
    throw new Error(`Expected --${name}.\n\n${usage}`);
  }
  return value;
};

export const requirePositional = (args, label, usage) =>
  args.positionals[0]?.trim() ?? (() => { throw new Error(`Expected ${label}.\n\n${usage}`); })();

export const requireFlag = (args, name, usage) => {
  if (args.options[name] !== true) {
    throw new Error(`Expected --${name}.\n\n${usage}`);
  }
};

export const optionalPositiveIntegerOption = (args, name, usage) => {
  const value = optionalOption(args, name);
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || String(parsed) !== value) {
    throw new Error(`Expected --${name} to be a positive integer.\n\n${usage}`);
  }
  return parsed;
};

export const optionalSpaceKeys = (args) => {
  const space = optionalOption(args, 'space');
  if (space === undefined) return undefined;
  const values = space.split(',').map((value) => value.trim()).filter((value) => value.length > 0);
  return values.length === 0 ? undefined : values;
};

export const fileEditScopeFromArguments = (args, usage) => {
  const scope = requireOption(args, 'scope', usage);
  if (scope === 'full') return { type: 'full' };
  if (scope === 'heading-section' || scope === 'heading_section') {
    return {
      type: 'heading_section',
      headingText: requireOption(args, 'heading', usage),
      ...(optionalPositiveIntegerOption(args, 'heading-level', usage) === undefined
        ? {}
        : { headingLevel: optionalPositiveIntegerOption(args, 'heading-level', usage) }),
    };
  }
  throw new Error('Expected --scope to be full or heading-section.\n\n' + usage);
};

export const printJson = (value) => {
  process.stdout.write(`${JSON.stringify(value, undefined, 2)}\n`);
};
