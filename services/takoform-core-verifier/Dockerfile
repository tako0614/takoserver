FROM golang:1.26.11-alpine3.23@sha256:23f198931d4bd83b4f5a613bd75656257ae8bf832dcbc2db80e1050b5219ca2a AS build
# The digest selects the image; this proves it carries the audited toolchain.
RUN test "$(go env GOVERSION)" = "go1.26.11"

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY server ./server
COPY verifier ./verifier
ARG TAKOFORM_CORE_VERIFIER_ARTIFACT_DIGEST
RUN test -n "$TAKOFORM_CORE_VERIFIER_ARTIFACT_DIGEST" && \
    CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o /out/takoform-core-verifier ./cmd/server
RUN mkdir -p /out/tmp && chmod 1777 /out/tmp

FROM scratch
COPY --from=build /out/takoform-core-verifier /takoform-core-verifier
COPY --from=build --chmod=1777 /out/tmp /tmp
ARG TAKOFORM_CORE_VERIFIER_ARTIFACT_DIGEST
ENV TAKOFORM_CORE_VERIFIER_ARTIFACT_DIGEST=$TAKOFORM_CORE_VERIFIER_ARTIFACT_DIGEST
ENV TMPDIR=/tmp
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/takoform-core-verifier"]
