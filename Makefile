.PHONY: build build-web test clean docker-build

build-web:
	bun install --cwd web --frozen-lockfile
	bun run --cwd web build

build: build-web
	CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o threat-map .

test: build-web
	go test -v -race ./...

clean:
	rm -rf threat-map web/dist

docker-build:
	docker build -t threat-map:latest .
