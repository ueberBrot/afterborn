#!/bin/sh
set -eu

die() {
	printf 'afterborn: %s\n' "$1" >&2
	exit 1
}

usage() {
	cat <<'HELP'
Install Afterborn from GitHub Releases or a trusted local archive.

  sh install.sh [--version X.Y.Z] [--bin-dir DIR] [--from DIR]
  sh install.sh --uninstall --yes [--bin-dir DIR]

Without --version the installer uses the latest published release.
--bin-dir defaults to $HOME/.local/bin.
--from reads the archive and SHA256SUMS.txt from disk without a downloader.
AFTERBORN_VERSION and AFTERBORN_INSTALL_DIR set the defaults.
--uninstall --yes removes only this standalone binary, even if it cannot start.
HELP
}

fetch() {
	if [ -n "$source_dir" ]; then
		cp "$source_dir/$1" "$stage/$1"
	elif command -v curl >/dev/null; then
		curl --disable --proto '=https' --proto-redir '=https' --fail --location --silent --show-error --max-time 180 --output "$stage/$1" "$remote/$1"
	elif command -v wget >/dev/null; then
		wget --https-only -q -T 60 -t 2 -O "$stage/$1" "$remote/$1"
	else
		die 'Use --from DIR with downloaded files, or install curl or wget for the download.'
	fi
}

