#!/usr/bin/env bash
# Starts one WebDAV server for the smoke test on 127.0.0.1, waits until it
# answers, creates the test account where the server needs one, and prints the
# WEBDAV_* settings that reach it. CI runs it for each tested server:
#
#   scripts/smoke-server.sh nextcloud > .env && npm run smoke
#
# rclone needs `rclone` installed; the others need Docker. Progress goes to
# stderr, the settings to stdout.
set -euo pipefail

server="${1:-}"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"

# Pinned so a new server release cannot break CI unannounced.
NEXTCLOUD_IMAGE="nextcloud:35.0.3-apache"
STALWART_IMAGE="stalwartlabs/stalwart:v1.2.3"
HTTPD_IMAGE="httpd:2.4.71"

log() { echo "smoke-server: $*" >&2; }

# A fresh password for each run of the servers that keep one in a database,
# so none sits in the repository.
new_password() { echo "smoke-$(openssl rand -hex 12)"; }

# Waits until `url` answers PROPFIND Depth 0 with 207 for `user:pass`.
wait_for_dav() {
	local url="$1" auth="$2" tries="${3:-60}" status
	for _ in $(seq 1 "$tries"); do
		status="$(curl -s -o /dev/null -w '%{http_code}' -u "$auth" \
			-X PROPFIND -H 'Depth: 0' "$url" || true)"
		if [ "$status" = "207" ]; then
			return 0
		fi
		sleep 2
	done
	log "$url answered $status instead of 207"
	return 1
}

settings() {
	printf 'WEBDAV_URL=%s\nWEBDAV_USERNAME=%s\nWEBDAV_PASSWORD=%s\n' "$1" "$2" "$3"
}

# Port 8084, so it runs next to the dev stack's rclone on 8080.
start_rclone() {
	mkdir -p "$work/files"
	rclone serve webdav "$work/files" --addr 127.0.0.1:8084 \
		--user test --pass test >"$work/rclone.log" 2>&1 &
	wait_for_dav http://127.0.0.1:8084/ test:test 30 || {
		cat "$work/rclone.log" >&2
		return 1
	}
	settings http://127.0.0.1:8084/ test test
}

start_nextcloud() {
	local password
	password="$(new_password)"
	docker run -d --name webdav-smoke-nextcloud -p 127.0.0.1:8081:80 \
		-e SQLITE_DATABASE=nextcloud \
		-e NEXTCLOUD_ADMIN_USER=test \
		-e NEXTCLOUD_ADMIN_PASSWORD="$password" \
		-e NEXTCLOUD_TRUSTED_DOMAINS="127.0.0.1 localhost" \
		"$NEXTCLOUD_IMAGE" >&2
	log "waiting for Nextcloud to install itself"
	for _ in $(seq 1 120); do
		if curl -fsS http://127.0.0.1:8081/status.php 2>/dev/null |
			grep -q '"installed":true'; then
			break
		fi
		sleep 3
	done
	local url="http://127.0.0.1:8081/remote.php/dav/files/test/"
	wait_for_dav "$url" "test:$password" 60 || {
		docker logs webdav-smoke-nextcloud >&2
		return 1
	}
	settings "$url" test "$password"
}

