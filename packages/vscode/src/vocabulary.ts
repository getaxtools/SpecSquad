/**
 * What the board calls each level of an OpenSpec plan.
 *
 * OpenSpec's own words are its own: someone arriving from Azure DevOps or Jira
 * meets "change", "capability" and "section" and has to learn four terms before
 * reading a board, when they already know the shape — an epic holding stories
 * holding tasks.
 *
 * So the user picks, and whichever they pick, OpenSpec's own word is shown
 * beside it. The chosen words are there to teach the format, not to hide it: a
 * board that said only "Epic" would leave someone unable to find the thing on
 * disk. `openspec` stays the default, because a plan folder is OpenSpec's
 * before it is anyone's, and because guessing wrong teaches the wrong words.
 *
 * No vscode imports: the host reads the setting and passes the name in.
 */

/** The levels a plan has. `area` is a capability, which is not a level of the task tree. */
export type Level = 'epic' | 'story' | 'task' | 'area';

/** The three column states a focused story's tasks fall into. */
export type ColumnKey = 'todo' | 'prog' | 'done';

export interface Vocabulary {
  /** Setting value and stable id. */
  id: VocabularyName;
  /** What to call the vocabulary itself, when asking. */
  label: string;
  levels: Record<Level, string>;
  /** Column names for a focused story. */
  columns: Record<ColumnKey, string>;
  /** Names for a change's derived status. Keyed by core's ChangeStatus. */
  status: Record<string, string>;
}

export const VOCABULARY_NAMES = ['openspec', 'ado', 'jira'] as const;
export type VocabularyName = (typeof VOCABULARY_NAMES)[number];

/**
 * OpenSpec's own words, and the default.
 *
 * The status names are the ones core already uses, so a board left on this
 * setting says exactly what `specsquad list` says.
 */
const OPENSPEC: Vocabulary = {
  id: 'openspec',
  label: 'OpenSpec',
  levels: { epic: 'Change', story: 'Section', task: 'Task', area: 'Capability' },
  columns: { todo: 'Not started', prog: 'Started', done: 'Done' },
  status: {
    proposed: 'Proposed',
    ready: 'Ready',
    in_progress: 'In progress',
    review: 'Review',
    done: 'Done',
    archived: 'Archived',
  },
};

const ADO: Vocabulary = {
  id: 'ado',
  label: 'Azure DevOps',
  levels: { epic: 'Epic', story: 'Story', task: 'Task', area: 'Area Path' },
  columns: { todo: 'New', prog: 'Active', done: 'Closed' },
  status: {
    proposed: 'New',
    ready: 'New',
    in_progress: 'Active',
    review: 'Resolved',
    done: 'Closed',
    archived: 'Closed',
  },
};

const JIRA: Vocabulary = {
  id: 'jira',
  label: 'Jira',
  levels: { epic: 'Epic', story: 'Story', task: 'Sub-task', area: 'Component' },
  columns: { todo: 'To Do', prog: 'In Progress', done: 'Done' },
  status: {
    proposed: 'To Do',
    ready: 'To Do',
    in_progress: 'In Progress',
    review: 'In Review',
    done: 'Done',
    archived: 'Done',
  },
};

/**
 * Null-prototype, and looked up with `hasOwn` below: the name comes from a
 * settings file, so `__proto__` and `constructor` would otherwise find an
 * inherited object and slip past the fallback with no levels on it.
 */
const ALL: Record<string, Vocabulary> = Object.assign(Object.create(null) as Record<string, Vocabulary>, {
  openspec: OPENSPEC,
  ado: ADO,
  jira: JIRA,
});

/** Every vocabulary, for the picker. OpenSpec first: it is the default. */
export const VOCABULARIES: Vocabulary[] = [OPENSPEC, ADO, JIRA];

/**
 * The vocabulary for a setting value.
 *
 * Anything unknown falls back to OpenSpec rather than showing blanks: the
 * setting is a string a user or an older version can write, and a board that
 * renders empty labels is worse than one that renders the format's own.
 */
export function vocabulary(name: string | undefined): Vocabulary {
  return (name && Object.hasOwn(ALL, name) && ALL[name]) || OPENSPEC;
}

/**
 * Plural of a level's name.
 *
 * Needed because "Capability" is one of the words: a bare `+ 's'` renders
 * "capabilitys". Only the -y rule is handled, which is enough for every word
 * these three vocabularies use, and a word needing more would be a new case
 * to add here rather than at each call site.
 */
export function plural(word: string): string {
  return /[^aeiou]y$/i.test(word) ? `${word.slice(0, -1)}ies` : `${word}s`;
}

/** OpenSpec's own word for a level, shown beside whatever the user chose. */
export function openSpecTerm(level: Level): string {
  return OPENSPEC.levels[level].toLowerCase();
}

/**
 * How a level is labelled: the chosen word, and OpenSpec's beside it.
 *
 * Returns both rather than one joined string, so a caller can put them in
 * separate elements and style them apart. When the user is already on OpenSpec
 * the two would repeat, so `openSpec` comes back undefined and nothing is shown
 * twice.
 */
export function levelLabel(v: Vocabulary, level: Level): { chosen: string; openSpec?: string } {
  const chosen = v.levels[level];
  const own = OPENSPEC.levels[level];
  return chosen === own ? { chosen } : { chosen, openSpec: own.toLowerCase() };
}

/**
 * A change's status in the chosen words, falling back to core's own name.
 *
 * Guarded like the vocabulary lookup: `status` is typed as a string, so a
 * caller could pass `constructor` or `toString` and get a function back, which
 * would render as `function Object() { [native code] }` in the board. No caller
 * does today — every one passes a value from a closed union — but the signature
 * invites it, and the result goes straight into the page.
 */
export function statusLabel(v: Vocabulary, status: string): string {
  if (Object.hasOwn(v.status, status)) return v.status[status]!;
  if (Object.hasOwn(OPENSPEC.status, status)) return OPENSPEC.status[status]!;
  return status;
}
