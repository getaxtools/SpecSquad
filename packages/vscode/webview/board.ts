/// <reference lib="dom" />
// Webview script. Builds the board with DOM APIs and textContent only:
// repo text never goes through innerHTML.
import type { BoardModel, CardModel, TaskModel } from '../src/model.js';

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void; getState(): unknown; setState(s: unknown): void };
const vscode = acquireVsCodeApi();

type State = { expanded: string[] };
const state: State = (vscode.getState() as State | undefined) ?? { expanded: [] };
const expanded = new Set(state.expanded);
let current: BoardModel | undefined;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function tierClass(tier: string, tiers: string[]): string {
  const i = tiers.indexOf(tier);
  return `tier tier-${i < 0 ? 'x' : Math.min(i, 5)}`;
}

function renderTop(m: BoardModel): void {
  const top = document.getElementById('top')!;
  top.replaceChildren();
  const title = el('h1', undefined, 'SpecSquad');
  const next = el('div', 'next');
  if (m.next) {
    next.append(el('span', 'label', 'Next up'), el('span', 'ref', m.next.ref), el('span', undefined, m.next.text));
    const chip = el('span', tierClass(m.next.tier, m.tiers), `${m.next.tier} · ${m.next.model}/${m.next.effort}`);
    chip.title = `${m.next.reason}\n${m.next.queueReason}`;
    const copy = el('button', 'link', 'Copy ref');
    copy.addEventListener('click', () => vscode.postMessage({ type: 'copy', ref: m.next!.ref }));
    next.append(chip, copy);
  } else {
    next.append(el('span', 'label', 'Nothing ready to run'));
  }
  const refresh = el('button', 'link', 'Refresh');
  refresh.addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
  top.append(title, next, refresh);

  if (m.error) {
    const err = el('div', 'banner error');
    err.append(el('strong', undefined, 'Cannot update the board: '), el('pre', undefined, m.error));
    top.append(err);
  }
  if (m.policySource === 'builtin') top.append(el('div', 'banner info', 'No .specsquad/routing.yaml: using the built-in default policy.'));
  if (m.warnings.length) {
    const det = el('details', 'banner warn');
    det.append(el('summary', undefined, `${m.warnings.length} warning(s)`));
    const ul = el('ul');
    for (const w of m.warnings) ul.append(el('li', undefined, w));
    det.append(ul);
    top.append(det);
  }
}

function renderTask(card: CardModel, t: TaskModel, tiers: string[]): HTMLElement {
  const li = el('li', `task${t.done ? ' done' : ''}${t.next ? ' is-next' : ''}`);
  li.append(el('span', 'check', t.done ? '✓' : '○'));
  const num = el('button', 'link num', t.number || '–');
  num.title = 'Open in tasks.md';
  num.addEventListener('click', () => vscode.postMessage({ type: 'open', dir: card.dir, file: 'tasks', line: t.line }));
  li.append(num, el('span', 'text', t.text));
  const why = `${t.model}, effort ${t.effort}\n${t.source}: ${t.reason}`;
  if (t.done || card.status === 'archived') {
    const chip = el('span', tierClass(t.tier, tiers), t.tier);
    chip.title = why;
    li.append(chip);
  } else {
    // Tier override: pick a tier, or go back to what the policy decides.
    const select = el('select', tierClass(t.tier, tiers));
    select.title = why;
    select.setAttribute('aria-label', `Tier for ${t.ref}`);
    for (const tier of tiers) {
      const opt = el('option', undefined, tier);
      opt.value = tier;
      opt.selected = tier === t.tier;
      select.append(opt);
    }
    if (t.source === 'override') {
      const opt = el('option', undefined, '↺ use policy');
      opt.value = '';
      select.append(opt);
    }
    select.addEventListener('change', () => {
      select.disabled = true;
      vscode.postMessage({ type: 'override', key: t.key, tier: select.value || null });
    });
    li.append(select);
  }
  if (t.source === 'override' || t.source === 'hint') {
    const src = el('span', 'source', t.source);
    if (t.overriddenBy) src.title = `by ${t.overriddenBy}${t.overriddenAt ? ` at ${t.overriddenAt}` : ''}`;
    li.append(src);
  }
  return li;
}

function renderCard(card: CardModel, tiers: string[]): HTMLElement {
  const box = el('article', 'card');
  box.dataset.dir = card.dir;
  const head = el('button', 'card-head');
  head.setAttribute('aria-expanded', String(expanded.has(card.dir)));
  head.append(el('span', 'card-title', card.id));
  if (card.total) head.append(el('span', 'count', `${card.done}/${card.total}`));
  head.addEventListener('click', () => {
    if (expanded.has(card.dir)) expanded.delete(card.dir);
    else expanded.add(card.dir);
    vscode.setState({ expanded: [...expanded] } satisfies State);
    vscode.postMessage({ type: 'expand', dirs: [...expanded] });
    render();
  });
  box.append(head);

  if (card.total) {
    const bar = el('div', 'bar');
    const fill = el('div', 'fill');
    fill.style.width = `${Math.round((card.done / card.total) * 100)}%`;
    bar.append(fill);
    box.append(bar);
  }
  const meta = el('div', 'meta');
  for (const tag of card.tags) meta.append(el('span', 'tag', tag));
  for (const [tier, n] of Object.entries(card.tierCounts)) meta.append(el('span', tierClass(tier, tiers), `${n} ${tier}`));
  if (card.archivedAt) meta.append(el('span', 'date', card.archivedAt));
  if (meta.childElementCount) box.append(meta);

  if (expanded.has(card.dir)) {
    const files = el('div', 'files');
    for (const f of card.files) {
      const b = el('button', 'link', f.label);
      b.addEventListener('click', () => vscode.postMessage({ type: 'open', dir: card.dir, file: f.kind, ...(f.capability ? { capability: f.capability } : {}) }));
      files.append(b);
    }
    box.append(files);
    let section = '';
    let list: HTMLElement | undefined;
    for (const t of card.tasks) {
      if (!list || t.section !== section) {
        section = t.section;
        if (section) box.append(el('div', 'section', section));
        list = el('ul', 'tasks');
        box.append(list);
      }
      list.append(renderTask(card, t, tiers));
    }
    if (!card.tasksLoaded && card.total) box.append(el('div', 'empty', 'Loading tasks…'));
    else if (!card.tasks.length) box.append(el('div', 'empty', 'No tasks yet.'));
  }
  return box;
}

function render(): void {
  if (!current) return;
  renderTop(current);
  const board = document.getElementById('board')!;
  board.replaceChildren();
  for (const col of current.columns) {
    const section = el('section', `column col-${col.status}`);
    const h = el('h2');
    h.append(el('span', undefined, col.label), el('span', 'count', String(col.cards.length + col.hidden)));
    section.append(h);
    for (const card of col.cards) section.append(renderCard(card, current.tiers));
    if (col.hidden) section.append(el('div', 'empty', `+${col.hidden} older`));
    if (!col.cards.length) section.append(el('div', 'empty', '—'));
    board.append(section);
  }
}

window.addEventListener('message', (e: MessageEvent) => {
  const data = e.data as { type?: string; model?: BoardModel };
  if (data?.type === 'model' && data.model) {
    current = data.model;
    render();
  }
});

vscode.postMessage({ type: 'expand', dirs: [...expanded] });
vscode.postMessage({ type: 'ready' });
