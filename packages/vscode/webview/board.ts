/// <reference lib="dom" />
// Dashboard webview. Builds the page with DOM APIs and textContent only:
// repo text never goes through innerHTML. Every message is validated by the host.
import type { BoardModel, CardModel, TaskModel } from '../src/model.js';
import { countFinished, toFinished, type FinishedCard } from '../src/finished.js';
import { formatDuration, formatWhen, isDrawable, mergeSpans, timelineScale, toBar, type TimelineScale } from '../src/timeline.js';
import { resolveFocus, toColumns, toStories, type StoryModel } from '../src/stories.js';
import { levelLabel, plural, statusLabel, VOCABULARIES, vocabulary, type Level } from '../src/vocabulary.js';
import type { DashboardAction } from '../src/messages.js';

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void; getState(): unknown; setState(s: unknown): void };
const vscode = acquireVsCodeApi();

type View = 'board' | 'tasks' | 'finished' | 'specs' | 'timeline';
/** The story a user has opened on its own: its change folder and section name. */
interface Focus { dir: string; story: string }
interface State {
  expanded: string[];
  view: View;
  query: string;
  tier: string;
  finished: boolean;
  /** Stories the user collapsed by hand; a finished story starts collapsed anyway. */
  collapsedStories: string[];
  /** The story opened on its own, if any. Kept so a reload lands back on it. */
  focus?: Focus;
}
const saved = (vscode.getState() as Partial<State> | undefined) ?? {};
const state: State = {
  expanded: Array.isArray(saved.expanded) ? saved.expanded.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 300).slice(0, 500) : [],
  view: ['tasks', 'finished', 'specs', 'timeline'].includes(saved.view ?? '') ? (saved.view as View) : 'board',
  query: typeof saved.query === 'string' ? saved.query : '',
  tier: typeof saved.tier === 'string' ? saved.tier : '',
  finished: saved.finished === true,
  collapsedStories: Array.isArray(saved.collapsedStories)
    ? saved.collapsedStories.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 600).slice(0, 2000)
    : [],
};
const collapsedStories = new Set(state.collapsedStories);
/** The words this board speaks; unknown values fall back to OpenSpec's own. */
const vocab = (m: BoardModel) => vocabulary(m.vocabulary);
const expanded = new Set(state.expanded);
/** A focus from stored state is only trusted after its shape is checked. */
const savedFocus = saved.focus;
if (
  savedFocus &&
  typeof savedFocus.dir === 'string' && savedFocus.dir.length > 0 && savedFocus.dir.length <= 300 &&
  typeof savedFocus.story === 'string' && savedFocus.story.length <= 300
) {
  state.focus = { dir: savedFocus.dir, story: savedFocus.story };
  // The focused change must be expanded, or its tasks are never requested and
  // the focus view waits for a load that nobody asked for.
  expanded.add(savedFocus.dir);
}
let current: BoardModel | undefined;

const save = () => vscode.setState({ ...state, expanded: [...expanded], collapsedStories: [...collapsedStories] } satisfies State);
const post = (msg: unknown) => vscode.postMessage(msg);
const action = (id: DashboardAction) => post({ type: 'action', id });

/** Ask the host for the tasks this view needs: all of them for the Tasks view, expanded cards for the Board. */
function requestTasks(): void {
  if (state.view === 'tasks') {
    post({ type: 'expand', dirs: [], all: true, finished: state.finished });
    return;
  }
  // The Finished view lists changes, not their tasks, so it asks for no task
  // bodies at all. It still needs archived changes in the model, and those
  // arrive with every model; only their tasks are withheld until asked for.
  // Neither the Finished nor the Specs view needs task bodies: one lists
  // changes, the other requirements. Both arrive with every model.
  if (state.view === 'finished' || state.view === 'specs') {
    post({ type: 'expand', dirs: [] });
    return;
  }
  // The timeline draws tasks, so it needs them all, finished ones included:
  // a finished task is precisely the one with both ends recorded.
  if (state.view === 'timeline') {
    post({ type: 'expand', dirs: [], all: true, finished: true });
    return;
  }
  post({ type: 'expand', dirs: [...expanded].slice(0, 500) });
}

// ---------- small DOM helpers ----------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(label: string, cls: string, onClick: () => void, title?: string): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  if (title) b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function tierClass(tier: string, tiers: string[]): string {
  const i = tiers.indexOf(tier);
  return `tier tier-${i < 0 ? 'x' : Math.min(i, 5)}`;
}

/* Column and status names come from the chosen vocabulary; the model carries
   its name, and an unknown one has already fallen back to OpenSpec's own. */
const STATUS_ORDER = ['in_progress', 'review', 'ready', 'proposed', 'done', 'archived'];

function pct(done: number, total: number): number {
  return total ? Math.round((done / total) * 100) : 0;
}

function progress(done: number, total: number): HTMLElement {
  const bar = el('div', 'bar');
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', String(total));
  bar.setAttribute('aria-valuenow', String(done));
  const fill = el('div', 'fill');
  fill.style.width = `${pct(done, total)}%`;
  bar.append(fill);
  return bar;
}

// ---------- filters ----------

const q = () => state.query.trim().toLowerCase();

function taskMatches(card: CardModel, t: TaskModel, query: string): boolean {
  if (!state.finished && (t.done || card.status === 'archived')) return false;
  if (state.tier && (t.done || t.tier !== state.tier)) return false;
  if (!query) return true;
  return [t.ref, t.text, t.section, card.id].some((s) => s.toLowerCase().includes(query));
}

function cardMatches(card: CardModel, query: string): boolean {
  if (card.status === 'archived' && !state.finished) return false;
  if (state.tier && !card.tierCounts[state.tier]) return false;
  if (!query) return true;
  if (card.id.toLowerCase().includes(query) || card.tags.some((t) => t.toLowerCase().includes(query))) return true;
  return card.tasks.some((t) => [t.ref, t.text].some((s) => s.toLowerCase().includes(query)));
}

// ---------- header, banners, overview ----------

function renderHeader(m: BoardModel): HTMLElement {
  const header = el('header', 'top');
  const brand = el('div', 'brand');
  brand.append(el('h1', undefined, 'SpecSquad'));
  if (m.project) brand.append(el('span', 'project', m.project));
  if (m.externalRoot) {
    // The plan is not in this window's workspace, so the folder name alone could
    // be any repo's: the full path is shown, and `textContent` keeps it inert.
    const where = el('span', 'external', m.externalRoot);
    where.title = `This plan folder is outside the open workspace:\n${m.externalRoot}`;
    brand.append(where);
  }
  header.append(brand);
  if (m.state === 'ok') {
    const actions = el('div', 'actions');
    actions.append(
      vocabPicker(m),
      button('Routing rules', 'btn secondary', () => action('routingRules'), 'Edit the tiers and rules in .specsquad/routing.yaml'),
      button('Set up agents', 'btn secondary', () => action('setUpAgents'), 'Open one agent file per tier for you to review and save'),
      button('Usage & cost', 'btn secondary', () => action('usage'), 'Tokens and cost per tier and task'),
      button('↻', 'btn icon', () => post({ type: 'refresh' }), 'Refresh'),
    );
    header.append(actions);
  }
  return header;
}

