#!/usr/bin/env bash
# Private TLS fixture. The CI package job already pulls this PostgreSQL 17 image.
set -euo pipefail
port=$1
if [[ ${2:-} != container && $(uname -s) == Linux ]]; then
  container="deploy-tls-$(openssl rand -hex 8)"
  echo "CONTAINER $container" >&2
  owned=$(docker run --detach --name "$container" --user postgres --entrypoint sleep \
    --network host --volume "$0:/fixture.sh:ro" pgvector/pgvector:pg17 infinity)
  trap 'docker rm --force "$owned" >/dev/null' EXIT
  trap 'exit 1' INT TERM
  docker exec --interactive "$owned" bash /fixture.sh "$port" container
  exit
fi
root=$(mktemp -d)
cd "$root"
trap 'if [[ -f data/postmaster.pid ]]; then pg_ctl -D data -m immediate -w stop >/dev/null; fi; cd /; rm -r -- "$root"' EXIT
trap 'exit 1' INT TERM
version=$(pg_ctl --version)
[[ $version =~ [[:space:]]17\. || ( ${2:-} != container && $version =~ [[:space:]]18\. ) ]] || exit 1
initdb -D data -U canary_user --encoding=UTF8 --locale=C --auth-local=trust --auth-host=scram-sha-256 --pwfile=<(printf '%s\n' canary_pw) >/dev/null
cp data/pg_hba.conf scram.hba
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
while read -r mode; do
  [[ ! -f data/postmaster.pid ]] || pg_ctl -D data -m fast -w stop >/dev/null
  cp scram.hba data/pg_hba.conf
  case $mode in
    match|mismatch) cp "$mode.crt" data/server.crt; ssl=on ;;
    password)
      cp match.crt data/server.crt
      printf '%s\n' 'local all all trust' 'host all all 127.0.0.1/32 password' > data/pg_hba.conf
      ssl=on ;;
    plain) ssl=off ;;
    *) exit 2 ;;
  esac
  pg_ctl -D data -o "-p $port -k $root -c listen_addresses=127.0.0.1 -c timezone=UTC -c ssl=$ssl" -l server.log -w start >/dev/null
  if [[ $mode == match || $mode == password ]]; then
    # PG17 libpq requires a bound SCRAM exchange on the same verified TLS endpoint.
    bound=no
    if PGPASSWORD=canary_pw psql "host=127.0.0.1 port=$port user=canary_user dbname=postgres sslmode=verify-full sslrootcert=$root/ca.crt channel_binding=require" -XAtqc 'SELECT 1' >/dev/null 2>&1; then bound=yes; fi
    [[ $mode == match && $bound == yes || $mode == password && $bound == no ]]
  fi
  echo READY
done
