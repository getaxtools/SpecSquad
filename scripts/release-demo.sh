#!/usr/bin/env bash
# Publishes the listing demo: uncomments the hero image, bumps the version,
# commits, and tags. Run from the repo root once media/demo.gif exists.
#
#   bash scripts/release-demo.sh 0.1.3
#
# Everything is checked before anything is written. The tag is NOT pushed:
# the last step prints the command, so you push it when you are ready.
set -euo pipefail

VERSION="${1:-}"
README=packages/vscode/README.md
ROOT_README=README.md
MANIFEST=packages/vscode/package.json
CHANGELOG=packages/vscode/CHANGELOG.md
GIF=packages/vscode/media/demo.gif

die() { echo "error: $*" >&2; exit 1; }

[[ -n "$VERSION" ]] || die "usage: bash scripts/release-demo.sh <version>   e.g. 0.1.3"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "version must be X.Y.Z, got '$VERSION'"
[[ -f package.json && -d packages/vscode ]] || die "run this from the repo root"

# --- preflight -------------------------------------------------------------

[[ -f "$GIF" ]] || die "$GIF does not exist. Record it first; see docs/demo-gif.md"

size=$(wc -c < "$GIF")
(( size > 0 )) || die "$GIF is empty"
if (( size > 2621440 )); then
  echo "warning: $GIF is $((size/1024)) KB; the listing serves it and over ~2.5 MB visibly stalls." >&2
  read -rp "Continue anyway? [y/N] " ok; [[ "$ok" == y || "$ok" == Y ]] || exit 1
fi
# GIF89a / GIF87a magic
head -c6 "$GIF" | grep -q '^GIF8' || die "$GIF is not a GIF (bad magic bytes)"

git diff --quiet && git diff --cached --quiet || die "working tree is dirty; commit or stash first"
[[ "$(git rev-parse --abbrev-ref HEAD)" == main ]] || die "switch to main first"
git fetch origin --quiet
[[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || die "main is not in sync with origin/main"

git rev-parse -q --verify "refs/tags/vscode-v$VERSION" >/dev/null && die "tag vscode-v$VERSION already exists locally"
git ls-remote --exit-code --tags origin "vscode-v$VERSION" >/dev/null 2>&1 && die "tag vscode-v$VERSION already exists on origin"

for f in "$README" "$ROOT_README"; do
  grep -q 'media/demo.gif' "$f" || die "no demo.gif reference found in $f"
done

echo "preflight OK: $GIF is $((size/1024)) KB, tree clean, main in sync, tag free"

# --- edits -----------------------------------------------------------------

python - "$MANIFEST" "$CHANGELOG" "$VERSION" "$README" "$ROOT_README" <<'PY'
import io, re, sys
manifest, changelog, version = sys.argv[1:4]
readmes = sys.argv[4:]

# Plan every readme edit before writing any of them: a second readme that is
# missing its block must not leave the first one already rewritten.
plans = []
for readme in readmes:
    s = io.open(readme, encoding='utf-8').read()
    m = re.search(r'<!--[^>]*?(!\[[^\]]*\]\([^)]*demo\.gif\))\s*-->', s, re.S)
    if m:
        plans.append((readme, s[:m.start()] + m.group(1) + s[m.end():]))
    elif re.search(r'^!\[[^\]]*\]\([^)]*demo\.gif\)', s, re.M):
        print(f'{readme}: image already uncommented, leaving it')
    else:
        sys.exit(f'{readme}: could not find the commented demo.gif block')

for readme, out in plans:
    io.open(readme, 'w', encoding='utf-8', newline='\n').write(out)
    print(f'{readme}: hero image uncommented')

t = io.open(manifest, encoding='utf-8').read()
old = re.search(r'"version": "([0-9.]+)"', t).group(1)
t = t.replace(f'"version": "{old}"', f'"version": "{version}"', 1)
io.open(manifest, 'w', encoding='utf-8', newline='\n').write(t)
print(f'manifest: {old} -> {version}')

c = io.open(changelog, encoding='utf-8').read()
if f'## {version}' in c:
    print(f'changelog: {version} section already present, leaving it')
else:
    entry = (f"# Changelog\n\n## {version}\n\n"
             "- The listing now opens with a short demo of the board: changes in their "
             "status columns, filtering by tier, and overriding one task's tier.\n")
    c = c.replace("# Changelog\n", entry, 1)
    io.open(changelog, 'w', encoding='utf-8', newline='\n').write(c)
    print(f'changelog: added {version} section')
PY

npm install --package-lock-only --silent
echo "lockfile synced"

# --- verify ----------------------------------------------------------------

npm run build --silent
npm test
npm run package -w specsquad-vscode --silent

python - "$VERSION" <<'PY'
import re, sys, zipfile
version = sys.argv[1]
z = zipfile.ZipFile('packages/vscode/specsquad.vsix')
names = z.namelist()
assert 'extension/media/demo.gif' in names, 'demo.gif is NOT in the vsix'
readme = z.read([n for n in names if n.lower().endswith('readme.md')][0]).decode('utf-8')
live = re.sub(r'<!--.*?-->', '', readme, flags=re.S)
assert 'demo.gif' in live, 'the hero image is still commented out in the packaged readme'
assert live.count('![') == 1, f'expected exactly 1 live image, found {live.count("![")}'
import json
v = json.loads(z.read('extension/package.json').decode('utf-8'))['version']
assert v == version, f'packaged version {v} != {version}'
print(f'vsix OK: demo.gif packaged, hero image live, version {v}')
PY

# --- commit and tag --------------------------------------------------------

git add "$README" "$ROOT_README" "$MANIFEST" "$CHANGELOG" package-lock.json "$GIF"
GIT_COMMITTER_NAME=getaxtools GIT_COMMITTER_EMAIL=getaxtools@gmail.com \
git commit --author="getaxtools <getaxtools@gmail.com>" -q -F - <<MSG
release(vscode): $VERSION with the listing demo

Adds media/demo.gif and uncomments the hero image in both READMEs, so the
listing and the repo page open with the board, not text.
MSG

git tag -a "vscode-v$VERSION" -m "SpecSquad for OpenSpec $VERSION"

cat <<DONE

Committed $(git rev-parse --short HEAD) and tagged vscode-v$VERSION locally.
Nothing has been pushed.

Push the commit first, then the tag:

    git push origin main
    git push origin vscode-v$VERSION

Pushing the tag starts the publish workflow, which waits for your approval
on the 'marketplace' environment before it publishes.

To undo before pushing:

    git tag -d vscode-v$VERSION && git reset --hard HEAD~1
DONE
