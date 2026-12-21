#!/usr/bin/env bash
# Offline acceptance for Flowline: unpack the commit, install from the staged pnpm store, build,
# then smoke-test what users get (the CLI, and the board served on localhost, opened in a real
# browser), then run the work items' acceptance checks against the running board.
# stdout carries exactly one JSON verdict; every log goes to stderr.
set -euo pipefail

: "${PROJECT_ARCHIVE:?}" "${COMMIT:?}" "${ASSETS:?}" "${CHECKS:?}"
REF="${REF:-}"

work=$(mktemp -d "$HOME/acceptance-XXXXXX")
server_pid=""
browser_name="flowline-acceptance-$$"

cleanup() {
  if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true; fi
  docker rm -f "$browser_name" >/dev/null 2>&1 || true
  chmod -R u+w "$work" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

log() { echo "acceptance: $*" >&2; }
stale() { echo "$1" >&2; exit 2; }

failures=()
checks_json="$work/checks.json"
echo '{}' > "$checks_json"

verdict() {
  python3 - "$COMMIT" "$1" "$checks_json" "$2" <<'PY'
import json, sys
commit, passed, checks_file, detail = sys.argv[1], sys.argv[2] == "true", sys.argv[3], sys.argv[4]
with open(checks_file) as f:
    checks = json.load(f)
print(json.dumps({"commit": commit, "pass": passed, "detail": detail, "checks": checks}))
PY
}

record_check() {
  python3 - "$checks_json" "$1" "$2" <<'PY'
import json, sys
path, name, result = sys.argv[1:]
with open(path) as f:
    checks = json.load(f)
checks[name] = result
with open(path, "w") as f:
    json.dump(checks, f)
PY
}

# --- Unpack the project and the toolchain ---
mkdir -p "$work/unpack"
tar -xf "$PROJECT_ARCHIVE" -C "$work/unpack"
project="$work/unpack"
if [ ! -f "$project/package.json" ]; then
  entries=("$work"/unpack/*)
  if [ "${#entries[@]}" -eq 1 ] && [ -f "${entries[0]}/package.json" ]; then project="${entries[0]}"; fi
fi
[ -f "$project/package.json" ] || { log "no package.json in $PROJECT_ARCHIVE"; exit 1; }

[ -x "$ASSETS/node/bin/node" ] || stale "Assets are stale: run flowline assets"
[ -x "$ASSETS/pnpm/node_modules/.bin/pnpm" ] || stale "Assets are stale: run flowline assets"
[ -f "$ASSETS/lockfiles.sha256" ] || stale "Assets are stale: run flowline assets"

mkdir -p "$work/node"
cp -a "$ASSETS/node/." "$work/node/"
cp -a "$ASSETS/pnpm" "$work/pnpm"
export PATH="$work/node/bin:$work/pnpm/node_modules/.bin:$PATH"
export npm_config_cache="$work/npm-cache"
export XDG_STATE_HOME="$work/xdg-state" XDG_CONFIG_HOME="$work/xdg-config" XDG_CACHE_HOME="$work/xdg-cache" XDG_DATA_HOME="$work/xdg-data"
export CI=true

# --- Lockfiles must match what was staged ---
if ! (cd "$project" && sha256sum -c --quiet "$ASSETS/lockfiles.sha256" >&2); then
  stale "Assets are stale: run flowline assets"
fi

# --- Install offline from copies of the staged store and metadata cache ---
log "copying the pnpm store"
cp -a "$ASSETS/pnpm-store" "$work/pnpm-store"
cp -a "$ASSETS/pnpm-cache" "$work/pnpm-cache"
chmod -R u+w "$work/pnpm-store" "$work/pnpm-cache"
log "installing offline"
if ! (cd "$project" && pnpm install --offline --frozen-lockfile \
      --store-dir "$work/pnpm-store" --cache-dir "$work/pnpm-cache" >&2); then
  echo "Offline install failed: the staged assets do not cover the lockfile; run flowline assets" >&2
  exit 2
fi

# --- Build ---
log "building"
build_log="$work/build.log"
if ! (cd "$project" && pnpm run build >"$build_log" 2>&1); then
  cat "$build_log" >&2
  verdict false "pnpm run build failed: $(tail -c 1500 "$build_log")"
  exit 0
fi
cat "$build_log" >&2

# --- Smoke test: the CLI ---
cli_log="$work/cli.log"
if (cd "$project" && node dist/cli.js --help >"$cli_log" 2>&1) && grep -q "flowline" "$cli_log"; then
  log "flowline --help ok"
else
  cat "$cli_log" >&2
  failures+=("flowline --help failed: $(tail -c 800 "$cli_log")")
fi

# --- Smoke test: the board, served from the built project on localhost ---
PORT=4111
APP_URL="http://127.0.0.1:$PORT/"
server_log="$work/server.log"
(
  cd "$project"
  exec env FACTORY_PROJECT="$project" FACTORY_STATE="$work/state" PORT="$PORT" \
    node dist/cli.js server start --attach
) >"$server_log" 2>&1 &
server_pid=$!

up=false
for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null "${APP_URL}api/data" 2>/dev/null; then up=true; break; fi
  kill -0 "$server_pid" 2>/dev/null || break
  sleep 0.5
done
cat "$server_log" >&2

if ! $up; then
  failures+=("the board did not start: $(tail -c 1500 "$server_log")")
else
  page=$(curl -fsS "$APP_URL" 2>&1 || true)
  data=$(curl -fsS "${APP_URL}api/data" 2>&1 || true)
  if ! grep -q '<h1>Flowline</h1>' <<<"$page" || grep -q '{{repo}}' <<<"$page"; then
    failures+=("GET / did not serve the board: $(head -c 500 <<<"$page")")
  elif ! python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert isinstance(d["cards"], list) and isinstance(d["columns"], list) and d["repo"]' "$data" 2>/dev/null; then
    failures+=("GET /api/data did not return the board's data: $(head -c 500 <<<"$data")")
  else
    log "board serves / and /api/data"
  fi
fi

# --- Smoke test: open the board in a real browser, offline ---
# The browser container has no network, so it runs its own copy of the built board on its own
# loopback, from the same read-only work directory, and Chromium opens it there.
BROWSER_IMAGE=""
if [ -s "$ASSETS/browser-image.tar" ]; then
  log "loading the browser image"
  if docker load -i "$ASSETS/browser-image.tar" >&2; then
    BROWSER_IMAGE=$(cat "$ASSETS/browser-image.name")
  else
    failures+=("docker load of the browser image failed")
  fi
fi

if [ -n "$BROWSER_IMAGE" ]; then
  browser_log="$work/browser.log"
  dom="$work/dom.html"
  if docker run --rm --name "$browser_name" --network none --user "$(id -u):$(id -g)" \
      -v "$work:$work:ro" -e HOME=/tmp -e PROJECT="$project" -e NODE_BIN="$work/node/bin" \
      "$BROWSER_IMAGE" bash -c '
        set -euo pipefail
        export PATH="$NODE_BIN:$PATH" CI=true
        cd "$PROJECT"
        FACTORY_PROJECT="$PROJECT" FACTORY_STATE=/tmp/state PORT=4111 node dist/cli.js server start --attach >/tmp/server.log 2>&1 &
        for _ in $(seq 1 60); do
          node -e "fetch(\"http://127.0.0.1:4111/api/data\").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" && break
          sleep 0.5
        done
        chrome=$(ls -d /ms-playwright/chromium-*/chrome-linux/chrome /ms-playwright/chromium_headless_shell-*/chrome-linux/headless_shell 2>/dev/null | head -1)
        [ -n "$chrome" ] || { echo "no Chromium in the image" >&2; exit 3; }
        "$chrome" --headless --no-sandbox --disable-gpu --disable-dev-shm-usage \
          --virtual-time-budget=10000 --dump-dom http://127.0.0.1:4111/ 2>/tmp/chrome.log || { cat /tmp/server.log /tmp/chrome.log >&2; exit 3; }
      ' >"$dom" 2>"$browser_log"; then
    if grep -qE 'id="updated"[^>]*>Updated [0-9]' "$dom" && grep -q 'id="pause-all"' "$dom"; then
      log "the board renders its data in Chromium"
    else
      cat "$browser_log" >&2
      failures+=("the board did not render its data in Chromium: $(grep -o 'id="updated"[^<]*' "$dom" | head -c 300)")
    fi
  else
    cat "$browser_log" >&2
    failures+=("could not open the board in Chromium: $(tail -c 800 "$browser_log")")
  fi
fi

# --- Checks for this project's work items ---
ran=0
for run in "$CHECKS"/*/run; do
  [ -e "$run" ] || continue
  dir=$(dirname "$run")
  name=$(basename "$dir")
  out="$work/check-$name.log"
  ran=$((ran + 1))
  log "check $name"
  set +e
  (cd "$dir" && APP_URL="$APP_URL" PROJECT_DIR="$project" BROWSER_IMAGE="$BROWSER_IMAGE" PATH="$PATH" ./run) >"$out" 2>&1
  code=$?
  set -e
  cat "$out" >&2
  case "$code" in
    0) result=pass ;;
    1) result=fail ;;
    *) result=error ;;
  esac
  record_check "$name" "$result"
  if [ "$result" != pass ]; then
    failures+=("check $name: $result (exit $code): $(tail -c 1000 "$out")")
  fi
done

if [ "${#failures[@]}" -eq 0 ]; then
  detail="Built ${REF:-$COMMIT} offline; flowline --help runs; the board serves / and /api/data"
  [ -n "$BROWSER_IMAGE" ] && detail+=" and renders its data in Chromium"
  detail+="; $ran acceptance check(s) passed."
  verdict true "$detail"
else
  detail=$(printf '%s\n' "${failures[@]}")
  verdict false "$detail"
fi
exit 0
