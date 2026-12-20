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

const board = readFileSync(fileURLToPath(new URL('../webview/board.ts', import.meta.url)), 'utf8');
const css = readFileSync(fileURLToPath(new URL('../media/board.css', import.meta.url)), 'utf8');
const storyFn = board.slice(board.indexOf('function renderStory'), board.indexOf('function renderCard'));

describe('the Focus control reads as a button, not a pill', () => {
  it('has a filled button surface rather than the pill border it had', () => {
    const rule = css.slice(css.indexOf('.focus-btn {'), css.indexOf('.focus-btn::before'));
    expect(rule).toMatch(/background:\s*var\(--vscode-button-secondaryBackground\)/);
    expect(rule).toMatch(/color:\s*var\(--vscode-button-secondaryForeground\)/);
    expect(rule).not.toMatch(/background:\s*none/);
  });

  it('does not share the status pill’s 10px radius', () => {
    const focus = css.slice(css.indexOf('.focus-btn {'), css.indexOf('.focus-btn::before'));
    const pill = css.slice(css.indexOf('.story-status {'), css.indexOf('.story-status.s-done'));
    expect(pill).toMatch(/border-radius:\s*10px/);
    expect(focus).not.toMatch(/border-radius:\s*10px/);
  });

  it('is visibly larger than the pill beside it', () => {
    const focus = css.slice(css.indexOf('.focus-btn {'), css.indexOf('.focus-btn::before'));
    const size = /font-size:\s*\.(\d+)em/.exec(focus);
    const pillSize = /font-size:\s*\.(\d+)em/.exec(css.slice(css.indexOf('.story-status {'), css.indexOf('.story-status.s-done')));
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
