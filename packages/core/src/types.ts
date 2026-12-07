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

export interface OpenSpecRepo {
  root: string;
  changes: Change[];
  warnings: ParseWarning[];
}
