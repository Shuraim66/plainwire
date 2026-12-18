# Plainwire CLI as an MCP stdio server (used by Glama and other MCP hosts).
FROM golang:1.27-alpine AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
COPY cli/go.mod cli/go.sum ./
RUN go mod download
COPY cli/ ./
RUN go build -trimpath -ldflags="-s -w" -o /plainwire ./cmd/plainwire

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /plainwire /plainwire
WORKDIR /workspace
ENTRYPOINT ["/plainwire", "mcp"]
