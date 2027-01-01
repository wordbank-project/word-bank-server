#!/usr/bin/env bash
# Deploys this repo's committed code to the production server (words.wordbankapp.com):
# backs up the database, builds the image, ships it to the droplet, restarts the
# container, and checks it. If the new version isn't healthy, it rolls back on its own.
#
# Usage (from anywhere, on the Mac):
#   ./scripts/deploy_production_server.sh                 # deploy to ssh host "wordbank"
#   ./scripts/deploy_production_server.sh <ssh-host>
#   ./scripts/deploy_production_server.sh --rollback      # go back to the previous version
#   ./scripts/deploy_production_server.sh --allow-dirty   # skip the "committed and pushed" check
#
# Steps:
#   1. checks: clean tree, HEAD == origin/main, Docker Desktop running, lint + build
#   2. backup:  scripts/backup_production_db.sh (the deploy stops if it fails)
#   3. build:   linux/amd64 image (the droplet is x86, this Mac is arm)
#   4. keep:    tags the image the server runs now as word-bank-server:previous
#   5. ship:    docker save | gzip | ssh ... docker load (no registry)
#   6. restart: recreates the container; the words stay in the words-data volume
#   7. check:   /v1 answers, the analyze routes exist (incl. the old /v1/analyze the
#               Android beta uses), words are suggested, and no words went missing. No AI quota is used
#               and nothing is posted to the word wall.
#
# Secrets stay on the droplet in /root/word-bank.env; this script never sees them.

set -euo pipefail

HOST="wordbank"
ROLLBACK=0
ALLOW_DIRTY=0
for arg in "$@"; do
  case "$arg" in
    --rollback) ROLLBACK=1 ;;
    --allow-dirty) ALLOW_DIRTY=1 ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    -*) echo "Unknown option: $arg" >&2; exit 1 ;;
    *) HOST="$arg" ;;
  esac
done

REPO="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="word-bank-server"
CONTAINER="word-bank"
PUBLIC_API="${PUBLIC_API:-https://words.wordbankapp.com/v1}"

say() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nDEPLOY FAILED: %s\n' "$*" >&2; exit 1; }

# Recreates the container from the given image, with the same flags production has
# always used. Shared by the deploy and the rollback so the two can't drift apart.
start_container() {
  local image="$1"
  ssh "$HOST" "docker stop $CONTAINER >/dev/null 2>&1 || true; docker rm $CONTAINER >/dev/null 2>&1 || true; docker run -d --name $CONTAINER --restart unless-stopped --log-opt max-size=10m --log-opt max-file=3 -p 127.0.0.1:4000:4000 -v words-data:/app/data --env-file /root/word-bank.env $image" >/dev/null
}

