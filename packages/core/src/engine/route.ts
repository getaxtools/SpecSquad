import picomatch from 'picomatch';
import type { Change, Task } from '../types.js';
import type { Policy, Rule } from '../policy/schema.js';

export type RoutingSource = 'override' | 'hint' | 'rule' | 'default';

export interface Routing {
  taskKey: string;
  tier: string;
  model: string;
  effort: string;
  source: RoutingSource;
  ruleIndex?: number;
  reason: string;
}

interface CompiledRule {
  index: number;
  rule: Rule;
  label: string;
  test: (task: Task, change: Change) => string | null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileRule(rule: Rule, index: number): CompiledRule {
  const w = rule.when;
  const checks: ((task: Task, change: Change) => string | null)[] = [];

  if (w.text_any) {
    const words = w.text_any;
    const re = new RegExp(`(?<![A-Za-z0-9])(${words.map(escapeRe).join('|')})(?![A-Za-z0-9])`, 'i');
    checks.push((t) => {
      const m = re.exec(`${t.section}\n${t.text}`);
      return m ? `text matched "${m[1]!.toLowerCase()}"` : null;
    });
  }
  if (w.paths_any) {
    const isMatch = picomatch(w.paths_any, { dot: true, noextglob: true, nobrace: true });
    checks.push((t, c) => {
      const hit = [...t.paths, ...c.designPaths].find((p) => isMatch(p));
      return hit ? `path matched ${hit}` : null;
    });
  }
  if (w.delta_any) {
    const kinds = new Set(w.delta_any);
    checks.push((_t, c) => {
      const d = c.deltas.find((x) => kinds.has(x.kind) && x.count > 0);
      return d ? `change has ${d.kind} requirements (${d.capability})` : null;
    });
  }
  if (w.tag_any) {
    const tags = new Set(w.tag_any.map((x) => x.toLowerCase()));
    checks.push((_t, c) => {
      const tag = c.tags.find((x) => tags.has(x));
      return tag ? `change tagged "${tag}"` : null;
    });
  }
  if (w.size) {
    const s = w.size;
    checks.push((_t, c) => {
      const tasks = c.tasks.length;
      const deltas = c.deltas.reduce((n, d) => n + d.count, 0);
      if (s.min_tasks !== undefined && tasks < s.min_tasks) return null;
      if (s.max_tasks !== undefined && tasks > s.max_tasks) return null;
      if (s.min_deltas !== undefined && deltas < s.min_deltas) return null;
      if (s.max_deltas !== undefined && deltas > s.max_deltas) return null;
      return `change size ${tasks} tasks, ${deltas} deltas`;
    });
  }

  const label = rule.name ? `rule #${index + 1} "${rule.name}"` : `rule #${index + 1}`;
  return {
    index,
    rule,
    label,
    // All conditions in one rule must match (AND); list members are OR.
    test(task, change) {
      const reasons: string[] = [];
      for (const check of checks) {
        const r = check(task, change);
        if (r === null) return null;
        reasons.push(r);
      }
      return reasons.join('; ');
    },
  };
}

export class Router {
  private readonly compiled: CompiledRule[];

  constructor(private readonly policy: Policy) {
    this.compiled = policy.rules.map(compileRule);
  }

  route(task: Task, change: Change, overrideTier?: string): Routing {
    const make = (tier: string, source: RoutingSource, reason: string, ruleIndex?: number): Routing => {
      const t = this.policy.tiers[tier]!;
      const r: Routing = { taskKey: task.key, tier, model: t.model, effort: t.effort, source, reason };
      if (ruleIndex !== undefined) r.ruleIndex = ruleIndex;
      return r;
    };

    if (overrideTier && Object.hasOwn(this.policy.tiers, overrideTier)) {
      return make(overrideTier, 'override', `manual override to ${overrideTier}`);
    }
    if (task.tierHint && Object.hasOwn(this.policy.tiers, task.tierHint)) {
      return make(task.tierHint, 'hint', `task text has [tier:${task.tierHint}]`);
    }
    for (const c of this.compiled) {
      const why = c.test(task, change);
      if (why !== null) return make(c.rule.tier, 'rule', `${c.label} (${c.rule.tier}): ${why}`, c.index);
    }
    return make(this.policy.default, 'default', `no rule matched; policy default ${this.policy.default}`);
  }
}
