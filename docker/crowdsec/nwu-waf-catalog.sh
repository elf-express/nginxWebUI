#!/bin/sh
# Exports the installed AppSec rules as the nginxWebUI WAF rule catalog (E-395). Runs at image build time.
#   vpatch.json : [{name, description, label, cves[]}] from /etc/crowdsec/appsec-rules/vpatch-*.yaml
#   crs.tsv     : <id>\t<paranoia level>\t<msg> for CRS rules 911000-944999 (REQUEST-9*.conf, one rule per line)
#   meta.json   : {generatedAt, crowdsec}
# CRS_VERSION (set by the Dockerfile) is the CRS version the image is built for; the hub stores that version's
# rule files in <data dir>/crs/<version>/. The build stops when the installed CRS is not that version.
set -e
dir=${1:-/nwu/catalog}
crs_version=${CRS_VERSION:?CRS_VERSION is not set}
data_dir=${CRS_DATA_DIR:-/staging/var/lib/crowdsec/data}
crs_dir=$data_dir/crs/$crs_version
set -- "$crs_dir"/REQUEST-9*.conf
if [ ! -f "$1" ]; then
  echo "nwu-waf-catalog: CRS $crs_version is not installed (no $crs_dir/REQUEST-9*.conf)." >&2
  echo "nwu-waf-catalog: installed CRS versions: $(ls "$data_dir/crs" 2>/dev/null | tr '\n' ' ')" >&2
  echo "nwu-waf-catalog: review the new CRS rules, then update CRS_VERSION in docker/crowdsec/Dockerfile." >&2
  exit 1
fi
mkdir -p "$dir"
yq ea -o=json -I=0 '[. | select(.name | test("^crowdsecurity/vpatch-")) | {"name": .name, "description": (.description // ""), "label": (.labels.label // ""), "cves": [(.labels.classification // [])[] | select(test("^cve\.")) | sub("^cve\.", "")]}]' /etc/crowdsec/appsec-rules/vpatch-*.yaml > "$dir/vpatch.json.tmp"
awk -v q="'" '
  /id:9(1[1-9]|[2-3][0-9]|4[0-4])[0-9][0-9][0-9]/ {
    if (!match($0, /id:[0-9]+/)) next
    id = substr($0, RSTART + 3, RLENGTH - 3)
    msg = ""; p = index($0, "msg:" q)
    if (p > 0) { rest = substr($0, p + 5); e = index(rest, q); msg = substr(rest, 1, e - 1) }
    pl = ""; if (match($0, /paranoia-level\/[0-9]/)) pl = substr($0, RSTART + 15, 1)
    print id "\t" pl "\t" msg
  }' "$@" > "$dir/crs.tsv.tmp"
AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)" CS="$(cscli version 2>&1 | sed -n 's/^version: *//p' | head -n 1)" \
  yq -n -o=json -I=0 '.generatedAt = strenv(AT) | .crowdsec = strenv(CS)' > "$dir/meta.json.tmp"
mv "$dir/vpatch.json.tmp" "$dir/vpatch.json"
mv "$dir/crs.tsv.tmp" "$dir/crs.tsv"
mv "$dir/meta.json.tmp" "$dir/meta.json"
