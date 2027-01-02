#!/bin/sh
# 做升版測試用的映像：只把 jar 內嵌的版號改成 <版號>，其他和基底映像相同。
# 用法：upgrade-images.sh <基底映像> <目標映像> <版號> [broken]
# broken：網頁正常，但 nginx 起不來。
set -eu

if [ $# -lt 3 ] || [ $# -gt 4 ] || { [ $# -eq 4 ] && [ "$4" != broken ]; }; then
	echo "usage: $0 <base image> <target image> <version> [broken]" >&2
	exit 2
fi
if ! printf '%s\n' "$3" | grep -Eqx '[0-9]{1,9}(\.[0-9]{1,9}){2}'; then
	echo "not a three part version: $3" >&2
	exit 2
fi

docker build --quiet --tag "$2" --build-arg BASE="$1" --build-arg VERSION="$3" --build-arg BROKEN="${4:-}" - <<'DOCKERFILE'
ARG BASE
FROM ${BASE} AS base

FROM eclipse-temurin:17-jdk-alpine AS jar
ARG VERSION
WORKDIR /work
COPY --from=base /home/nginxWebUI.jar app.jar
RUN set -eu; file=META-INF/maven/com.cym/nginxWebUI/pom.properties; \
	jar xf app.jar "$file"; \
	sed -i "s/^version=.*/version=$VERSION/" "$file"; \
	grep -qx "version=$VERSION" "$file"; \
	jar uf app.jar "$file"

FROM base
ARG BROKEN
COPY --from=jar /work/app.jar /home/nginxWebUI.jar
RUN if [ "$BROKEN" = broken ]; then \
		nginx=$(readlink -f "$(command -v nginx)") \
		&& printf '#!/bin/sh\necho "nginx is broken on purpose" >&2\nexit 1\n' > "$nginx"; \
	fi
DOCKERFILE
