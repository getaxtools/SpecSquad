/**
 * Messages from the webview are untrusted. Validate shape, then resolve every
 * file to open from the board model, never from a path the webview sent.
 */
import { findTask, isCapabilityName, taskRef, type Project } from '@specsquad/core';
import type { BoardModel, FileKind } from './model.js';
import { VOCABULARY_NAMES } from './vocabulary.js';

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'open'; dir: string; file: FileKind; capability?: string; line?: number }
  /**
   * Open a merged capability's spec.md, at a line. A separate message from
   * `open` because a merged capability has no change folder, so there is no
   * `dir` to look it up by; see rule R1 in the change's design.md.
   */
  | { type: 'openCapability'; capability: string; line?: number }
  | { type: 'copy'; ref: string }
  | { type: 'expand'; dirs: string[]; all?: boolean; finished?: boolean }
  | { type: 'override'; key: string; tier: string | null }
  /**
   * Change which words the board uses. The id is checked against the
   * vocabularies SpecSquad ships, so the webview can never name an arbitrary
   * value for the host to write into the user's settings.
   */
  | { type: 'setVocabulary'; id: string }
  | { type: 'action'; id: DashboardAction };

export const MAX_EXPANDED = 500;

/**
 * Toolbar buttons the dashboard may trigger. Each maps to a fixed command in the host;
 * the webview never names a command itself.
 */
export const DASHBOARD_ACTIONS = ['routingRules', 'setUpAgents', 'usage', 'openFolder', 'getStarted'] as const;
export type DashboardAction = (typeof DASHBOARD_ACTIONS)[number];

const FILE_KINDS: readonly FileKind[] = ['proposal', 'design', 'tasks', 'spec'];
const isStr = (v: unknown, max = 300): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

export function parseMessage(raw: unknown): WebviewMessage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case 'ready':
    case 'refresh':
      return { type: m.type };
    case 'open': {
      if (!isStr(m.dir) || !FILE_KINDS.includes(m.file as FileKind)) return undefined;
      const msg: WebviewMessage = { type: 'open', dir: m.dir, file: m.file as FileKind };
      if (m.capability !== undefined) {
        if (!isStr(m.capability, 100)) return undefined;
        msg.capability = m.capability;
      }
      if (m.line !== undefined) {
        if (typeof m.line !== 'number' || !Number.isInteger(m.line) || m.line < 1 || m.line > 1_000_000) return undefined;
        msg.line = m.line;
      }
      return msg;
    }
    case 'openCapability': {
      // The name is only ever matched against the list the host sent; it is
      // never joined onto a path. The length cap is generous enough for any
      // real folder name and small enough that a huge string is refused here.
      if (!isStr(m.capability, 300)) return undefined;
      const msg: WebviewMessage = { type: 'openCapability', capability: m.capability };
      if (m.line !== undefined) {
        if (typeof m.line !== 'number' || !Number.isInteger(m.line) || m.line < 1 || m.line > 1_000_000) return undefined;
        msg.line = m.line;
      }
      return msg;
    }
    case 'copy':
      return isStr(m.ref, 250) ? { type: 'copy', ref: m.ref } : undefined;
    case 'expand':
      if (!Array.isArray(m.dirs) || m.dirs.length > MAX_EXPANDED || !m.dirs.every((d) => isStr(d))) return undefined;
      if (m.all !== undefined && typeof m.all !== 'boolean') return undefined;
      if (m.finished !== undefined && typeof m.finished !== 'boolean') return undefined;
      return { type: 'expand', dirs: [...new Set(m.dirs as string[])], ...(m.all ? { all: true } : {}), ...(m.all && m.finished ? { finished: true } : {}) };
    case 'action': {
      const id = m.id; // read once: what is checked is what is returned
      return (DASHBOARD_ACTIONS as readonly unknown[]).includes(id) ? { type: 'action', id: id as DashboardAction } : undefined;
    }
    case 'setVocabulary': {
      const id = m.id; // read once: what is checked is what is returned
      return (VOCABULARY_NAMES as readonly unknown[]).includes(id) ? { type: 'setVocabulary', id: id as string } : undefined;
    }
    case 'override':
      if (!isStr(m.key, 250)) return undefined;
      if (m.tier !== null && !(isStr(m.tier, 32) && /^[a-z][a-z0-9-]{0,31}$/.test(m.tier))) return undefined;
      return { type: 'override', key: m.key, tier: m.tier };
    default:
      return undefined;
  }
}

