#!/usr/bin/env bash
# Run from a local checkout. Uses only committed files and a new CLI project.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
for tool in git docker bun node npm tar; do
  command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
node -e 'if (+process.versions.node.split(".")[0] < 24) throw Error("Use Node 24 or newer")'
if [[ "${GITHUB_ACTIONS:-}" == true && "${CI:-}" == true ]]; then
  review=no
elif [[ -z "${CI:-}" && -t 1 ]]; then
  review=yes
else
  echo "Start from an interactive terminal." >&2
  exit 1
fi
case "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" in
  unix://*) ;;
  *) echo "Choose a local Docker context." >&2; exit 1 ;;
esac
if [[ -n "${DOCKER_HOST:-}" ]]; then echo "Unset DOCKER_HOST for local review." >&2; exit 1; fi
work="$(mktemp -d "${TMPDIR:-/tmp}/fosty-review-XXXXXXXX")"
echo "Preparing $(git rev-parse --short HEAD) in $work"
git archive HEAD foster-app supabase/tests supabase/migrations | tar -x -C "$work"
cd "$work"
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID
(cd foster-app && bun install --frozen-lockfile)
npm install --prefix "$work/tools" supabase@2.75.0 pg@8.23.1 playwright@1.62.1
export NODE_PATH="$work/tools/node_modules"
cli="$NODE_PATH/.bin/supabase"
mkdir stack
cd stack
"$cli" init
node <<'JS'
const fs = require("node:fs");
const file = "supabase/config.toml";
let config = fs.readFileSync(file, "utf8");
const id = "fosty-review-" + require("node:crypto").randomUUID();
config = config.replace(/^project_id = .*$/m, 'project_id = "' + id + '"')
  .replace(/^site_url = .*$/m, 'site_url = "http://127.0.0.1:4173"')
  .replace(/(\[auth\.email\][^[]*?)enable_confirmations = false/, "$1enable_confirmations = true")
  .replace(/^email_sent = .*$/m, "email_sent = 30");
if (!config.includes(id) || !/\[auth\.email\][^[]*enable_confirmations = true/.test(config))
  throw Error("Unexpected CLI configuration");
fs.writeFileSync(file, config);
fs.writeFileSync("review-id", id);
JS
# Bind published ports to this machine. Never stop a different project.
network="$(cat review-id)"
docker network create --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 "$network" >/dev/null
trap '"$cli" stop >/dev/null || echo "Check the temporary project in $work/stack"' EXIT
"$cli" start --network-id "$network" -x studio,imgproxy,edge-runtime,logflare,vector,supavisor >/dev/null
"$cli" status -o json | FOSTY_DISPOSABLE=yes FOSTY_OWNER_REVIEW="$review" node "$work/foster-app/e2e/local-supabase.cjs"