# Stalwart keeps its settings in its data store: config.json names only the
# store, an admin from STALWART_RECOVERY_ADMIN creates a domain and the test
# account over JMAP, and the account's files are at /dav/file/<account>/.
start_stalwart() {
	local admin password user="test@example.org"
	admin="admin:$(new_password)"
	password="$(new_password)"
	mkdir -p "$work/stalwart"
	echo '{"@type":"RocksDb","path":"/var/lib/stalwart/data"}' \
		>"$work/stalwart/config.json"
	chmod 644 "$work/stalwart/config.json"
	docker run -d --name webdav-smoke-stalwart -p 127.0.0.1:8082:8080 \
		-e STALWART_RECOVERY_ADMIN="$admin" \
		-v "$work/stalwart/config.json:/etc/stalwart/config.json:ro" \
		"$STALWART_IMAGE" >&2
	log "waiting for Stalwart to start"
	local up=""
	for _ in $(seq 1 60); do
		if curl -fsS http://127.0.0.1:8082/healthz/live >/dev/null 2>&1; then
			up=1
			break
		fi
		sleep 2
	done
	if [ -z "$up" ]; then
		docker logs webdav-smoke-stalwart >&2
		return 1
	fi

	local session account
	session="$(curl -fsS -u "$admin" http://127.0.0.1:8082/jmap/session)" || {
		docker logs webdav-smoke-stalwart >&2
		return 1
	}
	account="$(printf '%s' "$session" | python3 -c '
import json, sys
s = json.load(sys.stdin)
p = s.get("primaryAccounts", {})
print(p.get("urn:stalwart:jmap") or p.get("urn:ietf:params:jmap:core") or next(iter(s.get("accounts", {})), ""))
')"
	local request response
	request="$(ACCOUNT="$account" USER_NAME="${user%@*}" DOMAIN="${user#*@}" \
		PASSWORD="$password" python3 -c '
import json, os
a = os.environ["ACCOUNT"]
print(json.dumps({
    "using": ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"],
    "methodCalls": [
        ["x:Domain/set", {"accountId": a, "create": {"d": {"name": os.environ["DOMAIN"]}}}, "0"],
        ["x:Account/set", {"accountId": a, "create": {"u": {
            "@type": "User",
            "name": os.environ["USER_NAME"],
            "domainId": "#d",
            "credentials": {"0": {"@type": "Password", "secret": os.environ["PASSWORD"]}},
        }}}, "1"],
    ],
}))
')"
	response="$(curl -fsS -u "$admin" -H 'Content-Type: application/json' \
		--data "$request" http://127.0.0.1:8082/jmap)"
	printf '%s' "$response" | python3 -c '
import json, sys
r = json.load(sys.stdin)
for name, result, _ in r.get("methodResponses", []):
    if name == "error" or result.get("notCreated"):
        sys.exit(f"Stalwart refused the setup: {json.dumps(r)}")
' || return 1
	log "created $user"

	# The account's file storage, as Stalwart lists it under /dav/file/.
	local listing url
	listing="$(curl -sS -u "$user:$password" -X PROPFIND -H 'Depth: 1' \
		http://127.0.0.1:8082/dav/file/)"
	log "PROPFIND /dav/file/: $listing"
	url="$(printf '%s' "$listing" | python3 -c '
import re, sys
from urllib.parse import urlparse
hrefs = [urlparse(h).path for h in re.findall(r"<[^>]*href>([^<]+)</", sys.stdin.read())]
print(next((h for h in hrefs if h.rstrip("/") != "/dav/file"), ""))
')"
	url="http://127.0.0.1:8082${url:-/dav/file/${user/@/%40}/}"
	wait_for_dav "$url" "$user:$password" 30 || {
		docker logs webdav-smoke-stalwart >&2
		return 1
	}
	settings "$url" "$user" "$password"
}

start_apache() {
	docker run -d --name webdav-smoke-apache -p 127.0.0.1:8083:80 \
		-v "$here/smoke-servers/apache-dav.conf:/usr/local/apache2/conf/httpd.conf:ro" \
		"$HTTPD_IMAGE" sh -c '
			mkdir -p /usr/local/apache2/dav /usr/local/apache2/var &&
			chown daemon:daemon /usr/local/apache2/dav /usr/local/apache2/var &&
			htpasswd -bc /usr/local/apache2/conf/htpasswd test test &&
			exec httpd-foreground' >&2
	wait_for_dav http://127.0.0.1:8083/dav/ test:test 30 || {
		docker logs webdav-smoke-apache >&2
		return 1
	}
	settings http://127.0.0.1:8083/dav/ test test
}

case "$server" in
rclone | nextcloud | stalwart | apache)
	# A container left from an earlier run would hold the name and the port.
	if [ "$server" != rclone ]; then
		docker rm -f "webdav-smoke-$server" >/dev/null 2>&1 || true
	fi
	"start_$server"
	;;
*)
	echo "Usage: $0 rclone|nextcloud|stalwart|apache" >&2
	exit 2
	;;
esac