/**
 * Repo-relative path of a merged capability's spec.md, or undefined when the
 * current model does not list that capability.
 *
 * Rule R1: the path comes from the capability record the host already holds,
 * found by an exact match on the on-disk name. Nothing from the message is ever
 * joined onto a path, so a name like `../../../etc/passwd` matches no record
 * and the request is simply dropped.
 */
export function resolveCapabilityTarget(model: BoardModel, msg: Extract<WebviewMessage, { type: 'openCapability' }>): string | undefined {
  const cap = model.capabilities.find((c) => c.name === msg.capability);
  if (!cap) return undefined;
  // A proposed-only capability has no openspec/specs/<name>/spec.md to open.
  // Refused here and not merely left unlinked in the view: the host must not
  // depend on the webview declining to ask (R1).
  if (cap.proposedOnly) return undefined;
  // Checked here, not assumed from where the name came: a merged capability was
  // already filtered by `loadSpecs`, but a proposed-only one is a change's own
  // specs/ folder name, which that filter never saw. Re-running the check means
  // the invariant holds whatever a later refactor puts on the model, rather than
  // leaving isPathInside — a backstop, by R1 — as the only control.
  if (!isCapabilityName(cap.name)) return undefined;
  return `openspec/specs/${cap.name}/spec.md`;
}

/**
 * Repo-relative path (forward slashes) for an open request, or undefined if
 * the board does not show that change/file. The change dir and capability
 * must both come from the current model.
 */
export function resolveOpenTarget(model: BoardModel, msg: Extract<WebviewMessage, { type: 'open' }>): string | undefined {
  const card = model.columns.flatMap((c) => c.cards).find((c) => c.dir === msg.dir);
  if (!card) return undefined;
  const link = card.files.find((f) => f.kind === msg.file && (msg.file !== 'spec' || f.capability === msg.capability));
  if (!link) return undefined;
  switch (msg.file) {
    case 'proposal':
      return `${card.dir}/proposal.md`;
    case 'design':
      return `${card.dir}/design.md`;
    case 'tasks':
      return `${card.dir}/tasks.md`;
    case 'spec':
      return `${card.dir}/specs/${link.capability}/spec.md`;
  }
}

/** A copy request is honoured only for exact refs of tasks in the project (not prefixes). */
export function isKnownRef(project: Project | undefined, ref: string): boolean {
  if (!project) return false;
  return project.changes.some((c) => c.tasks.some((t) => taskRef(c.id, t.number, t.key) === ref));
}

/**
 * Validate an override request against the project: the task must exist (exact key, active change)
 * and the tier must be one of the policy's own tiers. Returns the task, or a reason it was refused.
 */
export function checkOverride(project: Project | undefined, msg: Extract<WebviewMessage, { type: 'override' }>): { ok: true; changeId: string; from: string } | { ok: false; reason: string } {
  if (!project) return { ok: false, reason: 'project not loaded' };
  const t = findTask(project, msg.key);
  if (!t || t.key !== msg.key) return { ok: false, reason: 'unknown task' };
  if (project.changes.some((c) => c.archived && c.tasks.includes(t))) return { ok: false, reason: 'task is archived' };
  if (msg.tier !== null && !Object.hasOwn(project.policy.tiers, msg.tier)) return { ok: false, reason: 'unknown tier' };
  return { ok: true, changeId: t.changeId, from: t.routing.tier };
}
