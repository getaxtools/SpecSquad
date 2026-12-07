/**
 * Messages from the webview are untrusted. Validate shape, then resolve every
 * file to open from the board model, never from a path the webview sent.
 */
import type { BoardModel, FileKind } from './model.js';

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'open'; dir: string; file: FileKind; capability?: string; line?: number }
  | { type: 'copy'; ref: string };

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
    case 'copy':
      return isStr(m.ref, 250) ? { type: 'copy', ref: m.ref } : undefined;
    default:
      return undefined;
  }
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

/** A copy request is honoured only for refs on the board. */
export function isKnownRef(model: BoardModel, ref: string): boolean {
  return model.columns.some((c) => c.cards.some((card) => card.tasks.some((t) => t.ref === ref)));
}
