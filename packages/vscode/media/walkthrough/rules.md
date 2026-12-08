# Routing rules

Routing rules live in `.specsquad/routing.yaml`. **SpecSquad: Routing Rules** creates the file from the default if it does not exist.

```yaml
default: standard
tiers:
  light:    { model: haiku,  effort: low }
  standard: { model: sonnet, effort: medium }
  heavy:    { model: opus,   effort: high }
rules:
  - tier: heavy
    when: { paths_any: ["src/core/**"] }
  - tier: light
    when: { text_any: [docs, readme, typo] }
```

Each task gets the first of: your override from the dashboard, a `[tier:x]` hint in the task text, the first matching rule, or the default.

While you edit, a line at the top of the file says how many open tasks would move to another tier. Click it to see them before you save.
