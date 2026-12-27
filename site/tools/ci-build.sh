#!/bin/sh
# Builds the site on a machine with nothing but Node: Cloudflare Workers Builds runs this as the
# build command (npm run build:ci), then `npx cf deploy` bundles and uploads it.
#
# Runs npm install (the build has SKIP_DEPENDENCY_INSTALL set: its own install would be `npm ci`,
# because of the lockfile at the top of the repo, and the site keeps none). Installs Blood and, when there's no Clang 16+ with wasm-ld, a wasi-sdk Clang, both at the
# versions in ../tools/toolchain.env and under ~/.blood and ~/.cache/artery-ci (kept if they're
# already there), then runs `artery build`, which goes through wasm-opt from the binaryen
# devDependency.
set -eu

site=$(cd "$(dirname "$0")/.." && pwd)
. "$site/../tools/toolchain.env"
cache=${XDG_CACHE_HOME:-$HOME/.cache}/artery-ci
mkdir -p "$cache"

(cd "$site" && npm install --no-audit --no-fund)

# Blood
if ! "$HOME/.blood/bin/blood" --version 2>/dev/null | grep -q "^blood $BLOOD_VERSION "; then
	echo "ci-build: installing Blood $BLOOD_VERSION"
	curl -fsSL -o "$cache/blood-install.sh" \
		"https://github.com/anomalyco/blood/raw/v$BLOOD_VERSION/tools/install/install.sh"
	sh "$cache/blood-install.sh" --version "$BLOOD_VERSION"
	rm -f "$cache/blood-install.sh"
fi
PATH="$HOME/.blood/bin:$PATH"

# Clang and wasm-ld: Blood needs a Clang 16+ on PATH and links the module with wasm-ld.
have_clang() {
	command -v clang >/dev/null 2>&1 && command -v wasm-ld >/dev/null 2>&1 &&
		[ "$(clang -dumpversion 2>/dev/null | cut -d. -f1)" -ge 16 ] 2>/dev/null
}
if ! have_clang; then
	[ "$(uname -sm)" = "Linux x86_64" ] || { echo "ci-build: no Clang 16+ with wasm-ld on PATH" >&2; exit 1; }
	sdk="$cache/wasi-sdk-$WASI_SDK_VERSION"
	if [ ! -x "$sdk/bin/clang" ]; then
		echo "ci-build: installing wasi-sdk $WASI_SDK_VERSION (Clang and wasm-ld)"
		tarball="wasi-sdk-$WASI_SDK_VERSION-x86_64-linux.tar.gz"
		curl -fsSL -o "$cache/$tarball" \
			"https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_SDK_VERSION%%.*}/$tarball"
		echo "$WASI_SDK_SHA256  $cache/$tarball" | sha256sum -c - >/dev/null
		rm -rf "$sdk.tmp" && mkdir -p "$sdk.tmp"
		# Only the compiler and linker: not the WASI sysroot, headers or debugger.
		tar -xzf "$cache/$tarball" -C "$sdk.tmp" --strip-components=1 \
			--exclude='*-linux/share' --exclude='*-linux/include' --exclude='*lldb*'
		rm -f "$cache/$tarball"
		mv "$sdk.tmp" "$sdk"
	fi
	PATH="$sdk/bin:$PATH"
fi
export PATH

blood --version
clang --version | head -1
cd "$site"
exec npx artery build