# Waits up to 30 s for the server to answer on the droplet itself.
wait_until_up() {
  local i
  for i in $(seq 1 15); do
    if ssh "$HOST" "curl -fsS -o /dev/null http://localhost:4000/v1" 2>/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# Prints the HTTP status of a request to the public API. Extra args go to curl.
status_of() {
  local path="$1"
  shift
  curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@" "$PUBLIC_API$path" || echo "000"
}

rollback() {
  say "Rolling back to the previous version..."
  if ! ssh "$HOST" "docker image inspect $IMAGE:previous >/dev/null 2>&1"; then
    fail "there is no $IMAGE:previous image on '$HOST' to roll back to."
  fi
  start_container "$IMAGE:previous"
  if wait_until_up; then
    echo "    The previous version is running again."
  else
    echo "    The previous version did NOT come back. Check: ssh $HOST 'docker logs --tail 50 $CONTAINER'" >&2
  fi
}

if [[ "$ROLLBACK" -eq 1 ]]; then
  rollback
  exit 0
fi

# ---- 1. checks ------------------------------------------------------------
cd "$REPO"
if [[ "$ALLOW_DIRTY" -eq 0 ]]; then
  say "Checking that production gets committed and pushed code..."
  if [[ -n "$(git status --porcelain)" ]]; then
    git status --short
    fail "uncommitted changes in $REPO. Commit them, or pass --allow-dirty."
  fi
  git fetch --quiet origin main
  if [[ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]]; then
    fail "HEAD is not the same as origin/main. Push (or pull) first, or pass --allow-dirty."
  fi
fi
COMMIT="$(git rev-parse --short HEAD)"

if ! docker info >/dev/null 2>&1; then
  say "Starting Docker Desktop..."
  open -a Docker
  for _ in $(seq 1 30); do
    docker info >/dev/null 2>&1 && break
    sleep 2
  done
  docker info >/dev/null 2>&1 || fail "Docker Desktop didn't start. Open it by hand and run this again."
fi

say "Lint and build..."
npm run --silent lint
npm run --silent build

# ---- 2. backup ------------------------------------------------------------
say "Backing up the production database..."
BACKUP_OUTPUT="$("$REPO/scripts/backup_production_db.sh" "$HOST" "$CONTAINER")" || fail "the backup failed, nothing was deployed."
echo "$BACKUP_OUTPUT"
WORDS_BEFORE="$(printf '%s\n' "$BACKUP_OUTPUT" | sed -n 's/.*Done: \([0-9][0-9]*\) words.*/\1/p')"
# The backup's path is the line right after "Done:".
BACKUP_FILE="$(printf '%s\n' "$BACKUP_OUTPUT" | awk '/Done:/ { getline; sub(/^ +/, ""); print; exit }')"

# ---- 3. build -------------------------------------------------------------
say "Building the image for linux/amd64 (commit $COMMIT)..."
docker buildx build --platform linux/amd64 -t "$IMAGE" "$REPO" --load

# ---- 4. keep the current version --------------------------------------------
# Tag the image the running container uses, not whatever is called "latest": after a
# failed deploy, "latest" is the broken build, and that must never become "previous".
say "Keeping the current version as $IMAGE:previous..."
if ! ssh "$HOST" "docker tag \"\$(docker inspect --format '{{.Image}}' $CONTAINER)\" $IMAGE:previous" 2>/dev/null; then
  echo "    No running container to keep (first deploy?). Continuing."
fi

# ---- 5. ship ----------------------------------------------------------------
say "Sending the image to '$HOST'..."
docker save "$IMAGE" | gzip | ssh "$HOST" 'gunzip | docker load'

# ---- 6. restart ---------------------------------------------------------------
say "Restarting the server (a few seconds offline)..."
start_container "$IMAGE"

# ---- 7. check -----------------------------------------------------------------
say "Checking the new version..."
PROBLEMS=()
if ! wait_until_up; then
  PROBLEMS+=("the server doesn't answer on the droplet")
else
  code="$(status_of "")"
  [[ "$code" == "200" ]] || PROBLEMS+=("GET /v1 gave $code, expected 200")

  # An empty body is rejected with 400 before any AI call, so this proves the route
  # exists (a missing route is 404) without using quota.
  for route in /analyze/sentences /analyze /analyze/book-notes /analyze/book-review; do
    code="$(status_of "$route" -X POST -H 'Content-Type: application/json' -d '{}')"
    [[ "$code" == "400" ]] || PROBLEMS+=("POST /v1$route gave $code, expected 400")
  done

  # Every word list must be in the image: each of these letters starts words in that language.
  for query in "en&q=flo" "nl&q=hui" "fr&q=mai" "el&q=%CF%83%CF%80"; do
    answer="$(curl -s --max-time 20 "$PUBLIC_API/words/suggest?lang=$query" || true)"
    [[ "$answer" == '{"words":["'* ]] || PROBLEMS+=("GET /v1/words/suggest?lang=$query gave no words")
  done

  words_now="$(curl -s --max-time 20 "$PUBLIC_API/words?limit=1&includeTotal=true" | sed -n 's/.*"totalCount":\([0-9][0-9]*\).*/\1/p')"
  if [[ -z "$words_now" ]]; then
    PROBLEMS+=("couldn't read the word count")
  elif [[ -n "$WORDS_BEFORE" && "$words_now" -lt "$WORDS_BEFORE" ]]; then
    PROBLEMS+=("only $words_now words, the backup had $WORDS_BEFORE")
  fi
fi

if [[ "${#PROBLEMS[@]}" -gt 0 ]]; then
  printf '    - %s\n' "${PROBLEMS[@]}" >&2
  echo "    Last log lines:" >&2
  ssh "$HOST" "docker logs --tail 30 $CONTAINER" >&2 || true
  rollback
  fail "the new version wasn't healthy, so production is back on the previous one. Backup: $BACKUP_FILE"
fi

say "Deployed $COMMIT: ${words_now} words, all routes answer."
echo "    Backup: $BACKUP_FILE"
echo "    Roll back with: $0 --rollback"
