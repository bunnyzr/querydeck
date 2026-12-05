# syntax=docker/dockerfile:1

ARG VERSION=dev

FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS server
ARG VERSION
ARG GOPROXY=https://proxy.golang.org,direct
ARG TARGETOS
ARG TARGETARCH
ENV GOPROXY=${GOPROXY}
WORKDIR /build
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=web /build/web/dist ./web/dist
RUN CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-$(go env GOARCH)} \
    go build -trimpath \
    -ldflags "-s -w -X main.version=${VERSION}" \
    -o /out/querydeck ./cmd/querydeck

FROM alpine:3.22
ARG VERSION
LABEL org.opencontainers.image.title="QueryDeck" \
      org.opencontainers.image.description="Self-hosted web IDE for databases, Redis, MongoDB, and search stores" \
      org.opencontainers.image.source="https://github.com/bunnyzr/querydeck" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}"

RUN apk add --no-cache ca-certificates tzdata \
    && adduser -D -H -u 10001 querydeck \
    && mkdir -p /data \
    && chown querydeck:querydeck /data

COPY --from=server /out/querydeck /usr/local/bin/querydeck

USER querydeck
ENV QUERYDECK_ADDR=0.0.0.0:8080 \
    QUERYDECK_DATA_DIR=/data

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/querydeck"]
