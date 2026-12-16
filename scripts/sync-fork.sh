#!/usr/bin/env bash
# Prepare a merge without checking out or running any new upstream code.
set -euo pipefail

if [[ "${CHECK_SITE_SYNC:-}" == true ]]; then
  # Only the committed profile can opt this fork in. Do not follow symlinks.
  if ! git show HEAD:site/updates.json 2>/dev/null |
    jq -es 'length == 1 and .[0].schemaVersion == 1 and .[0].sync == true' >/dev/null; then
    echo 'This site has not opted in to automatic fork sync.'
    exit 0
  fi
fi

git fetch --no-tags https://github.com/joomengine/playground.git refs/heads/main
upstream=$(git rev-parse FETCH_HEAD)
head=$(git rev-parse HEAD)
base=$(git merge-base "$head" "$upstream")

if ! git diff --exit-code --name-status "$base" "$head" -- . ':(exclude)site'; then
  echo 'The fork has changes outside site/. Review and merge upstream manually.' >&2
  exit 1
fi
if [[ "$base" == "$upstream" ]]; then
  echo 'The fork already contains upstream main.'
  exit 0
fi

if ! tree=$(git merge-tree --write-tree "$head" "$upstream"); then
  echo 'Upstream conflicts with this fork. Resolve the merge manually.' >&2
  exit 1
fi
# Check both sides, including renames across the site/ boundary.
git diff --exit-code --name-status "$head" "$tree" -- site
git diff --exit-code --name-status "$upstream" "$tree" -- . ':(exclude)site'

candidate=$upstream
if [[ "$head" != "$base" ]]; then
  candidate=$(git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit-tree "$tree" -p "$head" -p "$upstream" -m 'Merge joomengine/playground main into the fork')
fi
workflows=false
if ! git diff --quiet "$head" "$candidate" -- .github/workflows; then workflows=true; fi
printf 'candidate=%s\nworkflows=%s\n' "$candidate" "$workflows" >> "${GITHUB_OUTPUT:-/dev/stdout}"
