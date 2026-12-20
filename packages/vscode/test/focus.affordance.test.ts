/**
 * Focus has to look and behave like something you click.
 *
 * It sat beside a status pill at the same size with the same muted colouring,
 * so it read as a third chip. These tests pin the affordance: the button is a
 * button, the heading beside it does the same thing, and both say so on hover.
 *
 * The webview has no DOM library here, so the markup is checked as source text
 * the same way the Specs and Timeline views are.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveFocus } from '../src/stories.js';

const board = readFileSync(fileURLToPath(new URL('../webview/board.ts', import.meta.url)), 'utf8');
const css = readFileSync(fileURLToPath(new URL('../media/board.css', import.meta.url)), 'utf8');

/**
 * One rule's body, found by a selector at the start of a line.
 *
 * Anchored, because a plain `indexOf('.focus-btn {')` also matches
 * `.card-head-row .focus-btn {` and would assert against the wrong rule.
 */
function ruleFor(selector: string): string {
  // Line-anchored: a plain indexOf('.focus-btn {') also matches
  // '.card-head-row .focus-btn {' and would read the wrong rule.
  for (const line of css.split('\n')) {
    const at = line.indexOf('{');
    if (at === -1) continue;
    if (line.slice(0, at).trim() !== selector) continue;
    const close = line.indexOf('}', at);
    if (close !== -1) return line.slice(at + 1, close);
  }
  // A rule spread over several lines: take from the selector to its first '}'.
  const start = new RegExp('(^|\\n)\\s*' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{').exec(css);
  if (!start) return '';
  const from = start.index + start[0].length;
  const to = css.indexOf('}', from);
  return to === -1 ? '' : css.slice(from, to);
}
const storyFn = board.slice(board.indexOf('function renderStory'), board.indexOf('function renderCard'));

describe('the Focus control reads as a button, not a pill', () => {
  it('has a filled button surface rather than the pill border it had', () => {
    const rule = ruleFor('.focus-btn');
    expect(rule).toMatch(/background:\s*var\(--vscode-button-secondaryBackground\)/);
    expect(rule).toMatch(/color:\s*var\(--vscode-button-secondaryForeground\)/);
    expect(rule).not.toMatch(/background:\s*none/);
  });

  it('does not share the status pill’s 10px radius', () => {
    expect(ruleFor('.story-status')).toMatch(/border-radius:\s*10px/);
    expect(ruleFor('.focus-btn')).not.toMatch(/border-radius:\s*10px/);
  });

  it('is visibly larger than the pill beside it', () => {
    const size = /font-size:\s*\.(\d+)em/.exec(ruleFor('.focus-btn'));
    const pillSize = /font-size:\s*\.(\d+)em/.exec(ruleFor('.story-status'));
    expect(size, 'focus-btn font-size').not.toBeNull();
    expect(pillSize, 'story-status font-size').not.toBeNull();
    expect(Number(size![1])).toBeGreaterThan(Number(pillSize![1]));
  });

  it('keeps a visible focus ring, so it is reachable by keyboard', () => {
    expect(css).toMatch(/\.focus-btn:focus-visible\s*\{[^}]*--vscode-focusBorder/);
  });
});

describe('a story can be focused by its heading as well as the button', () => {
  it('builds the title as a button, not a passive span', () => {
    expect(storyFn).toMatch(/const title = el\('button', 'story-title-btn'\)/);
    expect(storyFn).toMatch(/title\.type = 'button'/);
  });

  it('gives the title and the button the same single handler', () => {
    // One function, so the two controls cannot drift apart.
    expect(storyFn).toMatch(/const focusStory = \(\) => \{/);
    expect((storyFn.match(/addEventListener\('click', focusStory\)/g) ?? []).length).toBe(2);
  });

  it('nests no button inside another, which the markup would not allow', () => {
    // The title used to live inside the expand button; it is now a sibling.
    const head = storyFn.slice(storyFn.indexOf("const head = el('button', 'story-head')"), storyFn.indexOf("const title = el('button'"));
    expect(head).not.toMatch(/story-title/);
  });

  it('still expands from the caret and the counts', () => {
    expect(storyFn).toMatch(/head\.addEventListener\('click', \(\) => \{/);
    expect(storyFn).toMatch(/collapsedStories\.(add|delete)/);
  });
});

describe('hovering says what a click will do', () => {
  it('tells the reader to click, in the words they chose', () => {
    // "Click to focus", not "Open this story on its own" — the old wording
    // described the result without saying it was clickable.
    const tips = storyFn.match(/Click to focus/g) ?? [];
    expect(tips.length).toBe(2); // the title and the button
    expect(storyFn).toMatch(/levelLabel\(vocab\(m\), 'story'\)\.chosen\.toLowerCase\(\)/);
  });

  it('says what a collapsed change reveals, since Focus is hidden inside it', () => {
    const cardFn = board.slice(board.indexOf('function renderCard'), board.indexOf('function renderColumn'));
    expect(cardFn).toMatch(/head\.title =/);
    expect(cardFn).toMatch(/to focus it/);
  });

  it('every tooltip is set as a title property, never as markup', () => {
    for (const m of storyFn.matchAll(/\.title = /g)) expect(m[0]).toBe('.title = ');
    expect(storyFn).not.toMatch(/innerHTML|insertAdjacentHTML/);
  });
});

describe('the walkthrough opens the first time SpecSquad runs', () => {
  const ext = readFileSync(fileURLToPath(new URL('../src/extension.ts', import.meta.url)), 'utf8');
  const fn = ext.slice(ext.indexOf('const showWalkthroughOnce'), ext.indexOf('const actions:'));

  it('writes the flag before opening, so a failure cannot re-arm it', () => {
    const update = fn.indexOf('globalState.update(WALKTHROUGH_SHOWN_KEY');
    const open = fn.indexOf('await getStarted()');
    expect(update).toBeGreaterThan(-1);
    expect(open).toBeGreaterThan(update);
  });

  it('returns early when the flag is already set', () => {
    expect(fn).toMatch(/if \(context\.globalState\.get<boolean>\(WALKTHROUGH_SHOWN_KEY\)\) return;/);
  });

  it('keeps the flag in globalState, which a cloned repo cannot write', () => {
    expect(fn).not.toMatch(/workspaceState|getConfiguration/);
    expect(ext).toMatch(/const WALKTHROUGH_SHOWN_KEY = 'specsquad\.walkthroughShown';/);
  });

  it('does not interrupt a workspace that already has a plan', () => {
    // It is called only after `open()` found no session: someone whose folder
    // SpecSquad can read gets the board, not an explainer.
    // The source is CRLF on disk, so match on the marker alone.
    const at = ext.indexOf('if (session) return;');
    expect(at).toBeGreaterThan(-1);
    expect(ext.slice(at)).toMatch(/void showWalkthroughOnce\(\)/);
    expect(ext.slice(0, at)).not.toMatch(/void showWalkthroughOnce\(\)/);
  });

  it('swallows a failure rather than popping an error on a first run', () => {
    expect(fn).toMatch(/catch \{/);
    expect(fn).not.toMatch(/reportError|showErrorMessage/);
  });

  it('opens the walkthrough this extension actually contributes', () => {
    expect(ext).toMatch(/openWalkthrough', WALKTHROUGH/);
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
    const ids: string[] = (manifest.contributes.walkthroughs ?? []).map((w: { id: string }) => w.id);
    const declared = /const WALKTHROUGH = '(.+?)'/.exec(ext)?.[1];
    // Asserted, not guarded: a `if (declared)` would let a refactor that
    // renamed the constant make this test quietly stop checking anything.
    expect(declared).toBeDefined();
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.some((id) => declared!.endsWith(`#${id}`))).toBe(true);
  });
});

describe('nothing is pushed outside the card it belongs to', () => {
  // The Focus button rendered past the card's right border: `.story-head` kept
  // `width: 100%` after it stopped being the whole row, so the row's other
  // children had nowhere to go.
  const rule = ruleFor;

  it('neither heading button claims the full width any more', () => {
    expect(rule('.story-head')).not.toMatch(/width:\s*100%/);
    expect(rule('.card-head')).not.toMatch(/width:\s*100%/);
  });

  it('each row is the full width instead, and may wrap', () => {
    for (const sel of ['.story-row', '.card-head-row']) {
      expect(rule(sel)).toMatch(/width:\s*100%/);
      expect(rule(sel)).toMatch(/flex-wrap:\s*wrap/);
    }
  });

  it('every shrinkable item can shrink below its content', () => {
    // A flex item defaults to `min-width: auto`, which refuses to shrink and
    // is what pushed the button out.
    for (const sel of ['.story-row', '.card-head-row', '.story-row .story-head', '.card-head', '.story-title-btn']) {
      expect(rule(sel), sel).toMatch(/min-width:\s*0/);
    }
  });

  it('the Focus button keeps its size rather than being squeezed', () => {
    expect(ruleFor('.focus-btn')).toMatch(/flex:\s*0 0 auto/);
  });
});

describe('a whole change can be focused, not only a section', () => {
  const cardFn = board.slice(board.indexOf('function renderCard'), board.indexOf('function renderColumn'));

  it('gives the change its own Focus button', () => {
    expect(cardFn).toMatch(/el\('button', 'focus-btn', 'Focus'\)/);
    expect(cardFn).toMatch(/Click to focus/);
  });

  it('asks for the whole change with an empty section name', () => {
    expect(cardFn).toMatch(/state\.focus = \{ dir: card\.dir, story: '' \}/);
  });

  it('offers it only where there are tasks to show', () => {
    // Focusing a change with no tasks would open three empty columns.
    expect(cardFn).toMatch(/if \(card\.total\) \{/);
  });
});

describe('resolveFocus understands a whole change', () => {
  const task = (section: string, done: boolean, n: string) =>
    ({ key: `k${n}`, number: n, text: `t${n}`, section, done, tier: 'light' }) as never;

  it('returns every task of the change, not one section', () => {
    const card = { tasksLoaded: true, tasks: [task('1. A', true, '1.1'), task('1. A', false, '1.2'), task('2. B', false, '2.1')] };
    const r = resolveFocus(card, '');
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.whole).toBe(true);
    expect(r.story.total).toBe(3);
    expect(r.story.done).toBe(1);
    expect(r.story.status).toBe('in_progress');
  });

  it('reads done when every task is ticked, and ready when none is', () => {
    const all = { tasksLoaded: true, tasks: [task('1. A', true, '1.1'), task('1. A', true, '1.2')] };
    const none = { tasksLoaded: true, tasks: [task('1. A', false, '1.1')] };
    expect((resolveFocus(all, '') as { story: { status: string } }).story.status).toBe('done');
    expect((resolveFocus(none, '') as { story: { status: string } }).story.status).toBe('ready');
  });

  it('reads ready, not done, for a change with no tasks at all', () => {
    const r = resolveFocus({ tasksLoaded: true, tasks: [] }, '');
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.story.status).toBe('ready');
    expect(r.story.total).toBe(0);
  });

  it('still waits rather than giving up while the tasks are loading', () => {
    expect(resolveFocus({ tasksLoaded: false, tasks: [] }, '').kind).toBe('loading');
    expect(resolveFocus(undefined, '').kind).toBe('gone');
  });

  it('keeps a named section working, and still reports a missing one gone', () => {
    const card = { tasksLoaded: true, tasks: [task('1. A', true, '1.1')] };
    const named = resolveFocus(card, '1. A');
    expect(named.kind).toBe('ok');
    if (named.kind === 'ok') expect(named.whole).toBeUndefined();
    expect(resolveFocus(card, 'no such section').kind).toBe('gone');
  });

  it('does not copy the card’s task array by reference', () => {
    const tasks = [task('1. A', true, '1.1')];
    const r = resolveFocus({ tasksLoaded: true, tasks }, '');
    if (r.kind !== 'ok') throw new Error('expected ok');
    expect(r.story.tasks).not.toBe(tasks);
    expect(r.story.tasks).toEqual(tasks);
  });
});

describe('the view strip holds views, and nothing else', () => {
  // A tab per change used to sit beside Board and Tasks. It was a jump-to-card
  // shortcut, not a view: it expanded a change and scrolled to it, several
  // could be "open" at once, and on a board where every card already fits it
  // did nothing. Sitting in the view strip it read as a sixth view.
  const tabsFn = board.slice(board.indexOf('function renderToolbar'), board.indexOf("const search = el('input', 'search')"));

  it('renders no per-change tab', () => {
    expect(board).not.toMatch(/tab-change|MAX_CHANGE_TABS|tab-dot/);
  });

  it('leaves no orphaned styles for them', () => {
    expect(css).not.toMatch(/\.tab-change|\.tab-dot/);
  });

  it('does not scroll the board from the view strip', () => {
    expect(tabsFn).not.toMatch(/scrollIntoView/);
  });

  it('still offers every real view', () => {
    for (const v of ['board', 'tasks', 'finished', 'specs', 'timeline']) {
      expect(tabsFn.toLowerCase()).toContain(v);
    }
  });

  it('marks the real views as tabs, since one of them is always selected', () => {
    expect(tabsFn).toMatch(/setAttribute\('role', 'tab'\)/);
    expect(tabsFn).toMatch(/aria-selected/);
  });
});