function renderBanners(m: BoardModel): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (m.error) {
    const err = el('div', 'banner error');
    err.append(el('strong', undefined, 'SpecSquad could not read the plan. Showing the last good version.'), el('pre', undefined, m.error));
    out.push(err);
  }
  if (m.state === 'ok' && m.policySource === 'builtin') {
    const info = el('div', 'banner info');
    info.append(el('span', undefined, 'Using the default routing rules. Create your own to choose models and effort per tier.'), button('Create routing rules', 'btn link', () => action('routingRules')));
    out.push(info);
  }
  if (m.warnings.length) {
    const det = el('details', 'banner warn');
    det.append(el('summary', undefined, `${m.warnings.length} warning${m.warnings.length === 1 ? '' : 's'} while reading the plan`));
    const ul = el('ul');
    for (const w of m.warnings) ul.append(el('li', undefined, w));
    det.append(ul);
    out.push(det);
  }
  return out;
}

function stat(label: string, value: string, sub?: string, extra?: HTMLElement): HTMLElement {
  const box = el('div', 'stat');
  box.append(el('div', 'stat-label', label), el('div', 'stat-value', value));
  if (sub) box.append(el('div', 'stat-sub', sub));
  if (extra) box.append(extra);
  return box;
}

function renderStats(m: BoardModel): HTMLElement {
  const s = m.summary;
  const row = el('section', 'stats');
  row.setAttribute('aria-label', 'Summary');
  // Named from the chosen vocabulary, so the summary and the cards below it
  // use the same words. Areas are counted from the capabilities the open
  // changes touch: what is being specified, not only what is being ticked.
  const v = vocab(m);
  const epics = plural(v.levels.epic).toLowerCase();
  const tasksWord = v.levels.task.toLowerCase();
  const tasksPlural = plural(v.levels.task).toLowerCase();
  const areas = new Set(
    m.columns.flatMap((c) => c.cards).filter((c) => c.status !== 'archived').flatMap((c) => c.files.map((f) => f.capability).filter((x): x is string => !!x)),
  );
  row.append(
    stat(`Active ${epics}`, String(s.activeChanges), `${s.inProgress} ${statusLabel(v, 'in_progress').toLowerCase()}`),
    stat(`Open ${tasksPlural}`, String(s.openTasks), areas.size ? `${areas.size} ${(areas.size === 1 ? v.levels.area : plural(v.levels.area)).toLowerCase()} touched` : `${m.tiers.filter((t) => s.byTier[t]).length} tier(s) in use`),
    stat(statusLabel(v, 'done'), `${pct(s.doneTasks, s.totalTasks)}%`, `${s.doneTasks} of ${s.totalTasks} ${tasksPlural}`, progress(s.doneTasks, s.totalTasks)),
    stat(statusLabel(v, 'review'), String(s.inReview), s.inReview ? 'waiting for a passing review' : 'nothing waiting'),
    stat(
      `Finished ${epics}`,
      String(s.finishedChanges),
      s.archivedChanges ? `${s.archivedChanges} archived` : s.finishedChanges ? 'none archived yet' : 'nothing finished yet',
    ),
  );
  return row;
}

function renderNext(m: BoardModel): HTMLElement {
  const box = el('section', 'next');
  box.setAttribute('aria-label', 'Next up');
  const head = el('div', 'next-head');
  head.append(el('span', 'eyebrow', 'Next up'));
  box.append(head);
  const n = m.next;
  if (!n) {
    box.append(el('p', 'muted', 'Nothing is ready to run. Add tasks to a change, or finish a review.'));
    return box;
  }
  head.append(el('span', 'ref', n.ref));
  box.append(el('div', 'next-text', n.text));
  const route = el('div', 'route');
  route.append(el('span', tierClass(n.tier, m.tiers), n.tier), el('span', 'muted', `${n.model} · effort ${n.effort}`));
  box.append(route);
  const why = el('dl', 'why');
  why.append(el('dt', undefined, 'Why this tier'), el('dd', undefined, n.reason), el('dt', undefined, 'Why now'), el('dd', undefined, n.queueReason));
  box.append(why);
  const actions = el('div', 'next-actions');
  actions.append(button('Copy task', 'btn primary', () => post({ type: 'copy', ref: n.ref }), 'Copy the task reference to paste into your coding agent'));
  if (n.dir) actions.append(button('Open in tasks.md', 'btn secondary', () => post({ type: 'open', dir: n.dir, file: 'tasks', line: n.line })));
  box.append(actions);
  return box;
}

function renderTiers(m: BoardModel): HTMLElement {
  const box = el('section', 'tiers');
  box.setAttribute('aria-label', 'Tiers');
  const head = el('div', 'section-head');
  head.append(el('span', 'eyebrow', 'Tiers'), el('span', 'muted', 'click to filter'));
  box.append(head);
  const list = el('div', 'tier-list');
  for (const t of m.tierInfo) {
    const open = m.summary.byTier[t.name] ?? 0;
    const active = state.tier === t.name;
    const b = button('', `tier-item${active ? ' active' : ''}`, () => {
      state.tier = active ? '' : t.name;
      save();
      render();
    });
    b.setAttribute('aria-pressed', String(active));
    b.title = t.description ? `${t.description}\n${t.model}, effort ${t.effort}` : `${t.model}, effort ${t.effort}`;
    b.append(el('span', tierClass(t.name, m.tiers), t.name), el('span', 'tier-model', `${t.model} · ${t.effort}`), el('span', 'tier-count', `${open} open`));
    list.append(b);
  }
  box.append(list);
  return box;
}

/** Enough tabs for any ordinary plan, bounded so a big repo cannot fill the bar. */
const MAX_CHANGE_TABS = 12;

/**
 * The card drawn for each change, so a tab can scroll to it.
 *
 * A map rather than a selector built from `card.dir`: a folder name comes from
 * the repo and can hold a newline, which ends a CSS string and makes
 * `querySelector` throw. Keeping the element sidesteps the quoting entirely.
 * Rebuilt on every render, so it never holds a detached node.
 */
