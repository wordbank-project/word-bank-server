#!/usr/bin/env bash
# Runs a TEST copy of word-bank-server on the Raspberry Pi, straight from this
# Mac's working tree — uncommitted changes included — so a change can be tried
# on the LAN before it's committed or deployed anywhere real.
#
# Unlike redeploy_to_pi.sh (which runs `git pull` on the Pi, so it only ever
# deploys committed + pushed code), this rsyncs the local files over and runs
# them *next to* whatever the Pi already runs, never in place of it:
#   - its own folder:    ~/word-bank-server-test (the Pi's git clone is untouched)
#   - its own container: word-bank-test, from the word-bank-server:test image
#   - its own port:      4001 (the regular container keeps 4000)
#   - its own volume:    words-data-test (test words never mix with real ones)
#
# Usage: ./scripts/deploy_test_server.sh [host]
# Examples:
#   ./scripts/deploy_test_server.sh                    # pi@192.168.0.223
#   ./scripts/deploy_test_server.sh 192.168.0.50       # user defaults to "pi" → pi@192.168.0.50
#   ./scripts/deploy_test_server.sh other@raspberrypi.local
#
# You type the Pi's password ONCE: the script opens one shared SSH connection
# up front (ControlMaster) and every later ssh/rsync call reuses it, then closes
# it on exit. With an SSH key on the Pi (`ssh-copy-id pi@192.168.0.223`) there's
# no password prompt at all.
#
# Then point the app at it in word-bank-app/.env.local (keep the /v1):
#   EXPO_PUBLIC_WORDS_FEED_API_URL=http://<pi-ip>:4001/v1
#
# Remove it when done:
#   ssh <pi-host> 'docker rm -f word-bank-test && docker volume rm words-data-test'
#
# GROQ_API_KEY / CEREBRAS_API_KEY are read from this repo's own .env and passed
# to the container as env vars — .env itself is never copied to the Pi.

set -euo pipefail

PI_HOST="${1:-${PI_HOST:-192.168.0.223}}"
# A bare host/IP gets the default "pi" user.
if [[ "$PI_HOST" != *@* ]]; then
  PI_HOST="pi@$PI_HOST"
fi
REMOTE_DIR="${REMOTE_DIR:-~/word-bank-server-test}"
CONTAINER_NAME="${CONTAINER_NAME:-word-bank-test}"
IMAGE_NAME="${IMAGE_NAME:-word-bank-server:test}"
VOLUME_NAME="${VOLUME_NAME:-words-data-test}"
HOST_PORT="${HOST_PORT:-4001}"

# Always run from the repo root, regardless of where this script is invoked from.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

if [[ -z "${GROQ_API_KEY:-}" ]]; then
  echo "GROQ_API_KEY not set — add it to .env first (see .env.example)." >&2
  exit 1
fi

ALLOWED_ORIGIN="${ALLOWED_ORIGIN:-https://word-bank-vault.netlify.app,http://localhost:8081}"
SENTENCES_PER_MINUTE="${SENTENCES_PER_MINUTE:-10}"
WORDS_PER_MINUTE="${WORDS_PER_MINUTE:-30}"
BOOK_NOTES_PER_MINUTE="${BOOK_NOTES_PER_MINUTE:-10}"
BOOK_REVIEW_PER_MINUTE="${BOOK_REVIEW_PER_MINUTE:-10}"

# One shared SSH connection for the whole run: `ssh -M` opens it (the only
# password prompt), every pi_ssh/rsync call below rides on it via ControlPath,
# and the EXIT trap closes it again — even if a step fails.
SSH_CONTROL_PATH="/tmp/deploy_test_server_ssh_%r@%h:%p"
SSH_OPTS=(-o ControlPath="$SSH_CONTROL_PATH")

# Closes the shared connection (a no-op if it was never opened).
cleanup_ssh() { ssh "${SSH_OPTS[@]}" -O exit "$PI_HOST" >/dev/null 2>&1 || true; }
trap cleanup_ssh EXIT

# Runs a command on the Pi over the shared connection.
pi_ssh() { ssh "${SSH_OPTS[@]}" "$PI_HOST" "$@"; }

