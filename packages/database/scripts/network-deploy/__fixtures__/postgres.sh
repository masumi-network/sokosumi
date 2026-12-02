#!/usr/bin/env bash
# Private TLS fixture. The CI package job already pulls this PostgreSQL 17 image.
set -euo pipefail
port=$1
if [[ ${2:-} != container && $(uname -s) == Linux ]]; then
  container="deploy-tls-$(openssl rand -hex 8)"
  owned=$(docker run --detach --name "$container" --user postgres --entrypoint sleep \
    --publish "127.0.0.1:$port:5432" --volume "$0:/fixture.sh:ro" pgvector/pgvector:pg17 infinity)
  trap 'docker rm --force "$owned" >/dev/null' EXIT
  trap 'exit 1' INT TERM
  docker exec --interactive "$owned" bash /fixture.sh 5432 container
  exit
fi
root=$(mktemp -d)
cd "$root"
trap 'if [[ -f data/postmaster.pid ]]; then pg_ctl -D data -m immediate -w stop >/dev/null; fi; cd /; rm -r -- "$root"' EXIT
trap 'exit 1' INT TERM
[[ $(pg_ctl --version) == *" 17."* ]]
initdb -D data -U canary_user --encoding=UTF8 --locale=C -A trust >/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout ca.key -out ca.crt -subj /CN=fixture-ca \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -keyout data/server.key -out leaf.csr -subj /CN=fixture 2>/dev/null
chmod 600 data/server.key
for variant in match mismatch; do
  san=IP:127.0.0.1
  [[ $variant == match ]] || san=DNS:other.invalid
  printf '%s\n' "subjectAltName=$san" 'basicConstraints=critical,CA:FALSE' \
    'keyUsage=critical,digitalSignature,keyEncipherment' 'extendedKeyUsage=serverAuth' > leaf.ext
  openssl x509 -req -in leaf.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 1 \
    -extfile leaf.ext -out "$variant.crt" 2>/dev/null
done
printf 'CA %s\n' "$(openssl base64 -A -in ca.crt)"
address=127.0.0.1
[[ ${2:-} != container ]] || address='*'
while read -r mode; do
  [[ ! -f data/postmaster.pid ]] || pg_ctl -D data -m fast -w stop >/dev/null
  case $mode in
    match|mismatch) cp "$mode.crt" data/server.crt; ssl=on ;;
    plain) ssl=off ;;
    *) exit 2 ;;
  esac
  pg_ctl -D data -o "-p $port -k $root -c listen_addresses=$address -c timezone=UTC -c ssl=$ssl" -l server.log -w start >/dev/null
  echo READY
done
