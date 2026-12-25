# Project Intelligence Platform — `make help` lists targets.
SHELL := /bin/sh
DEV  := docker compose -f infra/compose.yml
TEST := docker compose -f infra/docker-compose.test.yml
PROD := docker compose -f infra/prod/stack.yml

.DEFAULT_GOAL := help
.PHONY: help install dev-env dev-up dev-deps down clean logs build lint format typecheck test test-up uat-seed uat-mock \
	      test-down test-integration test-e2e schemas trace images db-migrate db-rotate-secrets replay-dead-letters db-schema mock-github-serve mock-github-replay dev

help: ## List targets
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z0-9_-]+:.*## / {printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## Install dependencies from the lockfile
	pnpm install --frozen-lockfile

dev-env: ## Write infra/.env with random secrets (never overwrites)
	./infra/dev-env.sh

ENV := set -a; . infra/.env; set +a;

dev: dev-deps ## Local dev: PostgreSQL + Redis in Docker, apps on the host with watch (web :3000, api :3001)
	$(ENV) pnpm dev

dev-up: dev-deps ## Build and start the full stack in Docker (http://localhost:8088)
	$(DEV) up -d --build --wait

dev-deps: dev-env ## Start only PostgreSQL and Redis, then apply migrations
	$(DEV) up -d --wait postgres redis
	$(MAKE) db-migrate

db-migrate: ## Create/update the app role and apply migrations as the owner (forward-only, OQ-036)
	$(ENV) pnpm db:migrate

db-rotate-secrets: ## Re-encrypt integration secrets under the current SECRETS_ENCRYPTION_KEY (OQ-046)
	$(ENV) pnpm db:rotate-secrets

replay-dead-letters: ## Re-enqueue dead letters not yet replayed (optional ORG=<uuid> QUEUE=<name>, FR-9.12)
	$(ENV) pnpm worker:replay-dead-letters $(if $(ORG),--org $(ORG)) $(if $(QUEUE),--queue $(QUEUE))

down: ## Stop the dev stack (keeps volumes)
	$(DEV) down

clean: ## Stop the dev stack and delete its volumes and build output
	$(DEV) down -v --remove-orphans
	rm -rf coverage apps/*/dist packages/*/dist apps/web/.next

logs: ## Follow dev stack logs
	$(DEV) logs -f --tail=100

build: ## Build all packages and apps
	pnpm build

lint: ## Biome + dependency rules + type check
	pnpm lint
	pnpm typecheck

format: ## Format and auto-fix
	pnpm format

typecheck: ## Type check every package and the tests
	pnpm typecheck

test: ## Unit + contract tests with coverage gate (80 % over contracts + domain)
	pnpm test

test-up: ## Start integration-test dependencies (ports 55432, 56379)
	$(TEST) up -d --wait

test-down: ## Stop integration-test dependencies
	$(TEST) down -v

test-integration: test-up ## Integration tests against infra/docker-compose.test.yml
	pnpm test:integration

test-e2e: ## Browser smoke tests against the running dev stack (make dev-up first; E2E_BASE_URL to override)
	$(ENV) pnpm test:e2e

schemas: ## Regenerate contract JSON Schema snapshots (after an intended contract change)
	pnpm schemas

trace: ## Traceability check; writes docs/fsd/traceability.md
	python3 tools/trace.py --write

images: ## Build all service images tagged with the root version
	@v=$$(node -p "require('./package.json').version"); \
	for s in api worker mcp web; do \
	  docker build -f apps/$$s/Dockerfile --build-arg RELEASE_VERSION=$$v -t pip-$$s:$$v . || exit 1; \
	done

db-schema: ## Regenerate docs/db-schema.md from the latest migration snapshot
	pnpm db:schema

uat-seed: ## Build the UAT data set (docs/uat/UAT.md) on a fresh stack, after `make dev-deps` (T-106)
	$(ENV) node --conditions=source --import tsx tools/seed/uat.ts

uat-mock: ## Serve the UAT repositories (.uat/repos, written by uat-seed) as the GitHub mock on :8090
	GITHUB_MOCK_REPOS=.uat/repos node --import tsx tools/github_mock/src/serve.ts

mock-github-serve: ## Serve the GitHub REST mock over tests/fixtures/repos (GITHUB_MOCK_PORT, default 8090)
	node --import tsx tools/github_mock/src/serve.ts

mock-github-replay: ## Send every GitHub webhook fixture, signed, in manifest order (needs GITHUB_WEBHOOK_SECRET)
	$(ENV) node --import tsx tools/github_mock/src/send.ts --all

mock-github-%: ## Send one fixture, e.g. mock-github-push, mock-github-pull_request.opened (fixtures/manifest.json)
	$(ENV) node --import tsx tools/github_mock/src/send.ts $*
