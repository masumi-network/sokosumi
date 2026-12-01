#!/bin/sh
# Finishes a CLI release: attaches the npm tarball and SHA256SUMS to the
# GitHub release for TAG. install.sh on sokosumi.com and `sokosumi update`
# install from those two files.
#
#   cd apps/cli && scripts/attach-release.sh cli-v2.0.0
#
# Run it from the built package folder (.github/workflows/cli-publish.yml does).
# Safe to rerun: a release that already has SHA256SUMS keeps its tarball. Needs
# `gh` (GH_TOKEN) and npm (for `npm pack`).

set -eu

fail() {
  printf 'attach-release: %s\n' "$*" >&2
  exit 1
}

tag="${1:-}"
case "$tag" in
  cli-v[0-9]*.[0-9]*.[0-9]*) ;;
  *) fail "expected a tag like cli-v2.0.0, got: $tag" ;;
esac
version="${tag#cli-v}"
case "$version" in
  *[!0-9A-Za-z.-]*) fail "expected a tag like cli-v2.0.0, got: $tag" ;;
esac

package_version="$(node -p 'require("./package.json").version')"
[ "$package_version" = "$version" ] ||
  fail "$tag doesn't match this checkout: package.json says $package_version."

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

if gh release view "$tag" --json assets --jq '.assets[].name' | grep -qx SHA256SUMS; then
  echo "$tag already has SHA256SUMS; keeping its tarball."
  gh release download "$tag" --dir "$out" --pattern '*.tgz' --pattern SHA256SUMS
  (cd "$out" && shasum -a 256 -c SHA256SUMS) ||
    fail "the tarball on $tag doesn't match its SHA256SUMS."
  exit 0
fi

tarball="$(npm pack --silent --pack-destination "$out" | tail -n 1)"
[ -f "$out/$tarball" ] || fail "npm pack made no tarball for $tag."
(cd "$out" && shasum -a 256 "$tarball" > SHA256SUMS)
# The tarball first: SHA256SUMS on a release means both are there.
gh release upload "$tag" "$out/$tarball" --clobber
gh release upload "$tag" "$out/SHA256SUMS" --clobber
echo "Attached $tarball and SHA256SUMS to $tag."