const cardElements = new Map<string, HTMLElement>();

// ---------- toolbar ----------

function renderToolbar(m: BoardModel): HTMLElement {
  const bar = el('nav', 'toolbar');
  const tabs = el('div', 'tabs');
  tabs.setAttribute('role', 'tablist');
  for (const [view, label] of [['board', 'Board'], ['tasks', 'Tasks'], ['finished', 'Finished'], ['specs', 'Specs'], ['timeline', 'Timeline']] as const) {
    const t = button(label, `tab${state.view === view ? ' active' : ''}`, () => {
      if (state.view === view) return;
      state.view = view;
      save();
      requestTasks();
      render();
    });
    t.setAttribute('role', 'tab');
    t.setAttribute('aria-selected', String(state.view === view));
    tabs.append(t);
  }

  // One tab per change, after Board and Tasks. Only worth showing when there is
  // more than one: a single-change repo would be choosing between two tabs that
  // say the same thing. Selecting one opens that change and scrolls to it,
  // rather than becoming a third kind of view to keep in step.
  const cards = m.columns.flatMap((c) => c.cards).filter((c) => c.status !== 'archived');
  if (cards.length > 1) {
    for (const card of cards.slice(0, MAX_CHANGE_TABS)) {
      const open = expanded.has(card.dir) && state.view === 'board' && !state.focus;
      // Not role=tab: several changes can be expanded at once, so none of these
      // is "the selected tab". It is a shortcut that opens a change and scrolls
      // to it, and saying otherwise would mislead a screen reader.
      const t = button(card.id, `tab tab-change${open ? ' active' : ''}`, () => {
        state.view = 'board';
        state.focus = undefined;
        expanded.add(card.dir);
        save();
        requestTasks();
        render();
        cardElements.get(card.dir)?.scrollIntoView({ block: 'nearest' });
      });
      t.setAttribute('aria-expanded', String(open));
      t.title = `${card.id} \u2014 ${card.done}/${card.total} done`;
      t.prepend(el('span', `tab-dot dot-${card.status}`));
      tabs.append(t);
    }
  }

  const search = el('input', 'search');
  search.id = 'search';
  search.type = 'search';
  search.placeholder =
    state.view === 'tasks'
      ? 'Search tasks, refs, changes…'
      : state.view === 'finished'
        ? 'Search finished work…'
        : state.view === 'specs'
          ? 'Search requirements…'
          : state.view === 'timeline'
            ? 'Search the timeline…'
            : 'Search changes and tasks…';
  search.setAttribute('aria-label', 'Search');
  search.value = state.query;
  search.addEventListener('input', () => {
    state.query = search.value;
    save();
    renderView();
  });

  const tier = el('select', 'filter');
  tier.setAttribute('aria-label', 'Filter by tier');
  const all = el('option', undefined, 'All tiers');
  all.value = '';
  tier.append(all);
  for (const t of m.tiers) {
    const o = el('option', undefined, t);
    o.value = t;
    o.selected = t === state.tier;
    tier.append(o);
  }
  tier.addEventListener('change', () => {
    state.tier = tier.value;
    save();
    render();
  });

  bar.append(tabs, search, tier);
  // Only the Tasks view lists individual done tasks, so only it has anything to
  // toggle. The Board no longer draws finished columns at all and the Finished
  // view shows nothing else, so on those two the box would change nothing.
  if (state.view === 'tasks') {
    const finished = el('label', 'toggle');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = state.finished;
    box.addEventListener('change', () => {
      state.finished = box.checked;
      save();
      requestTasks(); // archived tasks are only sent when asked for
      renderView();
    });
    finished.append(box, el('span', undefined, `Show finished ${plural(vocab(m).levels.task).toLowerCase()}`));
    bar.append(finished);
  }
  if (state.query || state.tier) {
    bar.append(
      button('Clear filters', 'btn link', () => {
        state.query = '';
        state.tier = '';
        save();
        render();
      }),
    );
  }
  return bar;
}

// ---------- shared task row pieces ----------

function tierControl(card: CardModel, t: TaskModel, tiers: string[]): HTMLElement {
  const why = `${t.model}, effort ${t.effort}\n${t.source}: ${t.reason}`;
  if (t.done || card.status === 'archived') {
    const chip = el('span', tierClass(t.tier, tiers), t.tier);
    chip.title = why;
    return chip;
  }
  // Tier override: pick a tier, or go back to what the policy decides.
  const select = el('select', tierClass(t.tier, tiers));
  select.title = `${why}\nChange to override the tier for this task.`;
  select.setAttribute('aria-label', `Tier for ${t.ref}`);
  for (const tier of tiers) {
    const opt = el('option', undefined, tier);
    opt.value = tier;
    opt.selected = tier === t.tier;
    select.append(opt);
  }
  if (t.source === 'override') {
    const opt = el('option', undefined, '↺ use rules');
    opt.value = '';
    select.append(opt);
  }
  select.addEventListener('change', () => {
    select.disabled = true;
    post({ type: 'override', key: t.key, tier: select.value || null });
  });
  return select;
}

function sourceBadge(t: TaskModel): HTMLElement | undefined {
  if (t.source !== 'override' && t.source !== 'hint') return undefined;
  const src = el('span', `source source-${t.source}`, t.source === 'override' ? 'pinned' : 'hint');
  src.title = t.source === 'override' ? `Tier pinned${t.overriddenBy ? ` by ${t.overriddenBy}` : ''}${t.overriddenAt ? ` at ${t.overriddenAt}` : ''}` : 'Tier set by a [tier:x] hint in the task text';
  return src;
}

function taskNumber(card: CardModel, t: TaskModel): HTMLElement {
  return button(t.number || '–', 'link num', () => post({ type: 'open', dir: card.dir, file: 'tasks', line: t.line }), 'Open in tasks.md');
}

function fileLinks(card: CardModel): HTMLElement {
  const files = el('div', 'files');
  for (const f of card.files) {
    files.append(button(f.label, 'chip-link', () => post({ type: 'open', dir: card.dir, file: f.kind, ...(f.capability ? { capability: f.capability } : {}) })));
  }
  return files;
}

// ---------- Board view ----------

function renderTaskItem(card: CardModel, t: TaskModel, tiers: string[], nextRef?: string): HTMLElement {
  const li = el('li', `task${t.done ? ' done' : ''}${t.ref === nextRef ? ' is-next' : ''}`);
  li.append(el('span', 'check', t.done ? '✓' : '○'), taskNumber(card, t), el('span', 'text', t.text));
  const badge = sourceBadge(t);
  if (badge) li.append(badge);
  li.append(tierControl(card, t, tiers));
  return li;
}

