#!/bin/sh
# Runs both apps locally (cf dev), each with a freshly seeded D1: artery on :8852, ts on :8851.
# Logs in /tmp/blog-{artery,ts}-dev.log. Stop them with: kill -- $(cat /tmp/blog-dev.pids)
set -e
here=$(cd "$(dirname "$0")" && pwd)
: > /tmp/blog-dev.pids
for app in ts artery; do
	cd "$here/$app"
	rm -rf .cloudflare/state
	npx cf d1 migrations apply 00000000-0000-4000-8000-000000000000 --local --dir ../seed/migrations > /dev/null
	if [ $app = ts ]; then port=8851; cmd="npx cf dev --port $port"; else port=8852; cmd="npx artery dev --port $port"; fi
	setsid $cmd > /tmp/blog-$app-dev.log 2>&1 &
	echo "-$!" >> /tmp/blog-dev.pids
done
for port in 8851 8852; do
	until curl -sf localhost:$port/hello > /dev/null; do sleep 1; done
done
echo "ready: artery http://localhost:8852  ts http://localhost:8851"
