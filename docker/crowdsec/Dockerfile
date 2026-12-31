# Custom CrowdSec image for nginxWebUI stack
# Bakes acquisition / profiles / notification config and the hub content (log parsers + AppSec WAF)
# into the image, so the container starts without reaching the CrowdSec hub.
# Runtime secrets (BOUNCER_KEY, ABUSEIPDB_API_KEY) still come from .env
FROM crowdsecurity/crowdsec:v1.8.3

# The official start script runs `cscli hub upgrade` on every start when the data dir is a volume
# (compose always mounts one); this switch turns that off. Hub content only changes by rebuilding the image.
ENV NO_HUB_UPGRADE=true

# The stock image keeps its config in /staging/etc/crowdsec and copies it to /etc/crowdsec on first start.
# Build the final /etc/crowdsec here instead and install the hub content with it.
# AppSec rule sources are only virtual patching (appsec-virtual-patching) and the OWASP CRS (appsec-crs).
RUN set -eux; \
    mkdir -p /etc/crowdsec; \
    cp -a /staging/etc/crowdsec/. /etc/crowdsec/; \
    cscli hub update; \
    cscli parsers install crowdsecurity/docker-logs crowdsecurity/cri-logs; \
    cscli collections install \
        crowdsecurity/nginx \
        crowdsecurity/http-cve \
        crowdsecurity/base-http-scenarios \
        crowdsecurity/appsec-virtual-patching \
        crowdsecurity/appsec-crs

# Data files the hub items download (CRS rule data etc.) land in /var/lib/crowdsec/data, which compose hides
# behind a volume. The start script symlinks everything in /staging/var/lib/crowdsec/data into that volume,
# so move them there.
RUN find /var/lib/crowdsec/data -mindepth 1 -maxdepth 1 ! -name 'crowdsec.db*' \
        -exec mv -n {} /staging/var/lib/crowdsec/data/ \;

# The start script also runs `cscli parsers install` for docker-logs / cri-logs on every start, and every
# `cscli ... install` asks version.crowdsec.net for the latest version first (fails without network, and
# `set -e` then stops the container). Both parsers are installed above, so those two lines are removed.
RUN sed -i '/cscli_if_clean parsers install crowdsecurity\/\(docker\|cri\)-logs/d' /docker_start.sh \
    && ! grep -q 'crowdsecurity/\(docker\|cri\)-logs' /docker_start.sh

# Raise the alert cap so a busy week of WAF alerts stays in CrowdSec until nginxWebUI has copied it (E-394).
COPY config.yaml.local /etc/crowdsec/config.yaml.local
COPY acquis.yml     /etc/crowdsec/acquis.yaml
COPY appsec.yaml    /etc/crowdsec/acquis.d/appsec.yaml
COPY profiles.yaml  /etc/crowdsec/profiles.yaml
# nginxwebui/challenge-fail(-answer): clients that do not pass the nginxWebUI challenge page (E-387)
COPY nwu-challenge-fail.yaml /etc/crowdsec/scenarios/nwu-challenge-fail.yaml
COPY abuseipdb.yaml /etc/crowdsec/notifications/abuseipdb.yaml

# WAF rule tuning (E-395): one custom appsec-config replaces the two stock ones (same content until the admin
# changes something), the rule catalog is exported here so it exists offline, and a watcher applies new configs.
COPY nwu-custom.yaml /nwu/nwu-custom.default.yaml
# GNU coreutils: the watcher copies files from the shared volume with /bin/cp -P, which (unlike busybox cp) opens the
# source with O_NOFOLLOW, and with /usr/bin/timeout; busybox cp would follow a symlink swapped in at the last moment.
# Alpine installs GNU cp at /bin/cp (replacing the busybox applet), not /usr/bin/cp.
RUN apk add --no-cache coreutils     && /bin/cp --version | grep -q coreutils     && /usr/bin/timeout --version | grep -q coreutils
COPY nwu-waf-catalog.sh nwu-waf-watch.sh /nwu/
# CRS version the WAF catalog is built from (hub files in /staging/var/lib/crowdsec/data/crs/<version>/).
# The build stops when the hub installs a different version; update this value after reviewing the new rules.
ARG CRS_VERSION=4.0.0-rc1
ENV CRS_VERSION=${CRS_VERSION}
RUN set -eux; \
    export CRS_VERSION; \
    chmod 755 /nwu/nwu-waf-catalog.sh /nwu/nwu-waf-watch.sh; \
    cp /nwu/nwu-custom.default.yaml /etc/crowdsec/appsec-configs/nwu-custom.yaml; \
    sh /nwu/nwu-waf-catalog.sh /nwu/catalog; \
    test -s /nwu/catalog/vpatch.json; test -s /nwu/catalog/crs.tsv; test -s /nwu/catalog/meta.json

# Daily hub update (E-981). hub-items.txt lists what it upgrades, one "<type> <name>" per line: every installed collection
# except the CRS one, then the installed parsers that no installed collection contains. hub-built-at is the time the hub
# index was downloaded, not the time of this step, so a cached hub layer does not look newer than it is.
COPY nwu-hub-update.sh /nwu/
RUN set -eux; \
    chmod 755 /nwu/nwu-hub-update.sh; \
    index=/etc/crowdsec/hub/.index.json; \
    t="$(mktemp -d)"; \
    cscli collections list -o json > "$t/collections.json"; \
    cscli parsers list -o json > "$t/parsers.json"; \
    yq -p=json -oy -r '.collections[].name' "$t/collections.json" > "$t/collections"; \
    yq -p=json -oy -r '.parsers[].name' "$t/parsers.json" > "$t/parsers"; \
    for c in $(cat "$t/collections"); do \
        NAME="$c" yq -p=json -oy -r '(.collections[strenv(NAME)].parsers // []) | .[]' "$index"; \
    done > "$t/contained"; \
    test -s "$t/contained"; \
    { grep -vxF crowdsecurity/appsec-crs "$t/collections" | sed 's/^/collections /'; \
      grep -vxFf "$t/contained" "$t/parsers" | sed 's/^/parsers /'; } > /nwu/hub-items.txt; \
    rm -rf "$t"; \
    grep -q '^collections ' /nwu/hub-items.txt; grep -q '^parsers ' /nwu/hub-items.txt; \
    date -u -r "$index" +%Y-%m-%dT%H:%M:%SZ > /nwu/hub-built-at

# Start wrapper: hands the nginxWebUI machine password (secrets file or env) to the official start script,
# which registers the machine with `cscli machines add --force` on every start.
COPY nwu-start.sh /nwu-start.sh
RUN chmod 755 /nwu-start.sh
ENTRYPOINT ["/bin/bash", "/nwu-start.sh"]
