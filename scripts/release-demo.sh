#!/usr/bin/env bash
# Publishes the listing demo: uncomments the hero image, bumps the version,
# commits, and tags. Run from the repo root. Uses media/demo.gif when it exists,
# otherwise the still at media/board.png.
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
# The listing hero is a GIF when one has been recorded, otherwise the still.
# docs/demo-gif.md covers recording the motion demo.
MEDIA=packages/vscode/media
if [[ -f "$MEDIA/demo.gif" ]]; then
  ASSET="$MEDIA/demo.gif"; ASSET_NAME=demo.gif; ASSET_KIND=gif
else
  ASSET="$MEDIA/board.png"; ASSET_NAME=board.png; ASSET_KIND=png
fi

die() { echo "error: $*" >&2; exit 1; }

[[ -n "$VERSION" ]] || die "usage: bash scripts/release-demo.sh <version>   e.g. 0.1.3"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "version must be X.Y.Z, got '$VERSION'"
[[ -f package.json && -d packages/vscode ]] || die "run this from the repo root"

# --- preflight -------------------------------------------------------------

[[ -f "$ASSET" ]] || die "$ASSET does not exist. See docs/demo-gif.md"

size=$(wc -c < "$ASSET")
(( size > 0 )) || die "$ASSET is empty"
if (( size > 2621440 )); then
  echo "warning: $ASSET is $((size/1024)) KB; the listing serves it and over ~2.5 MB visibly stalls." >&2
  read -rp "Continue anyway? [y/N] " ok; [[ "$ok" == y || "$ok" == Y ]] || exit 1
fi
if [[ "$ASSET_KIND" == gif ]]; then
  # GIF89a / GIF87a magic
  head -c6 "$ASSET" | grep -q '^GIF8' || die "$ASSET is not a GIF (bad magic bytes)"
else
  # PNG magic: \x89PNG
  head -c4 "$ASSET" | grep -q 'PNG' || die "$ASSET is not a PNG (bad magic bytes)"
fi

git diff --quiet && git diff --cached --quiet || die "working tree is dirty; commit or stash first"
[[ "$(git rev-parse --abbrev-ref HEAD)" == main ]] || die "switch to main first"
git fetch origin --quiet
[[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || die "main is not in sync with origin/main"

git rev-parse -q --verify "refs/tags/vscode-v$VERSION" >/dev/null && die "tag vscode-v$VERSION already exists locally"
git ls-remote --exit-code --tags origin "vscode-v$VERSION" >/dev/null 2>&1 && die "tag vscode-v$VERSION already exists on origin"

for f in "$README" "$ROOT_README"; do
  grep -q "media/$ASSET_NAME" "$f" || die "no $ASSET_NAME reference found in $f"
done

echo "preflight OK: $ASSET is $((size/1024)) KB, tree clean, main in sync, tag free"

# --- edits -----------------------------------------------------------------

python - "$MANIFEST" "$CHANGELOG" "$VERSION" "$ASSET_NAME" "$README" "$ROOT_README" <<'PY'
import io, re, sys
manifest, changelog, version, asset = sys.argv[1:5]
readmes = sys.argv[5:]

# The hero image is committed live, not commented out: just confirm every
# readme really points at the asset being released.
for readme in readmes:
    s = io.open(readme, encoding='utf-8').read()
    if not re.search(r'^!\[[^\]]*\]\([^)]*' + re.escape(asset) + r'\)', s, re.M):
        sys.exit(f'{readme}: no live {asset} image found')
    print(f'{readme}: hero image OK ({asset})')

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

python - "$VERSION" "$ASSET_NAME" <<'PY'
import re, sys, zipfile
version, asset = sys.argv[1:3]
z = zipfile.ZipFile('packages/vscode/specsquad.vsix')
names = z.namelist()
assert f'extension/media/{asset}' in names, f'{asset} is NOT in the vsix'
readme = z.read([n for n in names if n.lower().endswith('readme.md')][0]).decode('utf-8')
live = re.sub(r'<!--.*?-->', '', readme, flags=re.S)
assert asset in live, f'the hero image ({asset}) is not live in the packaged readme'
assert live.count('![') >= 1, 'no live image in the packaged readme'
import json
v = json.loads(z.read('extension/package.json').decode('utf-8'))['version']
assert v == version, f'packaged version {v} != {version}'
print(f'vsix OK: {asset} packaged, hero image live, version {v}')
PY

# --- commit and tag --------------------------------------------------------

git add "$README" "$ROOT_README" "$MANIFEST" "$CHANGELOG" package-lock.json "$MEDIA"
GIT_COMMITTER_NAME=getaxtools GIT_COMMITTER_EMAIL=getaxtools@gmail.com \
git commit --author="getaxtools <getaxtools@gmail.com>" -q -F - <<MSG
release(vscode): $VERSION with the listing demo

Ships the listing hero image, so the Marketplace listing and the repo page
open with the board rather than with text.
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
