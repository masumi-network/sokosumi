#!/bin/sh
# Stages a CLI release on npm: downloads the tarball that
# scripts/attach-release.sh put on the GitHub release for TAG, checks it
# against the release's SHA256SUMS, then stages that same file with
# `npm stage publish`. It goes live once a maintainer approves it with 2FA:
# `npm stage approve <stage-id>`, or on npmjs.com. The npm trust for
# cli-publish.yml allows staging only, as npm recommends.
#
#   cd apps/cli && scripts/publish-npm.sh cli-v2.0.0
#
# It reads only the package name from this checkout, so it can publish an
# older release from a newer checkout. Safe to rerun: a version already on npm
# is skipped, and npm itself refuses to stage over a staged or published one. Needs `gh`
# (GH_TOKEN) and npm (trusted publishing, or NODE_AUTH_TOKEN).

set -eu

fail() {
  printf 'publish-npm: %s\n' "$*" >&2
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

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

gh release download "$tag" --dir "$out" --pattern '*.tgz' --pattern SHA256SUMS ||
  fail "$tag has no tarball and SHA256SUMS yet; run attach-release.sh first."
[ -f "$out/SHA256SUMS" ] || fail "$tag has no SHA256SUMS."
(cd "$out" && shasum -a 256 -c SHA256SUMS) ||
  fail "the tarball on $tag doesn't match its SHA256SUMS."
tarball="$(sed -n 's/^[0-9a-f]\{64\}  \(.*\.tgz\)$/\1/p' "$out/SHA256SUMS")"
[ -n "$tarball" ] && [ -f "$out/$tarball" ] || fail "no tarball listed in $tag's SHA256SUMS."

if [ "$(npm view "$name@$version" version 2>/dev/null || true)" = "$version" ]; then
  echo "$name@$version is already on npm; nothing to publish."
  exit 0
fi

# A prerelease must never become `latest`.
case "$version" in
  *-*) dist_tag=next ;;
  *) dist_tag=latest ;;
esac
npm stage publish "$out/$tarball" --provenance --access public --tag "$dist_tag" ||
  fail "npm did not stage $name@$version. If an earlier run staged it, it is waiting for approval: npm stage list $name"
echo "Staged $name@$version ($dist_tag). A maintainer publishes it with 2FA:"
echo "  npm stage list $name"
echo "  npm stage approve <stage-id>"
