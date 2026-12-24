#!/usr/bin/env bash
# dist.sh — build the pccd release tarballs. Each tarball extracts to a top-level `pcc/` dir holding
# the platform `pccd` binary NEXT TO `pcc-web/` (the built web app), so a user's one-liner is:
#
#     curl -L <url> | tar xz && cd pcc && ./pccd     # then open http://localhost:4192 in any browser
#
# pccd auto-serves the co-located pcc-web/, making the bridge same-origin (works in every browser).
#
# ONE source of truth for the build recipe, callable whole (local) or per-target (CI, one per runner):
#     dist.sh                 all targets  — macOS universal + both Linux + SHA256SUMS (needs mac + docker)
#     dist.sh macos           macOS universal tarball only          (a macOS runner)
#     dist.sh linux-x86_64    one Linux static-musl tarball (docker) (an x86_64 runner)
#     dist.sh linux-aarch64   one Linux static-musl tarball (docker) (via qemu, or an arm64 runner)
#     dist.sh sums            SHA256SUMS over whatever tarballs already exist in dist/
#     dist.sh local           a build for this machine, packed the same way: what test/update_test.py uses,
#                             with PCC_WEB (the app), PCC_OUT (where to) and PCC_CFLAGS of its own
#     dist.sh agrees <tag>    builds nothing: do the tag, the version in pccd.c and the notes file belong together?
#
# Run from host/pccd/ after `node web/build.mjs` (docs/ must exist). See .github/workflows/release.yml.
set -euo pipefail
cd "$(dirname "$0")"
# The release workflow asks this first, and so can you before the tag. A tag on a commit that still has the version
# before it would publish programs that no installed copy takes: each one would call the update its own version.
if [ "${1:-}" = agrees ]; then
  tag=${2:-}; have="pccd-v$(sed -n 's/^#define PCCD_VERSION "\([^"]*\)".*/\1/p' pccd.c)"
  [ "$have" = "$tag" ] || { echo "::error::the tag is ${tag:-not given}, and host/pccd/pccd.c says $have"; exit 1; }
  [ -f "RELEASE_NOTES_${tag#pccd-}.md" ] || { echo "::error::host/pccd/RELEASE_NOTES_${tag#pccd-}.md is not there"; exit 1; }
  echo "[dist] $tag: the program and the notes agree"; exit 0
fi
ROOT=$(cd ../.. && pwd)
WEB="${PCC_WEB:-$ROOT/docs}"
OUT="${PCC_OUT:-$ROOT/host/pccd/dist}"
GIT_HASH=$(git rev-parse --short HEAD 2>/dev/null || echo nogit)
# Mark a dirty tree so /health's +hash never claims a clean commit a binary wasn't built from.
# diff-index ignores untracked clutter (backups/ etc.); the `if` keeps `set -e` happy on a clean tree.
if [ "$GIT_HASH" != nogit ] && ! git diff-index --quiet HEAD -- 2>/dev/null; then GIT_HASH="$GIT_HASH-dirty"; fi
mkdir -p "$OUT"
SHA="sha256sum"; command -v shasum >/dev/null 2>&1 && SHA="shasum -a 256"

# -DPCCD_PLATFORM stamps the release-asset tag into each binary so `pccd --update` knows which asset to
# pull from releases/latest/download (it fetches pccd-<PLATFORM>.tar.gz). Must match the asset name
# minus the "pccd-" prefix, or self-update fetches the wrong (or a missing) asset.
# -DPCCD_BUNDLE is the checksum of everything beside the program, so the program's signature stands for the
# app and the installer too. An update refuses an archive where they differ.
flags () {  # $1=asset-name  $2=checksum -> FLAGS
  FLAGS=(-O2 -Wall -Wextra ${PCC_CFLAGS:-} "-DPCCD_GIT=\"$GIT_HASH\"" "-DPCCD_PLATFORM=\"${1#pccd-}\"" "-DPCCD_BUNDLE=\"$2\"")
}

stage () {  # $1=asset-name: lay out everything but the program in stage-<asset>/pcc, and print its checksum
  set -e                                                  # bash switches it off inside $(…), where this runs
  [ -f "$WEB/index.html" ] || { echo "no built app at $WEB — run: node web/build.mjs" >&2; exit 1; }
  local dir="$OUT/stage-$1"
  rm -rf "$dir"; mkdir -p "$dir/pcc/pcc-web"
  cp install-service.sh "$dir/pcc/"; cp -R "$WEB/." "$dir/pcc/pcc-web/"
  chmod -R u=rwX,go=rX "$dir/pcc"; chmod 755 "$dir/pcc/install-service.sh"
  ( cd "$dir/pcc" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 $SHA | $SHA | cut -c1-64 )
}

pack () {  # $1=asset-name: everything belongs to root, so an update that unpacks as root hands no file to a user
  local dir="$OUT/stage-$1" own
  case "$(tar --version 2>&1)" in
    *GNU*)    own="--no-xattrs --numeric-owner --owner=0 --group=0" ;;
    *bsdtar*) own="--no-xattrs --numeric-owner --uid 0 --gid 0" ;;
    *)        own="" ;;                                   # busybox knows none of these; there it runs as root anyway
  esac
  ( cd "$dir" && COPYFILE_DISABLE=1 tar $own -czf "$OUT/$1.tar.gz" pcc )
  rm -rf "$dir"
  echo "  packed $1.tar.gz ($(du -h "$OUT/$1.tar.gz" | cut -f1))"
}

