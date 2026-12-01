#!/bin/sh
# Finishes a CLI release: attaches the npm tarball and SHA256SUMS to the
# GitHub release for TAG, then publishes that same tarball to npm.
#
#   cd apps/cli && scripts/publish-release.sh cli-v2.0.0
#
# Run it from the built package folder (.github/workflows/cli-publish.yml does).
# Safe to rerun: a release that already has SHA256SUMS keeps its tarball, and
# that tarball is what goes to npm; a version already on npm is skipped, and
# npm itself refuses to publish over one. Needs `gh` (GH_TOKEN) and npm
# (trusted publishing, or NODE_AUTH_TOKEN).

set -eu

fail() {
  printf 'publish-release: %s\n' "$*" >&2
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

name="$(node -p 'require("./package.json").name')"
package_version="$(node -p 'require("./package.json").version')"
[ "$package_version" = "$version" ] ||
  fail "$tag doesn't match this checkout: package.json says $package_version."

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

if gh release view "$tag" --json assets --jq '.assets[].name' | grep -qx SHA256SUMS; then
  echo "$tag already has SHA256SUMS; using its tarball."
  gh release download "$tag" --dir "$out" --pattern '*.tgz' --pattern SHA256SUMS
  (cd "$out" && shasum -a 256 -c SHA256SUMS) ||
    fail "the tarball on $tag doesn't match its SHA256SUMS."
  tarball="$(sed -n 's/^[0-9a-f]\{64\}  \(.*\.tgz\)$/\1/p' "$out/SHA256SUMS")"
else
  tarball="$(npm pack --silent --pack-destination "$out" | tail -n 1)"
  (cd "$out" && shasum -a 256 "$tarball" > SHA256SUMS)
  # The tarball first: SHA256SUMS on a release means both are there.
  gh release upload "$tag" "$out/$tarball" --clobber
  gh release upload "$tag" "$out/SHA256SUMS" --clobber
fi
[ -f "$out/$tarball" ] || fail "no tarball for $tag."

if [ "$(npm view "$name@$version" version 2>/dev/null || true)" = "$version" ]; then
  echo "$name@$version is already on npm; nothing to publish."
  exit 0
fi

# A prerelease must never become `latest`.
case "$version" in
  *-*) dist_tag=next ;;
  *) dist_tag=latest ;;
esac
npm publish "$out/$tarball" --provenance --access public --tag "$dist_tag"
echo "Published $name@$version ($dist_tag)."
