import type { DryRunResult } from './dryrun.js';
import type { UsageReport } from './usage.js';

/** Plain-text renderings shared by the CLI and the VS Code extension. */

export function formatDryRun(res: DryRunResult): string {
  const lines = [`${res.changed.length} of ${res.openTasks} open task(s) would change`];
  for (const c of res.changed) {
    lines.push(`  ${c.ref.padEnd(22)} ${c.from.tier} (${c.from.model}/${c.from.effort}) -> ${c.to.tier} (${c.to.model}/${c.to.effort})  ${c.text}`);
    lines.push(`  ${''.padEnd(22)} now: ${c.to.reason}`);
  }
  const tiers = [...new Set([...Object.keys(res.before), ...Object.keys(res.after)])];
  lines.push('open tasks per tier: ' + tiers.map((t) => `${t} ${res.before[t] ?? 0} -> ${res.after[t] ?? 0}`).join(', '));
  return lines.join('\n');
}

const money = (n?: number) => (n === undefined ? '' : `  $${n.toFixed(2)}`);
const ktok = (n: number) => `${(n / 1000).toFixed(1)}k tok`;

export function formatUsageReport(rep: UsageReport, top = 15): string {
  const lines = [`${rep.runs.length} SpecSquad subagent run(s), ${rep.unlinked} not linked to a task`];
  for (const [tier, t] of Object.entries(rep.byTier)) lines.push(`  ${tier.padEnd(10)} ${String(t.runs).padStart(4)} runs  ${ktok(t.tokens)}${money(t.cost)}`);
  if (rep.belowOpusShare !== undefined) lines.push(`dispatches below Opus: ${Math.round(rep.belowOpusShare * 100)}%`);
  if (rep.byTask.length) lines.push('top tasks:');
  for (const t of rep.byTask.slice(0, top)) lines.push(`  ${t.ref.padEnd(22)} ${t.tier.padEnd(9)} ${ktok(t.totals.tokens)}${money(t.totals.cost)}  ${t.text}`);
  if (!rep.pricesConfigured) lines.push('no prices in routing.yaml: showing tokens only (add a prices: section for cost)');
  return lines.join('\n');
}
