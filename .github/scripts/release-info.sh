#!/usr/bin/env bash
# Names the current release: the highest vX.Y.Z.md in the notes directory.
# Prints `version=` and `notes=` lines, ready for $GITHUB_OUTPUT.
set -euo pipefail
shopt -s nullglob

dir=${1:-releases}
die() {
  echo "error: $*" >&2
  exit 1
}

# No leading zeros, so two file names can never mean the same version.
number='(0|[1-9][0-9]*)'
versions=()
for file in "$dir"/*.md; do
  name=${file##*/}
  [[ $name == README.md ]] && continue
  [[ $name =~ ^v$number\.$number\.$number\.md$ ]] ||
    die "$file is not named vX.Y.Z.md (for example v1.2.0.md)"
  version=${name#v}
  versions+=("${version%.md}")
done
((${#versions[@]})) || die "no release notes in $dir/: add a file named vX.Y.Z.md"

# Field by field as numbers, so 1.10.0 comes after 1.9.0.
version=$(printf '%s\n' "${versions[@]}" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)
notes=$dir/v$version.md
grep -q '[^[:space:]]' "$notes" || die "$notes is empty: write the release notes in it"

printf 'version=%s\nnotes=%s\n' "$version" "$notes"
