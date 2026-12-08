# Agents

**SpecSquad: Set Up Agents** writes one Claude Code subagent per tier to `.claude/agents/specsquad-<tier>.md`, plus `specsquad-reviewer`. Each file carries the tier's model and effort, so a task dispatched to `specsquad-heavy` runs with the heavy settings.

You see the list of files to write or remove before anything changes. Run it again whenever you change the tiers.
