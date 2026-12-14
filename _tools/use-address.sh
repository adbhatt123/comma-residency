#!/usr/bin/env bash
# Moves the residency page between its two addresses.
#
#   github   https://adbhatt123.github.io/comma-residency/
#            Used while residency.comma.vc has no DNS record at Bluehost.
#   domain   https://residency.comma.vc/
#            Use once Bluehost has: CNAME  residency  ->  adbhatt123.github.io
#   https    Turns on HTTPS-only for the domain. GitHub issues the certificate
#            some minutes after the domain starts answering; until then this
#            fails and is safe to run again later.
#
# What a switch does, in order:
#   1. Rewrites the page's three address tags (canonical, og:url, og:image)
#      and adds or removes the CNAME file.
#   2. Runs the service tests, which check the page and CNAME agree.
#   3. Commits and pushes that to main.
#   4. Sets the custom domain on GitHub Pages (or takes it off).
#   5. Points the service's "Back to the residency page" link at the address,
#      and makes sure the service accepts applications from both addresses.
#   6. Waits for GitHub to publish and checks the page answers.
#
# The service accepts applications from both addresses at all times, so the
# form keeps working through a switch. One gap remains after "domain": the
# page answers on plain http until GitHub has the certificate, and the
# service only takes applications from https pages. Run "https" once it can.
#
# Needs: gh signed in to the repo owner, gcloud signed in to the project, dig.
set -euo pipefail

REPO=adbhatt123/comma-residency
PROJECT=executive-assistant-393213
REGION=us-east1
SERVICE=comma-residency
DOMAIN=residency.comma.vc
GITHUB_URL=https://adbhatt123.github.io/comma-residency/
DOMAIN_URL=https://$DOMAIN/
ORIGINS=https://residency.comma.vc,https://adbhatt123.github.io

cd "$(dirname "$0")/.."
say() { printf '%s\n' "$*"; }
die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

mode=${1:-}
case "$mode" in
  github) url=$GITHUB_URL ;;
  domain) url=$DOMAIN_URL ;;
  https)
    if gh api -X PUT "repos/$REPO/pages" --input - >/dev/null 2>&1 <<<'{"https_enforced": true}'; then
      say "HTTPS-only is on for $DOMAIN."
    else
      die "GitHub has no certificate for $DOMAIN yet. Try again in 15 minutes."
    fi
    exit 0 ;;
  *) say "Usage: $0 github|domain|https"; exit 2 ;;
esac

# The domain only works once Bluehost sends it to GitHub.
if [ "$mode" = domain ]; then
  answer=$(dig +short "$DOMAIN" | tr '\n' ' ')
  case "$answer" in
    *adbhatt123.github.io.*|*185.199.10[89].153*|*185.199.11[01].153*) say "DNS for $DOMAIN points at GitHub: $answer" ;;
    *) die "$DOMAIN does not point at GitHub yet (answer: '${answer:-none}'). Add the Bluehost record first." ;;
  esac
fi

# Work only from an up-to-date, clean main.
[ "$(git branch --show-current)" = main ] || die "not on main"
[ -z "$(git status --porcelain)" ] || die "the working tree has changes; commit or set them aside first"
git fetch -q origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "main is not the same as origin/main"

current=$(sed -nE 's#.*<link rel="canonical" href="([^"]+)">.*#\1#p' index.html)
if [ "$current" = "$url" ]; then
  say "The page already names $url. Checking the rest anyway."
else
  # 1. The page's three address tags, and the CNAME file.
  URL="$url" perl -0pi -e '
    s#<link rel="canonical" href="[^"]*">#<link rel="canonical" href="$ENV{URL}">#;
    s#<meta property="og:url" content="[^"]*">#<meta property="og:url" content="$ENV{URL}">#;
    s#<meta property="og:image" content="[^"]*">#<meta property="og:image" content="$ENV{URL}og.png">#;
  ' index.html
  if [ "$mode" = domain ]; then printf '%s\n' "$DOMAIN" > CNAME; git add CNAME; else git rm -q --ignore-unmatch CNAME; fi

  # 2. The tests check the page and the CNAME file agree.
  (cd _service && npm test --silent >/dev/null 2>&1) || { git checkout -q -- index.html; git checkout -q HEAD -- CNAME 2>/dev/null || true; die "tests failed after the edit; nothing was committed (run npm test in _service to see why)"; }

  # 3. Commit and push.
  git add index.html
  git commit -q -m "Serve the residency page at $url" -m "Switched with _tools/use-address.sh $mode."
  git push -q origin main
  say "Pushed: the page now names $url."
fi

# 4. GitHub Pages' custom domain. After the push, so GitHub never commits to main under us.
if [ "$mode" = domain ]; then body="{\"cname\": \"$DOMAIN\"}"; else body='{"cname": null}'; fi
gh api -X PUT "repos/$REPO/pages" --input - >/dev/null <<<"$body"
git pull -q --ff-only origin main
say "GitHub Pages domain: $(gh api "repos/$REPO/pages" --jq '.cname // "none (github.io address)"')"

# 5. The service: both addresses allowed, and its "Back" link on this one.
gcloud run services update "$SERVICE" --project "$PROJECT" --region "$REGION" --quiet \
  --update-env-vars "^@^ALLOWED_ORIGINS=$ORIGINS@SITE_URL=$url" >/dev/null 2>&1 \
  || die "the service update failed; the page switched but the service still has its old settings"
if [ -f _service/env.yaml ]; then
  python3 - "$ORIGINS" "$url" <<'PY'
import sys, re, pathlib
p = pathlib.Path('_service/env.yaml'); t = p.read_text()
for key, value in (('ALLOWED_ORIGINS', sys.argv[1]), ('SITE_URL', sys.argv[2])):
    line = f'{key}: "{value}"'
    t = re.sub(rf'^{key}:.*$', line, t, flags=re.M) if re.search(rf'^{key}:', t, re.M) else t.rstrip('\n') + '\n' + line + '\n'
p.write_text(t)
PY
fi
say "Service: accepts applications from both addresses; its Back link goes to $url"

# 6. Wait for GitHub to publish this commit, then check the page answers.
head=$(git rev-parse HEAD)
for _ in $(seq 1 30); do
  build=$(gh api "repos/$REPO/pages/builds/latest" --jq '.status + " " + .commit' 2>/dev/null || true)
  [ "$build" = "built $head" ] && break
  sleep 6
done
say "GitHub Pages build: ${build:-unknown}"
check=$url
[ "$mode" = domain ] && check=http://$DOMAIN/
got=$(curl -sL --max-time 20 "$check" | sed -nE 's#.*<link rel="canonical" href="([^"]+)">.*#\1#p' || true)
if [ "$got" = "$url" ]; then say "Live: $check answers with the page."; else say "Not answering yet at $check (got '${got:-nothing}'). GitHub can take a few minutes."; fi

if [ "$mode" = domain ]; then
  "$0" https || say "Run '$0 https' again in 15 minutes. Until then the page answers on http only and the form will not send."
fi