/**
 * The chip naming a level: the chosen word, and OpenSpec's beside it.
 *
 * Both are shown so the chosen words teach the format rather than hide it: a
 * board saying only "Epic" would leave a reader unable to find the thing on
 * disk. On OpenSpec itself there is nothing to add, so only one word appears.
 */
function levelChip(m: BoardModel, level: Level): HTMLElement {
  const { chosen, openSpec } = levelLabel(vocab(m), level);
  const chip = el('span', `level level-${level}`, chosen.toUpperCase());
  if (openSpec) chip.title = `${chosen} \u2014 OpenSpec calls this a ${openSpec}`;
  return chip;
}

/**
 * One story: a section of tasks.md, with a status of its own.
 *
 * A fully ticked story starts collapsed. That is the point of the grouping: a
 * change of twenty tasks is mostly finished work, and drawing it as struck-out
 * rows under a column saying In progress told the reader the opposite of what
 * had happened. Collapsing is remembered per story, like a card.
 *
 * A story with no heading has no name to show, so its tasks are listed plainly
 * rather than under an empty bar.
 */
function renderStory(card: CardModel, story: StoryModel, m: BoardModel): HTMLElement {
  const wrap = el('div', 'story');
  const list = el('ul', 'tasks');
  const fill = () => {
    for (const t of story.tasks) list.append(renderTaskItem(card, t, m.tiers, m.next?.ref));
  };
  if (!story.name) {
    fill();
    wrap.append(list);
    return wrap;
  }
  const id = `${card.dir}\u0000${story.name}`;
  const open = collapsedStories.has(id) ? false : story.status !== 'done';
  const word = levelLabel(vocab(m), 'story').chosen.toLowerCase();
  const focusStory = () => {
    state.focus = { dir: card.dir, story: story.name };
    expanded.add(card.dir);
    save();
    requestTasks();
    renderView();
  };

  // The caret and the counts expand in place; the title opens the story on its
  // own. Two jobs, so two controls rather than one button doing both: a reader
  // who wants the tasks under this heading clicks the heading.
  const head = el('button', 'story-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(open));
  head.title = open ? 'Collapse' : 'Expand';
  head.append(el('span', 'caret', open ? '\u25be' : '\u25b8'), levelChip(m, 'story'));
  head.append(el('span', 'count', `${story.done}/${story.total}`));
  head.append(el('span', `story-status s-${story.status}`, statusLabel(vocab(m), story.status)));
  head.addEventListener('click', () => {
    const nowOpen = head.getAttribute('aria-expanded') === 'true';
    if (nowOpen) collapsedStories.add(id);
    else collapsedStories.delete(id);
    save();
    renderView();
  });

  const title = el('button', 'story-title-btn');
  title.type = 'button';
  title.title = `Click to focus \u2014 opens this ${word} on its own, with its tasks in columns`;
  title.append(el('span', 'story-title', story.name));
  title.addEventListener('click', focusStory);

  const focusBtn = el('button', 'focus-btn', 'Focus');
  focusBtn.type = 'button';
  focusBtn.title = `Click to focus \u2014 opens this ${word} on its own, with its tasks in columns`;
  focusBtn.addEventListener('click', focusStory);

  const row = el('div', 'story-row');
  row.append(head, title, focusBtn);
  wrap.append(row);
  if (open) {
    fill();
    wrap.append(list);
  }
  return wrap;
}

function renderCard(card: CardModel, m: BoardModel): HTMLElement {
  const open = expanded.has(card.dir);
  const isNext = m.next?.changeId === card.id && card.status !== 'archived';
  const box = el('article', `card${isNext ? ' has-next' : ''}`);
  box.dataset.dir = card.dir;
  cardElements.set(card.dir, box);
  const head = el('button', 'card-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(open));
  head.append(el('span', 'caret', open ? '▾' : '▸'), levelChip(m, 'epic'), el('span', 'card-title', card.id));
  if (card.total) head.append(el('span', 'count', `${card.done}/${card.total}`));
  // Says what the click does and what it reveals: the stories inside are where
  // Focus lives, and nothing on a collapsed card hints that.
  head.title = open
    ? `Collapse ${card.id}`
    : card.total
      ? `Open ${card.id} \u2014 then click a ${levelLabel(vocab(m), 'story').chosen.toLowerCase()} to focus it`
      : `Open ${card.id}`;
  head.addEventListener('click', () => {
    if (open) expanded.delete(card.dir);
    else expanded.add(card.dir);
    save();
    requestTasks();
    renderView();
  });

  // Focus the whole change, not one of its sections: an empty story name.
  // Only where there is something to show — a change with no tasks would
  // focus to three empty columns.
  if (card.total) {
    const epicFocus = el('button', 'focus-btn', 'Focus');
    epicFocus.type = 'button';
    epicFocus.title = `Click to focus — opens ${card.id} on its own, with every task in columns`;
    epicFocus.addEventListener('click', () => {
      state.focus = { dir: card.dir, story: '' };
      expanded.add(card.dir);
      save();
      requestTasks();
      renderView();
    });
    const row = el('div', 'card-head-row');
    row.append(head, epicFocus);
    box.append(row);
  } else {
    box.append(head);
  }
  if (card.total) box.append(progress(card.done, card.total));

  const meta = el('div', 'meta');
  if (isNext) meta.append(el('span', 'badge next-badge', 'next up'));
  // A capability is the area the work belongs to, not a level of the task tree:
  // a change's deltas and its tasks are parallel, so nesting tasks under one
  // would promise a drill-down with nothing behind it. Shown as a chip here.
  const areaName = levelLabel(vocab(m), 'area').chosen;
  for (const a of [...new Set(card.files.flatMap((f) => (f.capability ? [f.capability] : [])))]) {
    const chip = el('span', 'area', a);
    chip.title = `${areaName}: ${a}`;
    meta.append(chip);
  }
  for (const tier of m.tiers) if (card.tierCounts[tier]) meta.append(el('span', tierClass(tier, m.tiers), `${card.tierCounts[tier]} ${tier}`));
  for (const tag of card.tags) meta.append(el('span', 'tag', `#${tag}`));
  if (card.archivedAt) meta.append(el('span', 'date', card.archivedAt));
  if (meta.childElementCount) box.append(meta);

  if (open) {
    box.append(fileLinks(card));
    for (const story of toStories(card.tasks)) {
      box.append(renderStory(card, story, m));
    }
    if (!card.tasksLoaded && card.total) box.append(el('div', 'empty', 'Loading tasks…'));
    else if (!card.total) box.append(el('div', 'empty', 'No tasks yet. Add them to tasks.md.'));
  }
  return box;
}

/**
 * Statuses the board no longer draws: the Finished view holds them, and a
 * horizontal board that ends in two columns of completed work buries the one
 * column a user came to read.
 */
const FINISHED_STATUSES = new Set(['done', 'archived']);

function renderBoard(m: BoardModel): HTMLElement {
  const columns = m.columns.filter((c) => !FINISHED_STATUSES.has(c.status));
  const query = q();
  const filtering = !!(query || state.tier);
  const board = el('div', 'board');
  board.style.gridTemplateColumns = `repeat(${columns.length}, minmax(240px, 1fr))`;
  for (const col of columns) {
    const cards = col.cards.filter((c) => cardMatches(c, query));
    const section = el('section', `column col-${col.status}`);
    const colLabel = statusLabel(vocab(m), col.status);
    section.setAttribute('aria-label', colLabel);
    const h = el('h2');
    h.append(el('span', 'dot'), el('span', undefined, colLabel), el('span', 'count', String(cards.length + (filtering ? 0 : col.hidden))));
    section.append(h);
    for (const card of cards) section.append(renderCard(card, m));
    if (col.hidden && !filtering) section.append(el('div', 'empty', `+${col.hidden} older not shown`));
    if (!cards.length) section.append(el('div', 'empty', filtering ? 'No matches' : emptyText(col.status)));
    board.append(section);
  }
  return board;
}

function emptyText(status: string): string {
  switch (status) {
    case 'proposed':
      return 'No proposals without tasks';
    case 'ready':
      return 'Nothing waiting to start';
    case 'in_progress':
      return 'Nothing in progress';
    case 'review':
      return 'Nothing waiting for review';
    default:
      // Done and archived are not drawn here any more; the Finished view holds
      // them, so this is only ever reached for a status the board does show.
      return 'Nothing here';
  }
}

// ---------- Finished view ----------

/** Shown in place of a date for work nothing recorded a date for. */
const NO_DATE = 'No date recorded';

function renderFinishedCard(f: FinishedCard, m: BoardModel): HTMLElement {
  const v = vocab(m);
  const row = el('article', `fin-card fin-${f.kind}`);
  const head = el('div', 'fin-head');
  // A link only where the host can resolve one. resolveOpenTarget looks the
  // file up in the change's own files, so a change archived without a
  // proposal.md has nothing to open, and a link that silently did nothing would
  // be worse than plain text.
  const proposal = f.files.some((l) => l.kind === 'proposal');
  head.append(
    proposal
      ? button(f.id, 'link fin-id', () => post({ type: 'open', dir: f.dir, file: 'proposal' }), 'Open the proposal')
      : el('span', 'fin-id', f.id),
  );
  // Not statusLabel: Azure DevOps calls both of these "Closed" and Jira calls
  // both "Done", which is right for a status column but useless here, where the
  // whole point is that one of them has left changes/ and carries a date.
  head.append(el('span', `badge badge-${f.kind}`, f.kind === 'archived' ? 'Archived' : statusLabel(v, 'done')));
  row.append(head);

  const meta = el('div', 'fin-meta');
  meta.append(el('span', undefined, `${f.done} of ${f.total} ${plural(v.levels.task).toLowerCase()}`));
  for (const tag of f.tags.slice(0, 6)) meta.append(el('span', 'tag', tag));
  row.append(meta);
  return row;
}

function renderFinished(m: BoardModel): HTMLElement {
  const wrap = el('div', 'finished-view');
  const v = vocab(m);
  const epics = plural(v.levels.epic).toLowerCase();
  const query = q();
  // m.finished, not the columns: the archived column is capped to keep the
  // board narrow, and this view is the only place archived work can be read.
  const groups = m.finished
    .map((g) => ({
      ...g,
      cards: g.cards.filter((f) => !query || f.id.toLowerCase().includes(query) || f.tags.some((t) => t.toLowerCase().includes(query))),
    }))
    .filter((g) => g.cards.length > 0);

  const head = el('header', 'fin-top');
  const total = countFinished(groups);
  head.append(el('h2', undefined, `Finished ${epics}`));
  head.append(el('span', 'count', String(total)));
  wrap.append(head);


  if (!total) {
    wrap.append(
      el(
        'div',
        'empty big',
        query
          ? 'No finished work matches this search.'
          // No article before the chosen word: "A epic" reads wrong, and
          // computing the article for every vocabulary is not worth it.
          : `Nothing is finished yet. Finished work shows up here: ${epics} with every ${v.levels.task.toLowerCase()} ticked and any review passed.`,
      ),
    );
    return wrap;
  }

  // The list is capped, so the view says what it is not showing. Stated whether
  // or not a search is running: a filtered list that looked exhaustive would be
  // the same lie in a smaller frame.
  const notShown = m.finishedTotal - countFinished(m.finished);
  if (notShown > 0) {
    wrap.append(el('p', 'muted fin-note', `${notShown} older finished ${epics} are not shown. Open the archive folders to read them.`));
  }

  // One archived change can hide the fact that the rest were never archived,
  // so the view says plainly where its dates come from.
  if (groups.some((g) => g.date === undefined)) {
    wrap.append(
      el(
        'p',
        'muted fin-note',
        'A date comes from the archive folder it was moved into. Work finished without being archived carries no date, because tasks.md records a tick and not when it happened.',
      ),
    );
  }

  for (const g of groups) {
    const section = el('section', 'fin-group');
    const h = el('h3', 'fin-date');
    h.append(el('span', undefined, g.date ?? NO_DATE));
    h.append(el('span', 'count', String(g.cards.length)));
    section.append(h);
    for (const f of g.cards) section.append(renderFinishedCard(f, m));
    wrap.append(section);
  }
  return wrap;
}

// ---------- Timeline view ----------

/** One row: a label, a track with at most one bar, and what the records say. */
function timelineRow(label: string, depth: number, span: BoardModel['columns'][number]['cards'][number]['span'], scale: TimelineScale | undefined): HTMLElement {
  const row = el('div', `trow trow-d${Math.min(depth, 2)}`);
  row.append(el('div', 'trow-label', label));

  const track = el('div', 'ttrack');
  const bar = span && scale ? toBar(span, scale) : undefined;
  // R17: the geometry is asserted, not trusted. A width of NaN% is dropped by
  // CSS, which would turn a wrong answer into a confident-looking one.
  if (bar && isDrawable(bar)) {
    const fill = el('div', 'tbar');
    fill.style.marginLeft = `${bar.offsetPct}%`;
    fill.style.width = `${bar.widthPct}%`;
    if (span?.finishFromArchive) fill.classList.add('tbar-archive');
    if (span?.outcome === 'fail') fill.classList.add('tbar-fail');
    track.append(fill);
  }
  row.append(track);

  const when = el('div', 'trow-when');
  const started = formatWhen(span?.startedAt);
  // A day, not a time, when the end came from an archive folder (R16).
  const ended = formatWhen(span?.endedAt, span?.finishFromArchive === true);
  const took = formatDuration(span?.durationMs);
  if (!started && !ended) {
    // Listed, not hidden: work nobody timed is still work (4.4).
    when.append(el('span', 'muted', 'Not recorded'));
  } else {
    if (started) when.append(el('span', undefined, `Started ${started}`));
    // A finish that came from an archive folder's name has no recorded start.
    // Saying so is the point of finishFromArchive (R16): without it the row
    // shows a date and an empty track, which reads as a measured span of none.
    else if (span?.finishFromArchive) when.append(el('span', 'muted', 'Start not recorded'));
    if (ended) when.append(el('span', undefined, span?.finishFromArchive ? `Archived ${ended}` : `Closed ${ended}`));
    if (took) when.append(el('span', 'tdur', took));
    else if (started && !ended) when.append(el('span', 'muted', 'Still running'));
  }
  row.append(when);
  return row;
}

function renderTimeline(m: BoardModel): HTMLElement {
  const wrap = el('div', 'timeline-view');
  const v = vocab(m);
  const query = q();
  const cards = m.columns.flatMap((c) => c.cards).filter((c) => cardMatches(c, query));

  const head = el('header', 'fin-top');
  head.append(el('h2', undefined, 'Timeline'), el('span', 'count', String(cards.length)));
  wrap.append(head);

  if (!m.anyTiming) {
    // No chart at all, rather than an empty one: an axis with no bars reads as
    // work that took no time (4.3).
    wrap.append(
      el(
        'div',
        'empty big',
        `Nothing has been timed yet. A tick in tasks.md records that a ${v.levels.task.toLowerCase()} is done and never when, so SpecSquad records the time itself: "specsquad record" marks a start and "specsquad complete" marks the end. Work finished before that leaves no trace, and is listed here as not recorded rather than guessed.`,
      ),
    );
    return wrap;
  }

  // One window for every bar, so rows are comparable with each other.
  const scale = timelineScale([...cards.map((c) => c.span ?? {}), ...cards.flatMap((c) => c.tasks.map((t) => t.span ?? {}))]);
  if (!cards.length) {
    wrap.append(el('div', 'empty big', query ? 'Nothing on the timeline matches this search.' : 'No work to show.'));
    return wrap;
  }

  for (const card of cards) {
    const section = el('section', 'tgroup');
    section.append(timelineRow(card.id, 0, card.span, scale));
    if (!card.tasksLoaded) {
      if (card.total) section.append(el('div', 'empty', 'Loading\u2026'));
      wrap.append(section);
      continue;
    }
    for (const story of toStories(card.tasks)) {
      // A story's own span is the extent of its tasks', so it is drawn from them
      // rather than recorded separately. Every task counts, timed or not: a
      // story is not finished because the one task that was timed finished.
      const storySpan = mergeSpans(story.tasks.map((t) => t.span ?? {}));
      section.append(timelineRow(story.name || 'Ungrouped', 1, storySpan, scale));
      for (const t of story.tasks) section.append(timelineRow(`${t.number || '\u2013'} ${t.text}`, 2, t.span, scale));
    }
    wrap.append(section);
  }
  return wrap;
}

// ---------- Specs view ----------

/** What each delta kind does to a capability, in the words the files use. */
const DELTA_VERB: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {
  added: 'adds',
  modified: 'changes',
  removed: 'removes',
  renamed: 'renames',
});

function renderCapability(c: BoardModel['capabilities'][number], m: BoardModel): HTMLElement {
  const v = vocab(m);
  const box = el('section', 'cap');
  const head = el('header', 'cap-head');
  // The label, never the on-disk name: a name can carry characters that
  // reorder the line around it. The host finds the file by the name instead.
  //
  // A proposed-only capability has no spec.md to open, so it is plain text: a
  // link the host would refuse is worse than no link.
  head.append(
    c.proposedOnly
      ? el('span', 'cap-name', c.label)
      : button(c.label, 'link cap-name', () => post({ type: 'openCapability', capability: c.name }), 'Open the spec'),
    el('span', 'count', String(c.requirements.length + c.truncated)),
    levelChip(m, 'area'),
  );
  if (c.proposedOnly) box.append(el('span', 'badge badge-proposed', 'Proposed'));
  box.append(head);

  // What the open changes propose here, named by change (3.3).
  if (c.deltas.length) {
    const prop = el('ul', 'cap-deltas');
    for (const d of c.deltas.slice(0, 20)) {
      const li = el('li');
      const verb = Object.hasOwn(DELTA_VERB, d.kind) ? DELTA_VERB[d.kind]! : d.kind;
      li.append(
        button(d.changeId, 'link', () => post({ type: 'open', dir: d.dir, file: 'spec', capability: c.name }), 'Open the proposed change to this spec'),
        el('span', 'muted', ` ${verb} ${d.count} ${d.count === 1 ? 'requirement' : 'requirements'}`),
      );
      prop.append(li);
    }
    box.append(prop);
  }

  if (!c.requirements.length) {
    box.append(
      el(
        'div',
        'empty',
        c.proposedOnly
          ? 'Nothing merged here yet. This is new, and exists only in the change above.'
          : c.truncated
            ? `${c.truncated} requirements are not shown here. Open the spec to read them.`
            : 'No requirements written yet.',
      ),
    );
    return box;
  }

  const list = el('ol', 'reqs');
  for (const r of c.requirements) {
    const li = el('li', 'req');
    li.append(button(r.text || '(unnamed requirement)', 'link req-text', () => post({ type: 'openCapability', capability: c.name, line: r.line }), `Open at line ${r.line}`));
    list.append(li);
  }
  box.append(list);
  if (c.truncated) box.append(el('div', 'empty', `${c.truncated} more are not shown. Open the spec to read them.`));
  return box;
}

function renderSpecs(m: BoardModel): HTMLElement {
  const wrap = el('div', 'specs-view');
  const v = vocab(m);
  const areas = plural(v.levels.area).toLowerCase();
  const query = q();
  const caps = m.capabilities.filter(
    (c) => !query || c.label.toLowerCase().includes(query) || c.requirements.some((r) => r.text.toLowerCase().includes(query)),
  );

  const head = el('header', 'fin-top');
  head.append(el('h2', undefined, `Specified ${areas}`), el('span', 'count', String(caps.length)));
  wrap.append(head);

  if (!m.capabilities.length) {
    // An ordinary state, not a failure: specs may all still live in open
    // changes, which is how this project's own repo works (3.4).
    wrap.append(
      el(
        'div',
        'empty big',
        `No merged specs yet. ${plural(v.levels.epic)} propose changes to a spec, and those land in openspec/specs/ once the work is archived — until then the Board shows what each one proposes.`,
      ),
    );
    return wrap;
  }
  if (!caps.length) {
    wrap.append(el('div', 'empty big', 'No requirements match this search.'));
    return wrap;
  }
  for (const c of caps) wrap.append(renderCapability(c, m));
  return wrap;
}

// ---------- Tasks view ----------

function renderTasks(m: BoardModel): HTMLElement {
  const wrap = el('div', 'task-list');
  const cards = m.columns.flatMap((c) => c.cards).sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
  const query = q();
  const nextRef = m.next?.ref;
  let shown = 0;
  let loading = false;
  for (const card of cards) {
    if (card.status === 'archived' && !state.finished) continue;
    if (!card.tasksLoaded) {
      loading ||= card.total > 0;
      continue;
    }
    const tasks = card.tasks.filter((t) => taskMatches(card, t, query));
    if (!tasks.length) continue;
    shown += tasks.length;
    const group = el('section', 'group');
    const head = el('div', 'group-head');
    head.append(el('span', 'group-title', card.id), el('span', `status status-${card.status}`, statusLabel(vocab(m), card.status)), el('span', 'count', `${card.done}/${card.total} done`));
    head.append(fileLinks(card));
    group.append(head);
    const table = el('table', 'tasks-table');
    const tbody = el('tbody');
    for (const t of tasks) {
      const tr = el('tr', `${t.done ? 'done' : ''}${t.ref === nextRef ? ' is-next' : ''}`);
      const c1 = el('td', 'c-check', t.done ? '✓' : '○');
      const c2 = el('td', 'c-num');
      c2.append(taskNumber(card, t));
      const c3 = el('td', 'c-text');
      c3.append(el('div', 'text', t.text));
      if (t.section) c3.append(el('div', 'sub', t.section));
      const c4 = el('td', 'c-route');
      const badge = sourceBadge(t);
      if (badge) c4.append(badge);
      c4.append(tierControl(card, t, m.tiers));
      const c5 = el('td', 'c-model muted', `${t.model} · ${t.effort}`);
      tr.append(c1, c2, c3, c4, c5);
      if (t.ref === nextRef) c3.prepend(el('span', 'badge next-badge', 'next up'));
      tbody.append(tr);
    }
    table.append(tbody);
    group.append(table);
    wrap.append(group);
  }
  if (m.truncated) wrap.append(el('div', 'empty', 'This plan has too many tasks to list at once. Search or filter by tier, or open a change on the Board.'));
  else if (loading) wrap.append(el('div', 'empty', 'Loading tasks…'));
  else if (!shown) wrap.append(el('div', 'empty big', query || state.tier ? 'No tasks match these filters.' : state.finished ? 'No tasks yet.' : `No open tasks. Turn on "Show finished ${plural(vocab(m).levels.task).toLowerCase()}" to see done work.`));
  return wrap;
}

// ---------- getting started ----------

function renderWelcome(): HTMLElement {
  const box = el('section', 'welcome');
  box.append(el('h2', undefined, 'No OpenSpec plan in this folder'));
  box.append(el('p', undefined, 'SpecSquad reads the openspec/ folder of an OpenSpec project, shows every change and task, and routes each task to a model and effort level from your routing rules.'));
  const steps = el('ol');
  steps.append(
    el('li', undefined, 'Open a folder that contains an openspec/ directory, or'),
    el('li', undefined, 'create one in this folder with the OpenSpec CLI: openspec init'),
  );
  box.append(steps);
  box.append(el('p', 'muted', 'SpecSquad picks the plan up as soon as openspec/ appears.'));
  const actions = el('div', 'next-actions');
  actions.append(button('Open Folder…', 'btn primary', () => action('openFolder')), button('Get Started', 'btn secondary', () => action('getStarted')));
  box.append(actions);
  return box;
}

// ---------- render ----------

/**
 * One story on its own: a trail back, and its tasks in three columns.
 *
 * Returns undefined when the story is no longer there — a heading renamed in
 * tasks.md leaves a stored focus naming nothing, and the caller falls back to
 * the board rather than showing an empty pane.
 */
function renderFocus(m: BoardModel, focus: Focus): HTMLElement | undefined {
  const card = m.columns.flatMap((c) => c.cards).find((c) => c.dir === focus.dir);
  const resolved = resolveFocus(card, focus.story);
  // Not loaded yet is not gone: a reload sends every card without tasks, so
  // clearing the focus here would erase the thing the reload was restoring.
  if (resolved.kind === 'loading') return el('div', 'empty', 'Loading tasks\u2026');
  if (resolved.kind === 'gone' || !card) return undefined;
  const story = resolved.story;
  const whole = resolved.whole === true;

  const wrap = el('div', 'focus');
  const trail = el('nav', 'trail');
  trail.setAttribute('aria-label', 'Breadcrumb');
  const back = el('button', 'link-btn', 'All work');
  back.type = 'button';
  back.addEventListener('click', () => {
    state.focus = undefined;
    save();
    renderView();
  });
  const toCard = el('button', 'link-btn', card.id);
  toCard.type = 'button';
  toCard.addEventListener('click', () => {
    state.focus = undefined;
    expanded.add(card.dir);
    save();
    requestTasks();
    renderView();
  });
  // A whole change is its own last crumb; a section sits under its change.
  if (whole) trail.append(back, el('span', 'trail-sep', '\u203a'), el('span', 'trail-here', card.id));
  else trail.append(back, el('span', 'trail-sep', '\u203a'), toCard, el('span', 'trail-sep', '\u203a'), el('span', 'trail-here', story.name));
  wrap.append(trail);

  const head = el('div', 'focus-head');
  head.append(levelChip(m, whole ? 'epic' : 'story'), el('h2', 'focus-title', whole ? card.id : story.name));
  head.append(el('span', `story-status s-${story.status}`, statusLabel(vocab(m), story.status)));
  wrap.append(head);
  const epicWord = levelLabel(vocab(m), 'epic').chosen.toLowerCase();
  wrap.append(el('div', 'muted', whole ? `${story.done} of ${story.total} done \u00b7 every task in this ${epicWord}` : `${story.done} of ${story.total} done \u00b7 in ${card.id}`));
  wrap.append(progress(story.done, story.total));

  const started = new Set(m.startedKeys);
  const cols = toColumns(story.tasks, started);
  const v = vocab(m);
  const board = el('div', 'kanban');
  for (const key of ['todo', 'prog', 'done'] as const) {
    const items = cols[key];
    const col = el('section', `kcol kcol-${key}`);
    const ch = el('div', 'kcol-head');
    ch.append(el('span', 'kcol-name', v.columns[key]), el('span', 'count', String(items.length)));
    col.append(ch);
    const body = el('div', 'kcol-body');
    if (!items.length) {
      // An empty column says what would fill it: "started" is invisible in a
      // repo that has dispatched nothing, which is most of them.
      body.append(el('p', 'kcol-empty', COLUMN_EMPTY[key]));
    }
    for (const t of items) {
      const tc = el('article', `tcard${t.ref === m.next?.ref ? ' has-next' : ''}`);
      const top = el('div', 'tcard-top');
      top.append(levelChip(m, 'task'));
      top.append(taskNumber(card, t));
      if (t.ref === m.next?.ref) top.append(el('span', 'badge next-badge', 'next up'));
      tc.append(top, el('div', 'tcard-text', t.text));
      const foot = el('div', 'tcard-foot');
      const badge = sourceBadge(t);
      if (badge) foot.append(badge);
      foot.append(el('span', 'muted', `${t.tier} \u00b7 ${t.model}`));
      tc.append(foot);
      body.append(tc);
    }
    col.append(body);
    board.append(col);
  }
  wrap.append(board);
  return wrap;
}

/**
 * Pick the words the board uses, without opening Settings.
 *
 * The setting stays the single source of truth: this writes to it, the host
 * reads it back, and the board re-renders from the model. So the picker always
 * shows what is really set, including a change made in Settings directly.
 */
function vocabPicker(m: BoardModel): HTMLElement {
  const wrap = el('label', 'vocab-pick');
  wrap.title = 'Which words the board uses for a change, a section and a task';
  wrap.append(el('span', 'vocab-pick-label', 'Words'));
  const sel = el('select', 'vocab-select') as HTMLSelectElement;
  for (const v of VOCABULARIES) {
    const opt = el('option', undefined, v.label) as HTMLOptionElement;
    opt.value = v.id;
    if (v.id === m.vocabulary) opt.selected = true;
    sel.append(opt);
  }
  sel.addEventListener('change', () => post({ type: 'setVocabulary', id: sel.value }));
  wrap.append(sel);
  return wrap;
}

/**
 * What the words on this board mean, stated once.
 *
 * Only worth showing when the chosen vocabulary is not OpenSpec's own: on
 * OpenSpec every row would say the same word twice. A details element, so it
 * costs a line until someone wants it.
 */
function renderLegend(m: BoardModel): HTMLElement | undefined {
  const v = vocab(m);
  const rows = (['epic', 'story', 'task', 'area'] as Level[])
    .flatMap((lv) => {
      const { chosen, openSpec } = levelLabel(v, lv);
      return openSpec ? [{ lv, chosen, openSpec }] : [];
    });
  if (!rows.length) return undefined;
  const box = el('details', 'legend');
  box.append(el('summary', undefined, `What these words mean (${v.label})`));
  const table = el('table', 'legend-table');
  for (const r of rows) {
    const tr = el('tr');
    const c1 = el('td');
    c1.append(el('span', `level level-${r.lv}`, r.chosen.toUpperCase()));
    tr.append(c1, el('td', 'muted', r.openSpec), el('td', undefined, LEGEND_TEXT[r.lv]));
    table.append(tr);
  }
  box.append(table);
  return box;
}

/**
 * What would put a task in an empty column.
 *
 * Plain words: a reader who has never run SpecSquad does not know what a "run
 * record" is, and the middle column is empty in every repo that has not sent a
 * task to a model — which is most of them.
 */
const COLUMN_EMPTY: Record<'todo' | 'prog' | 'done', string> = {
  todo: 'Every task here has been started or finished.',
  prog: 'No task has been sent to a model yet. One shows here once it is sent and not yet ticked.',
  done: 'Tasks appear here once they are ticked in tasks.md.',
};

const LEGEND_TEXT: Record<Level, string> = {
  epic: 'A folder of proposed work under openspec/changes/.',
  story: 'A heading in tasks.md. Where tasks live.',
  task: 'One checkbox line in tasks.md.',
  area: 'The area of behaviour the work specifies.',
};

function renderView(): void {
  const view = document.getElementById('view');
  if (!view || !current) return;
  // Cards are rebuilt below, so the old elements are about to be detached.
  cardElements.clear();
  if (state.focus) {
    const focused = renderFocus(current, state.focus);
    // A story can go: a heading renamed in tasks.md leaves the focus naming
    // nothing. Fall back to the board rather than showing an empty pane.
    if (focused) {
      view.replaceChildren(focused);
      return;
    }
    state.focus = undefined;
    save();
  }
  const main = state.view === 'tasks' ? renderTasks(current) : state.view === 'finished' ? renderFinished(current) : state.view === 'specs' ? renderSpecs(current) : state.view === 'timeline' ? renderTimeline(current) : renderBoard(current);
  const legend = renderLegend(current);
  view.replaceChildren(...(legend ? [main, legend] : [main]));
}

function render(): void {
  const app = document.getElementById('app');
  if (!app || !current) return;
  const m = current;
  // Keep typing in the search box across re-renders.
  const active = document.activeElement as HTMLInputElement | null;
  const searchFocus = active?.id === 'search' ? [active.selectionStart, active.selectionEnd] : undefined;

  const parts: HTMLElement[] = [renderHeader(m), ...renderBanners(m)];
  if (m.state === 'no-openspec') {
    parts.push(renderWelcome());
  } else {
    const overview = el('div', 'overview');
    const left = el('div', 'overview-main');
    left.append(renderStats(m), renderTiers(m));
    overview.append(left, renderNext(m));
    const view = el('main', 'view');
    view.id = 'view';
    parts.push(overview, renderToolbar(m), view);
  }
  app.replaceChildren(...parts);
  renderView();

  if (searchFocus) {
    const s = document.getElementById('search') as HTMLInputElement | null;
    s?.focus();
    s?.setSelectionRange(searchFocus[0] ?? null, searchFocus[1] ?? null);
  }
}

window.addEventListener('message', (e: MessageEvent) => {
  const data = e.data as { type?: string; model?: BoardModel };
  if (data?.type === 'model' && data.model) {
    const wasWaiting = current?.state === 'no-openspec';
    current = data.model;
    // The plan just appeared: ask again for the tasks this view needs.
    if (wasWaiting && current.state === 'ok') requestTasks();
    render();
  }
});

requestTasks();
post({ type: 'ready' });