echo "==> Connecting to $PI_HOST (enter the Pi's password if asked)..."
ssh "${SSH_OPTS[@]}" -o ControlMaster=yes -o ControlPersist=10m -fN "$PI_HOST"

echo "==> Copying the local working tree to $PI_HOST:$REMOTE_DIR..."
pi_ssh "mkdir -p $REMOTE_DIR"
rsync -az --delete -e "ssh -o ControlPath=$SSH_CONTROL_PATH" \
  --exclude node_modules --exclude dist --exclude data --exclude .env --exclude .git \
  ./ "$PI_HOST:$REMOTE_DIR/"

echo "==> Building $IMAGE_NAME on $PI_HOST..."
pi_ssh "cd $REMOTE_DIR && docker build -t $IMAGE_NAME ."

echo "==> Removing old test container (if any)..."
pi_ssh "docker rm -f $CONTAINER_NAME" >/dev/null 2>&1 || true

echo "==> Starting $CONTAINER_NAME on port $HOST_PORT..."
# printf %q quotes every value for the remote shell, so a key or origin list
# containing shell-special characters can't break (or inject into) the command.
RUN_CMD="$(printf '%q ' docker run -d --name "$CONTAINER_NAME" --restart unless-stopped \
  --log-opt max-size=10m --log-opt max-file=3 \
  -p "$HOST_PORT:4000" -v "$VOLUME_NAME:/app/data" \
  -e PORT=4000 \
  -e "ALLOWED_ORIGIN=$ALLOWED_ORIGIN" \
  -e "GROQ_API_KEY=$GROQ_API_KEY" \
  -e "CEREBRAS_API_KEY=${CEREBRAS_API_KEY:-}" \
  -e "SENTENCES_PER_MINUTE=$SENTENCES_PER_MINUTE" \
  -e "WORDS_PER_MINUTE=$WORDS_PER_MINUTE" \
  -e "BOOK_NOTES_PER_MINUTE=$BOOK_NOTES_PER_MINUTE" \
  -e "BOOK_REVIEW_PER_MINUTE=$BOOK_REVIEW_PER_MINUTE" \
  "$IMAGE_NAME")"
pi_ssh "$RUN_CMD" >/dev/null

echo "==> Waiting for the server to come up..."
# Same retry as redeploy_to_pi.sh: `docker run -d` returns before Node is
# listening, and a Pi cold start can take a few seconds.
HEALTHY=false
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if pi_ssh "curl -sf http://localhost:$HOST_PORT/v1" > /tmp/deploy_test_server_health_check.json 2>/dev/null; then
    HEALTHY=true
    break
  fi
  sleep 1
done

if [[ "$HEALTHY" != true ]]; then
  echo "Test server did not respond on /v1 after 10 seconds — check the container:" >&2
  echo "  ssh $PI_HOST 'docker ps -a | grep $CONTAINER_NAME; docker logs $CONTAINER_NAME --tail 50'" >&2
  exit 1
fi

PI_IP="$(pi_ssh "hostname -I | awk '{print \$1}'" 2>/dev/null || echo "<pi-ip>")"

echo "==> Healthy:"
cat /tmp/deploy_test_server_health_check.json
echo
echo
echo "==> Test server: http://$PI_IP:$HOST_PORT/v1"
echo "    App (.env.local): EXPO_PUBLIC_WORDS_FEED_API_URL=http://$PI_IP:$HOST_PORT/v1"
echo "    Logs:             ssh $PI_HOST 'docker logs -f $CONTAINER_NAME'"
echo "    Try book notes:"
echo "      curl -i -X POST \"http://$PI_IP:$HOST_PORT/v1/analyze/book-notes?lang=en\" \\"
echo "        -H 'content-type: application/json' \\"
echo "        -d '{\"notes\":\"Pip learns his benefactor is not Miss Havisham.\",\"title\":\"Great Expectations\",\"author\":\"Charles Dickens\"}'"
echo "    Remove when done: ssh $PI_HOST 'docker rm -f $CONTAINER_NAME && docker volume rm $VOLUME_NAME'"
