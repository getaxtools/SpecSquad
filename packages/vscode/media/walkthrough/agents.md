# Agents

**SpecSquad: Set Up Agents** opens one agent file per tier, `.claude/agents/specsquad-<tier>.md`, plus `specsquad-reviewer`. Each file carries the tier's model and effort, so a task given to `specsquad-heavy` runs with the heavy settings.

The files open as unsaved editors. Review them, then save them yourself (**File > Save All**). Nothing is saved until you do. Run it again whenever you change the tiers.
