## 1. Rules first

Every rule here is from the `work-timeline` design review. R11-R14, R18 and R19
have no fallback: the first commit that spawns a process has them, or it does
not land.

- [ ] 1.1 One module imports `node:child_process`; a test asserts that by
      scanning `packages/*/src/**` (R19)
- [ ] 1.2 Run git with its own configuration disabled: `--no-pager`,
      `--no-textconv`, `--no-ext-diff`, `--attributes-source=`, and `-c`
      overrides for every config key git can execute (R11)
- [ ] 1.3 Drop the host environment: `GIT_CONFIG_NOSYSTEM`, null config files, no
      inherited `HOME`, no terminal prompt, no credential helper, no external
      protocol — which is also what keeps "no network calls" literally true (R11)
- [ ] 1.4 Build the line spec from validated integers only, never by
      interpolating repo text, and never construct `-L`'s `/regex/` form (R12)
- [ ] 1.5 Re-check the change id against `isCapabilityName`'s single-segment rule
      rather than trusting the model (R12)
- [ ] 1.6 Confine git with `--git-dir` to a `.git` that lstats as a real
      directory, or run nothing at all (R13)
- [ ] 1.7 `spawn` with an argument array, `shell: false` stated explicitly,
      `windowsHide`, and one cached `ENOENT` when git is absent (R14)

## 2. Bound it
- [ ] 2.1 Cap commits per task with `--max-count` (R18)
- [ ] 2.2 Cap stdout bytes and kill the child when it is exceeded (R18)
- [ ] 2.3 Time each invocation out and kill it, reporting "not looked up" (R18)
- [ ] 2.4 Look up lazily, only for a task the user expanded, with a concurrency
      cap and a cache keyed on the task and HEAD (R18)
- [ ] 2.5 Truncate with a warning naming the count; never throw, never show a
      short list as if it were complete (R18, R4)

## 3. Show it
- [ ] 3.1 Show shortened SHAs on the task, cleaned of invisible characters, and
      say plainly when there are none or the lookup did not run (R17, R6)
- [ ] 3.2 Say "git not found" or "no git history for this plan folder" rather
      than showing nothing

## 4. Prove it
- [ ] 4.1 Test the argv: config execution flags present, host environment absent
- [ ] 4.2 Test that a committed diff driver does not execute on a line lookup
- [ ] 4.3 Test that a repo-local `core.fsmonitor` does not execute
- [ ] 4.4 Test that an invalid line number spawns no process at all
- [ ] 4.5 Test that a change id that is not one path segment gets no lookup
- [ ] 4.6 Test that no `-L` value ever contains a slash before its colon
- [ ] 4.7 Test that a plan folder inside another repo reports no history, and
      shows no commit from the enclosing one
- [ ] 4.8 Test that a `.git` which is a file or a link is refused
- [ ] 4.9 Test that git is never spawned through a shell, by scanning the build
- [ ] 4.10 Test the output, time and count caps, each killing the child
- [ ] 4.11 Test that a refresh fans out no processes, and a second at the same
      HEAD re-uses the cache
- [ ] 4.12 Test that commit text is cleaned and the SHA shortened
- [ ] 4.13 Test that nothing outside `.specsquad/` is written (R10)
