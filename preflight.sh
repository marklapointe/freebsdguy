#!/bin/sh
# SPDX-License-Identifier: BSD-2-Clause
# Report missing tools for MDWeb. Exit 0 when node and npm are present.
set -eu
json=0
purpose=application
while [ $# -gt 0 ]; do
	case $1 in
	--json) json=1; shift ;;
	--purpose) purpose=${2:?}; shift 2 ;;
	-h|--help) printf '%s\n' "usage: preflight.sh [--json] [--purpose VALUE]"; exit 0 ;;
	*) printf '%s\n' "preflight.sh: unknown argument: $1" >&2; exit 2 ;;
	esac
done

missing=0
items=""
i=0
for tool in node npm; do
	i=$((i + 1))
	if command -v "$tool" >/dev/null 2>&1; then
		st=pass
		det=$(command -v "$tool")
	else
		st=fail
		det="missing"
		missing=1
	fi
	if [ "$json" = 1 ]; then
		items="$items$(printf '{"id":%s,"name":"%s","status":"%s","detail":"%s"},' "$i" "$tool" "$st" "$det")"
	else
		printf '%s\n' "$st  $tool  $det"
	fi
done

if [ "$json" = 1 ]; then
	items=${items%,}
	if [ "$missing" -eq 0 ]; then overall=pass; else overall=fail; fi
	printf '%s\n' "{\"purpose\":\"$purpose\",\"status\":\"$overall\",\"items\":[$items]}"
fi
exit "$missing"
