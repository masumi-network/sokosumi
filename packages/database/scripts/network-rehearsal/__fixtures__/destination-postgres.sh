#!/usr/bin/env bash
# Run a TLS-only fixture on the CI job's PG17 image or the builder's native PG17.
set -euo pipefail
port=$1
if [[ $(uname -s) == Linux && ${2:-} != container ]]; then
  owned=$(docker run --detach --user postgres --entrypoint sleep \
    --publish "127.0.0.1:$port:5432" --volume "$0:/fixture.sh:ro" pgvector/pgvector:pg17 infinity)
  trap 'docker rm --force "$owned" >/dev/null' EXIT
  trap 'exit 1' INT TERM
  docker exec --interactive "$owned" bash /fixture.sh 5432 container
  exit
fi
root=$(mktemp -d)
cd "$root"
trap 'if [[ -f data/postmaster.pid ]]; then pg_ctl -D data -m fast -w stop >/dev/null; fi; cd /; rm -r -- "$root"' EXIT
trap 'exit 1' INT TERM
if [[ $(uname -s) == Darwin && -x /opt/homebrew/opt/postgresql@17/bin/pg_ctl ]]; then
  export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"
fi
[[ $(pg_ctl --version) == *" 17."* ]] || { echo "PostgreSQL 17 tools required." >&2; exit 1; }
initdb -D data -U fixture_owner --encoding=UTF8 --locale=C -A scram-sha-256 \
  --pwfile=<(echo secret_canary) >/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout ca.key -out ca.crt -subj /CN=placement-test-ca \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -keyout data/server.key -out leaf.csr -subj /CN=localhost 2>/dev/null
chmod 600 data/server.key
printf '%s\n' 'subjectAltName=DNS:localhost' 'extendedKeyUsage=serverAuth' > leaf.ext
openssl x509 -req -in leaf.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 1 \
  -extfile leaf.ext -out data/server.crt 2>/dev/null
printf '%s\n' 'hostnossl all all all reject' 'hostssl all all all scram-sha-256' > data/pg_hba.conf
address=127.0.0.1
[[ ${2:-} != container ]] || address='*'
pg_ctl -D data -o "-p $port -k $root -c listen_addresses=$address -c timezone=UTC -c ssl=on" -l server.log -w start >/dev/null
openssl base64 -A -in ca.crt
echo
cat >/dev/null