check_directory() {
	case "$1/" in
	*/Cellar/* | */Caskroom/* | */node_modules/* | /nix/store/*)
		die 'This directory belongs to a package manager. Use that manager to update or remove Afterborn.'
		;;
	esac
}

check_destination() {
	[ ! -L "$destination" ] || die 'The destination is a symbolic link. Select a different --bin-dir.'
	[ ! -e "$destination" ] || [ -f "$destination" ] || die 'The destination must be a regular file.'
	check_directory "$directory"
	parent=$directory
	while [ ! -d "$parent" ]; do
		parent=${parent%/*}
		[ -n "$parent" ] || parent=/
	done
	physical=$(CDPATH='' cd -P "$parent" && pwd -P)
	check_directory "$physical"
	[ "$parent" = "$directory" ] || return 0
	manifest=$physical/package.json
	if [ -e "$manifest" ] || [ -L "$manifest" ]; then
		[ -f "$manifest" ] && [ ! -L "$manifest" ] && [ -r "$manifest" ] || die 'Cannot check package ownership. Choose a separate --bin-dir.'
		if grep -Fq '@ueberbrot/afterborn-' "$manifest"; then
			die 'This directory contains an Afterborn platform package. Use its package manager.'
		else
			[ "$?" -eq 1 ] || die 'Cannot check package ownership. Choose a separate --bin-dir.'
		fi
	fi
}

main() {
	version=
	directory=${AFTERBORN_INSTALL_DIR:-}
	source_dir=
	uninstall=no
	yes=no
	while [ "$#" -gt 0 ]; do
		case "$1" in
		--help | -h)
			usage; exit 0
			;;
		--uninstall)
			uninstall=yes; shift
			;;
		--yes)
			yes=yes; shift
			;;
		--version | --bin-dir | --from)
			[ "$#" -ge 2 ] && [ -n "$2" ] || die "$1 needs a value."
			case "$1" in
			--version)
				version=$2
				[ "$version" != v ] || die 'Expected --version X.Y.Z.'
				;;
			--bin-dir) directory=$2 ;;
			--from) source_dir=$2 ;;
			esac
			shift 2
			;;
		*) die 'Unknown option. Use sh install.sh --help.' ;;
		esac
	done

	if [ -z "$directory" ]; then
		[ -n "${HOME:-}" ] || die 'Specify --bin-dir DIR when HOME is unset.'
		directory=$HOME/.local/bin
	fi
	case "$directory" in
	/*) ;;
	*) directory=$PWD/$directory ;;
	esac
	case "$source_dir" in
	'' | /*) ;;
	*) source_dir=$PWD/$source_dir ;;
	esac

	destination=$directory/afterborn
	check_destination
	if [ "$uninstall" = yes ]; then
		[ "$yes" = yes ] || die 'Check --bin-dir DIR and add --yes to remove that standalone copy.'
		[ -z "$source_dir" ] || die 'Use --from only to install a release.'
		[ -z "$version" ] || die 'Use --version only to install a release.'
		if [ ! -f "$destination" ]; then
			printf 'No Afterborn installation at %s.\n' "$destination"
			return
		fi
		rm -f "$destination" || die 'Cannot remove this file. Check the installation directory permissions.'
		printf 'Removed %s. Kept projects, lock files and the local cache.\n' "$destination"
		return
	fi
	[ "$yes" = no ] || die 'Use --yes only with --uninstall.'
	release=https://github.com/ueberBrot/afterborn/releases
	version=${version:-${AFTERBORN_VERSION:-}}
	if [ -n "$version" ]; then
		version=${version#v}
		case "$version" in
		*[!0-9.]*) die 'Use a numbered release such as --version 1.2.3.' ;;
		esac
		printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || die 'Expected --version X.Y.Z.'
		remote=$release/download/v$version
	else
		remote=$release/latest/download
	fi

	case "$(uname -s)-$(uname -m)" in
	Darwin-arm64)
		[ "$(uname -r | cut -d. -f1)" -ge 24 ] || die 'Afterborn needs macOS 15 or newer.'
		target=macos-arm64
		;;
	Linux-aarch64 | Linux-arm64) target=linux-arm64 ;;
	Linux-x86_64) target=linux-x86_64 ;;
	*) die 'Supported hosts are macOS on Apple silicon and Linux on ARM64 or x86-64.' ;;
	esac

	case "$target" in
	linux-*)
		libc=$(getconf GNU_LIBC_VERSION 2>/dev/null || true)
		printf '%s\n' "$libc" | awk -F '[ .]' '$1=="glibc" && ($2>2 || ($2==2 && $3>=34)){ok=1} END{exit !ok}' ||
			die 'Linux needs glibc 2.34 or newer and getconf.'
		;;
	esac

	archive=afterborn-$target.tar.gz
	mkdir -p "$directory" || die 'Cannot create the installation directory. Choose a writable --bin-dir.'
	check_destination
	stage=$(mktemp -d "$directory/.afterborn-install.XXXXXXXX") || die 'Choose a writable --bin-dir.'
	trap 'rm -rf "$stage"' 0
	trap 'exit 129' HUP
	trap 'exit 130' INT
	trap 'exit 143' TERM

	fetch SHA256SUMS.txt || die 'Cannot read release checksums. Check the release version or --from directory.'
	expected=$(awk -v file="$archive" '$2==file {if(NF!=2) exit 1; n++;sum=$1} END{if(n!=1) exit 1; print sum}' "$stage/SHA256SUMS.txt") ||
		die 'Missing or ambiguous archive checksum.'
	case "$expected" in *[!0-9a-f]*) die 'Invalid SHA-256 checksum.' ;; esac
	[ "${#expected}" = 64 ] || die 'Invalid SHA-256 checksum.'
	fetch "$archive" || die 'Cannot read the release archive.'
	if command -v sha256sum >/dev/null; then
		actual=$(sha256sum <"$stage/$archive")
	elif command -v shasum >/dev/null; then
		actual=$(shasum -a 256 <"$stage/$archive")
	else
		die 'Install sha256sum or shasum to verify this release.'
	fi
	[ "${actual%% *}" = "$expected" ] || die 'Checksum mismatch. Download the archive and checksum file again.'
	tar -xOzf "$stage/$archive" afterborn >"$stage/afterborn" || die 'Cannot extract the verified archive.'
	chmod 755 "$stage/afterborn"
	installed=$("$stage/afterborn" --version --no-color) || die 'This release cannot run on this machine.'
	printf '%s\n' "$installed" | grep -Eq '^afterborn [0-9]+\.[0-9]+\.[0-9]+$' || die 'Invalid version response.'
	[ -z "$version" ] || [ "$installed" = "afterborn $version" ] || die 'The executable version differs from the requested version.'
	check_destination
	mv -f "$stage/afterborn" "$destination"
	printf 'Installed %s in %s\n' "$installed" "$directory"
	case ":${PATH:-}:" in
	*":$directory:"*) ;;
	*) printf "To use it in this terminal, run:\n  export PATH=\"%s:\$PATH\"\n" "$directory" ;;
	esac
	printf 'Run afterborn doctor to check Git, then afterborn guide.\n'
	printf 'Use afterborn upgrade to update the CLI or afterborn uninstall to remove it.\n'
}

main "$@"
