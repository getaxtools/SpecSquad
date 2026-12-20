/**
 * Finished work: changes that are done or archived, grouped by when they
 * finished.
 *
 * Its own file, not model.ts, because the webview bundles for the browser and
 * model.ts imports core, which is Node-only. Everything here is pure data.
 */
import type { CardModel, FileLink } from './model.js';

/**
 * One finished change, as the Finished view lists it.
 *
 * `finishedAt` is the archive folder's date and nothing else. A change that is
 * done but never archived carries no date at all, because OpenSpec records a
 * tick and not when it happened: `tasks.md` has no timestamps, and a decisions
 * record marks a dispatch rather than a completion. Inventing a date from file
 * mtimes or git would be a guess shown as a fact, so the view says "no date
 * recorded" instead.
 */
export interface FinishedCard {
  dir: string;
  id: string;
  /** 'archived' for a change in changes/archive/, 'done' for one still in changes/. */
  kind: 'archived' | 'done';
  done: number;
  total: number;
  tags: string[];
  /** YYYY-MM-DD from the archive folder name; absent when nothing recorded it. */
  finishedAt?: string;
  /**
   * The files this change actually has, copied from its card.
   *
   * Carried so the view links only what the host can resolve: a change archived
   * without a `proposal.md` has nothing to open, and a link that silently does
   * nothing is worse than no link.
   */
  files: FileLink[];
}

/**
 * A heading in the Finished view: one date, or the one bucket for undated work.
 *
 * `date` is absent on the undated group. It sorts last, so a repo with a mix
 * shows what it knows first and what it does not know at the bottom, rather
 * than interleaving guesses with facts.
 */
export interface FinishedGroup {
  /** YYYY-MM-DD, or absent for changes with no recorded date. */
  date?: string;
  cards: FinishedCard[];
}

/**
 * Most finished changes sent to the webview.
 *
 * `changes/archive/` is the one folder that grows without bound in ordinary
 * use, and every model update serialises this list whichever view is open. So
 * it is capped and the remainder is counted, like `MAX_TASKS_SENT`, rather than
 * left to grow until a long-lived repo stalls the page.
 */
export const MAX_FINISHED_SENT = 400;

/**
 * Group finished changes for the Finished view, newest first.
 *
 * Both kinds are included, because a repo that follows this project's own
 * advice records finished work in git rather than re-telling it as archive
 * folders: such a repo archives nothing and would otherwise show an empty
 * Finished view while holding completed changes.
 *
 * Within a group, and across the whole undated group, changes sort by id, so
 * the order is stable from one load to the next.
 *
 * Capped at `limit`: the newest are kept and the oldest dropped. The caller
 * reports the remainder; see `countAllFinished`.
 */
export function toFinished(cards: readonly CardModel[], limit = MAX_FINISHED_SENT): FinishedGroup[] {
  const finished: FinishedCard[] = [];
  for (const c of cards) {
    if (c.status !== 'done' && c.status !== 'archived') continue;
    const f: FinishedCard = {
      dir: c.dir,
      id: c.id,
      kind: c.status === 'archived' ? 'archived' : 'done',
      done: c.done,
      total: c.total,
      // Copied, not shared: a FinishedCard is handed to a renderer, and a
      // renderer that sorted this array in place would reorder the tags on the
      // card the board is still drawing from.
      tags: [...c.tags],
      files: [...c.files],
    };
    if (c.archivedAt) f.finishedAt = c.archivedAt;
    finished.push(f);
  }

  const byDate = new Map<string, FinishedCard[]>();
  const undated: FinishedCard[] = [];
  for (const f of finished) {
    if (f.finishedAt === undefined) {
      undated.push(f);
      continue;
    }
    const bucket = byDate.get(f.finishedAt);
    if (bucket) bucket.push(f);
    else byDate.set(f.finishedAt, [f]);
  }

  const groups: FinishedGroup[] = [...byDate.entries()]
    // Dates are YYYY-MM-DD, so string order is date order; newest first.
    .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
    .map(([date, cs]) => ({ date, cards: cs.sort((a, b) => a.id.localeCompare(b.id)) }));
  if (undated.length) groups.push({ cards: undated.sort((a, b) => a.id.localeCompare(b.id)) });
  return capFinished(groups, limit);
}

/**
 * Keep at most `limit` cards, newest first, dropping whole cards from the end.
 *
 * The groups are already in order, so this keeps the most recent finished work
 * and drops the oldest — which is the right way round for a view that answers
 * "what shipped lately". `countFinished` plus the caller's own total is how the
 * view says how many it left out.
 */
function capFinished(groups: FinishedGroup[], limit: number): FinishedGroup[] {
  if (limit < 0) return [];
  let left = limit;
  const out: FinishedGroup[] = [];
  for (const g of groups) {
    if (left <= 0) break;
    const cards = g.cards.slice(0, left);
    left -= cards.length;
    out.push(g.date === undefined ? { cards } : { date: g.date, cards });
  }
  return out;
}

/** How many of `cards` are finished at all, capped or not, for the view's "not shown" line. */
export function countAllFinished(cards: readonly CardModel[]): number {
  let n = 0;
  for (const c of cards) if (c.status === 'done' || c.status === 'archived') n++;
  return n;
}

/** How many finished changes a grouping holds, for the view's own heading. */
export function countFinished(groups: readonly FinishedGroup[]): number {
  let n = 0;
  for (const g of groups) n += g.cards.length;
  return n;
}
