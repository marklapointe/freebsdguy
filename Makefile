# Makefile for MDWeb
# SPDX-License-Identifier: BSD-2-Clause
#
# Portable GNU make / bmake. help is the first target (no .DEFAULT_GOAL).
# Existing product targets (build, run, clean) are kept; all still builds.

PREFIX = /usr/local
YES = 0
ASSUME_YES = 0
JSON = 0
REPO_PURPOSE = application

help:
	@printf "%s\n" \
		"purpose: $(REPO_PURPOSE)" \
		"Targets (same names on every OS):" \
		"  make purpose       print REPO_PURPOSE" \
		"  make help          this message (default)" \
		"  make preflight     report missing tools (JSON=1 for --json)" \
		"  make install-deps  npm install (project node_modules)" \
		"  make configure     nothing to configure" \
		"  make build         npm run build" \
		"  make test          npm test" \
		"  make install       not packaged here; refuses without YES=1" \
		"  make all           same as make build" \
		"  make run           npm start" \
		"  make run-dev       npm run dev" \
		"  make clean         remove dist, node_modules, test artifacts" \
		"" \
		"Switches:" \
		"  YES=1  or  ASSUME_YES=1   required for make install" \
		"  JSON=1                    preflight writes the --json contract" \
		"  PREFIX=$(PREFIX)          install prefix (unused until install is filled in)"

.PHONY: help purpose preflight deps install-deps configure build test install all run run-dev clean

purpose:
	@printf "%s\n" "$(REPO_PURPOSE)"

preflight:
	@if [ "$(JSON)" = 1 ]; then \
		sh preflight.sh --json --purpose "$(REPO_PURPOSE)"; \
	else \
		sh preflight.sh --purpose "$(REPO_PURPOSE)"; \
	fi

deps install-deps:
	npm install

configure:
	@printf "%s\n" "nothing to configure"

all: build

build: install-deps
	npm run build

test:
	npm test

install:
	@printf "%s\n" "install: PREFIX=$(PREFIX)"
	@if [ "$(YES)" = 1 ] || [ "$(ASSUME_YES)" = 1 ]; then \
		printf "%s\n" "install: YES=1 was set, but MDWeb is not installed from this Makefile yet (use the FreeBSD port or npm)."; \
		exit 1; \
	else \
		printf "%s\n" "install: refusing to install to $(PREFIX) without YES=1 or ASSUME_YES=1."; \
		exit 1; \
	fi

run:
	npm start

run-dev:
	npm run dev

clean:
	rm -rf dist node_modules tests/tmp artifacts
