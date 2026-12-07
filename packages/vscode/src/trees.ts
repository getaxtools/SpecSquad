import * as vscode from 'vscode';
import type { Project, RecentItem } from '@specsquad/core';
import { taskRef } from './model.js';

class Item extends vscode.TreeItem {}

export class NextUpProvider implements vscode.TreeDataProvider<Item> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private items: Item[] = [];

  constructor(private readonly root: string) {}

  update(project: Project | undefined): void {
    this.items = (project?.queue ?? []).map((q) => {
      const t = q.task;
      const item = new Item(`${taskRef(q.changeId, t.number, t.key)}  ${t.text}`);
      item.description = `${t.routing.tier} · ${t.routing.model}/${t.routing.effort}`;
      const tip = new vscode.MarkdownString();
      tip.appendText(`${t.text}\n\nTier: ${t.routing.tier} (${t.routing.model}, effort ${t.routing.effort})\nWhy this tier: ${t.routing.reason}\nWhy now: ${q.reason}`);
      item.tooltip = tip;
      item.iconPath = new vscode.ThemeIcon(q.rank === 1 ? 'play-circle' : 'circle-outline');
      const change = project!.changes.find((c) => c.id === q.changeId && !c.archived);
      if (change) item.command = { command: 'specsquad.openTask', title: 'Open task', arguments: [`${change.dir}/tasks.md`, t.line] };
      return item;
    });
    this.emitter.fire();
  }

  getTreeItem(e: Item): Item {
    return e;
  }

  getChildren(): Item[] {
    return this.items;
  }
}

const ICONS: Record<RecentItem['kind'], string> = { completed: 'pass', run: 'run', review: 'eye', archived: 'archive' };

export class RecentProvider implements vscode.TreeDataProvider<Item> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private items: Item[] = [];

  update(project: Project | undefined): void {
    this.items = (project?.recent ?? []).map((r) => {
      const item = new Item(r.title);
      item.description = [r.tier, formatWhen(r.ts)].filter(Boolean).join(' · ');
      item.tooltip = [r.title, r.detail, r.ts].filter(Boolean).join('\n');
      item.iconPath = new vscode.ThemeIcon(ICONS[r.kind]);
      return item;
    });
    this.emitter.fire();
  }

  getTreeItem(e: Item): Item {
    return e;
  }

  getChildren(): Item[] {
    return this.items;
  }
}

export function formatWhen(ts: string, now = Date.now()): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(ts)) return ts;
  const t = Date.parse(ts);
  if (Number.isNaN(t)) return '';
  const mins = Math.round((now - t) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(t).toISOString().slice(0, 10);
}