# Sign with a Developer ID when PCCD_SIGN_ID names one (the release workflow sets it). An installed pccd
# takes an update only with this signature (PCCD_SIGNED_BY in pccd.c). macOS also ties a Full Disk Access
# grant to it: an ad-hoc binary's identity is its own hash, so every update would void the grant the daemon
# needs to read the clock's drive. Hardened runtime + secure timestamp; the identifier stays fixed.
# PCCD_SIGN_ID=- signs with no identity, for the tests.
sign () {  # $1=binary
  local stamp=--timestamp; [ "$PCCD_SIGN_ID" = - ] && stamp=""
  codesign --force --options runtime $stamp --identifier ws.ptrl.pccd --sign "$PCCD_SIGN_ID" "$1"
  codesign --verify --strict --verbose=2 "$1"
  codesign -d -r- "$1" 2>&1 | grep designated
}

build_macos () {
  echo "[dist] macOS universal (arm64 + x86_64)"
  local a=pccd-macos-universal bundle; bundle=$(stage $a); local p="$OUT/stage-$a/pcc/pccd"
  flags $a "$bundle"
  clang "${FLAGS[@]}" -arch arm64 -arch x86_64 -o "$p" pccd.c -framework IOKit -framework CoreFoundation
  "$p" -t
  if [ -n "${PCCD_SIGN_ID:-}" ]; then
    sign "$p"; "$p" --check-release "$OUT/stage-$a/pcc"   # what an installed pccd asks before it takes this one
  else
    echo "[dist] macOS binary NOT signed (set PCCD_SIGN_ID to a Developer ID Application identity): no installed pccd takes it as an update"
  fi
  pack $a
}

build_linux () {  # $1=docker-platform  $2=asset-name (pccd-linux-x86_64 / pccd-linux-aarch64)
  echo "[dist] linux $1 (static musl, via Docker)"
  local bundle; bundle=$(stage "$2"); flags "$2" "$bundle"
  docker run --rm --platform "$1" -v "$PWD":/src -v "$OUT/stage-$2/pcc":/pcc -w /src alpine:3.20 sh -c '
    apk add --no-cache build-base >/dev/null 2>&1
    cc "$@" -static -o /pcc/pccd pccd.c -lm && chmod 755 /pcc/pccd && /pcc/pccd --check-release /pcc
  ' sh "${FLAGS[@]}"
  pack "$2"
}

build_local () {
  local a=pccd-local bundle libs="-lm"; bundle=$(stage $a); local p="$OUT/stage-$a/pcc/pccd"
  if [ "$(uname -s)" = Darwin ]; then libs="-framework IOKit -framework CoreFoundation"; fi
  flags $a "$bundle"
  ${CC:-cc} "${FLAGS[@]}" -o "$p" pccd.c $libs
  if [ -n "${PCCD_SIGN_ID:-}" ]; then sign "$p"; fi
  "$p" --check-release "$OUT/stage-$a/pcc"
  pack $a
}

sums () {
  echo "[dist] SHA256SUMS"
  ( cd "$OUT" && $SHA *.tar.gz > SHA256SUMS && cat SHA256SUMS )
}

case "${1:-all}" in
  macos)         build_macos ;;
  linux-x86_64)  build_linux linux/amd64 pccd-linux-x86_64 ;;
  linux-aarch64) build_linux linux/arm64 pccd-linux-aarch64 ;;
  local)         build_local ;;
  sums)          sums ;;
  all)           rm -rf "$OUT"; mkdir -p "$OUT"
                 build_macos
                 build_linux linux/amd64 pccd-linux-x86_64
                 build_linux linux/arm64 pccd-linux-aarch64
                 sums ;;
  *) echo "usage: dist.sh [all|macos|linux-x86_64|linux-aarch64|local|sums|agrees <tag>]"; exit 2 ;;
esac
echo "[dist] done → $OUT"
