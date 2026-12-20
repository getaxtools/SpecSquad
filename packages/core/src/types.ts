export type DeltaKind = 'added' | 'modified' | 'removed' | 'renamed';

export type ChangeStatus = 'proposed' | 'ready' | 'in_progress' | 'review' | 'done' | 'archived';

export interface Task {
  /** Stable id: hash of change id + normalised task text (+ #n for duplicates). */
  key: string;
  changeId: string;
  /** Number as written, e.g. "2.3". Empty when the task has none. */
  number: string;
  section: string;
  text: string;
  done: boolean;
  /** 1-based line in tasks.md. */
  line: number;
  /** File paths named in the task text. */
  paths: string[];
  /** Tier hint written inline as [tier:name], if any. */
  tierHint?: string;
}

export interface DeltaSummary {
  capability: string;
  kind: DeltaKind;
  count: number;
}

export interface Change {
  id: string;
  /** Folder relative to the repo root, with forward slashes. */
  dir: string;
  archived: boolean;
  archivedAt?: string;
  hasProposal: boolean;
  hasDesign: boolean;
  tags: string[];
  /** Paths named in design.md. */
  designPaths: string[];
  deltas: DeltaSummary[];
  tasks: Task[];
}

export interface ParseWarning {
  file: string;
  line?: number;
  message: string;
}

/** One requirement of a merged capability, at the line it is written on. */
export interface Requirement {
  /** The text after `### Requirement:`, trimmed. '' when the heading names nothing. */
  text: string;
  /** 1-based line in the capability's spec.md. */
  line: number;
}

/** One capability under `openspec/specs/`: what it requires today. */
export interface Capability {
  /**
   * The directory name exactly as it is on disk. The lookup key, and the only
   * value a path may be built from.
   */
  name: string;
  /**
   * The same name made safe to show: invisible and direction characters
   * removed, length capped. Never used to build a path, because a cleaned name
   * can name a different folder than the one that was read.
   */
  label: string;
  /** Repo-relative path of the spec.md this came from, for opening it. */
  file: string;
  requirements: Requirement[];
  /** Requirements dropped at `MAX_REQUIREMENTS_PER_CAPABILITY`. */
  truncated: number;
}

export interface OpenSpecRepo {
  root: string;
  changes: Change[];
  /**
   * Capabilities under `openspec/specs/`: what is already agreed, as opposed to
   * what the open changes propose. Empty in a repo with no merged specs, which
   * is an ordinary state and not a parse failure.
   */
  capabilities: Capability[];
  warnings: ParseWarning[];
}
