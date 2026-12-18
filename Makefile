SHELL := /bin/bash
VERSION ?= $(shell ./scripts/version.sh)
LDFLAGS := -s -w -X main.version=$(VERSION)
GOLANGCI_LINT ?= golangci-lint
NFPM_VERSION ?= v2.48.0

# Host builds default to static binaries; release artifacts are always
# CGO_ENABLED=0. Build with cgo to use the system resolver (NSS modules,
# macOS scoped DNS): make build CGO_ENABLED=1
CGO_ENABLED ?= 0

.PHONY: help dev dev-server dev-web demo build build-web release packages rpm deb test test-web test-integration test-integration-milvus test-e2e check lint fmt vet clean docker release-check

help:
	@echo "QueryDeck development targets"
	@echo ""
	@echo "  make dev              run the Go API and Vite dev server together"
	@echo "  make dev-server       run the Go API on :8080"
	@echo "  make dev-web          run the Vite dev server on :5173"
	@echo "  make demo             start the fixed demo databases and QueryDeck on :8080"
	@echo "  make build            build the frontend and a host-architecture binary in bin/querydeck (CGO_ENABLED=1 enables cgo)"
	@echo "  make release          build Linux and macOS amd64/arm64 binaries and archives in dist/"
	@echo "  make packages         build release archives and RPM/DEB packages in dist/ (VERSION=X.Y.Z[-alpha.N])"
	@echo "  make rpm              build release archives and RPM packages in dist/ (VERSION=X.Y.Z[-alpha.N])"
	@echo "  make deb              build release archives and DEB packages in dist/ (VERSION=X.Y.Z[-alpha.N])"
	@echo "  make test             run Go tests"
	@echo "  make test-web         run frontend unit tests"
	@echo "  make test-integration run driver tests against Docker databases"
	@echo "  make test-integration-milvus run the opt-in Milvus standalone integration test"
	@echo "  make test-e2e         run Playwright UI tests (requires QD_E2E_* env)"
	@echo "  make check            run frontend typecheck/lint/tests, Go tests/vet, and golangci-lint"
	@echo "  make lint             run golangci-lint"
	@echo "  make docker           build the optional container image"
	@echo "  make clean            remove build artifacts"

dev: web/dist/index.html
	@trap 'kill 0' EXIT INT TERM; \
	(cd web && npm run dev) & \
	go run ./cmd/querydeck

dev-server: web/dist/index.html
	go run ./cmd/querydeck

dev-web:
	cd web && npm run dev

demo: build
	./scripts/demo.sh

build-web:
	cd web && npm ci && npm run build

# web/dist is generated output; go:embed needs it to exist before any Go build
# or test compiles the web package.
web/dist/index.html:
	@$(MAKE) build-web

build: build-web
	mkdir -p bin
	CGO_ENABLED=$(CGO_ENABLED) go build -trimpath -ldflags "$(LDFLAGS)" -o bin/querydeck ./cmd/querydeck

release: build-web
	mkdir -p dist
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -buildvcs=false -ldflags "$(LDFLAGS)" -o dist/querydeck-linux-amd64 ./cmd/querydeck
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -buildvcs=false -ldflags "$(LDFLAGS)" -o dist/querydeck-linux-arm64 ./cmd/querydeck
	CGO_ENABLED=0 GOOS=darwin GOARCH=amd64 go build -trimpath -buildvcs=false -ldflags "$(LDFLAGS)" -o dist/querydeck-darwin-amd64 ./cmd/querydeck
	CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -buildvcs=false -ldflags "$(LDFLAGS)" -o dist/querydeck-darwin-arm64 ./cmd/querydeck
	@for target in linux-amd64 linux-arm64 darwin-amd64 darwin-arm64; do \
		stage="dist/.stage/$$target"; \
		rm -rf "$$stage"; mkdir -p "$$stage"; \
		cp "dist/querydeck-$$target" "$$stage/querydeck"; \
		cp LICENSE "$$stage/"; \
		cp deploy/querydeck.service "$$stage/querydeck.service"; \
		cp deploy/querydeck.toml.example "$$stage/querydeck.toml.example"; \
		cp deploy/querydeck.env.example "$$stage/querydeck.env.example"; \
		TZ=UTC touch -t 202001010000 "$$stage/querydeck" "$$stage/LICENSE" "$$stage/querydeck.service" "$$stage/querydeck.toml.example" "$$stage/querydeck.env.example"; \
		tar --format ustar -C "$$stage" -cf "$$stage.tar" querydeck LICENSE querydeck.service querydeck.toml.example querydeck.env.example; \
		gzip -n -c "$$stage.tar" > "dist/querydeck_$(VERSION)_$${target/-/_}.tar.gz"; \
		rm -f "$$stage.tar"; \
		rm -rf "$$stage"; \
	done
	rm -rf dist/.stage
	VERSION=$(VERSION) ./scripts/checksums.sh
	@echo "Release binaries, archives, and dist/SHA256SUMS written to dist/."

release-check:
	@./scripts/version-parts.sh "$(VERSION)" >/dev/null

packages: release-check release
	VERSION=$(VERSION) NFPM_VERSION=$(NFPM_VERSION) ./scripts/build-packages.sh all
	VERSION=$(VERSION) ./scripts/checksums.sh

rpm: release-check release
	VERSION=$(VERSION) NFPM_VERSION=$(NFPM_VERSION) ./scripts/build-packages.sh rpm
	VERSION=$(VERSION) ./scripts/checksums.sh

deb: release-check release
	VERSION=$(VERSION) NFPM_VERSION=$(NFPM_VERSION) ./scripts/build-packages.sh deb
	VERSION=$(VERSION) ./scripts/checksums.sh

GO_PACKAGES := ./cmd/... ./internal/... ./web

test: web/dist/index.html
	go test $(GO_PACKAGES)

test-web:
	cd web && npm test

test-integration:
	./scripts/test-integration.sh

test-integration-milvus:
	./scripts/test-integration-milvus.sh

test-e2e:
	cd web && npx playwright test

check: web/dist/index.html
	cd web && npm run typecheck && npm run lint && npm test
	go test $(GO_PACKAGES)
	go vet $(GO_PACKAGES)
	$(GOLANGCI_LINT) run ./...

fmt:
	gofmt -w cmd internal web/embed.go

vet: web/dist/index.html
	go vet $(GO_PACKAGES)

lint:
	$(GOLANGCI_LINT) run ./...

clean:
	rm -rf bin dist web/node_modules

docker:
	docker build --build-arg VERSION=$(VERSION) -t querydeck:$(VERSION) .
