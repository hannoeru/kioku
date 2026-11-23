#!/bin/sh
origin="${CLAUDE_PLUGIN_OPTION_ORIGIN%/}"
token="$CLAUDE_PLUGIN_OPTION_CONTEXT_TOKEN"
[ -n "$origin" ] && [ -n "$token" ] || exit 0
curl --fail --silent --max-time 5 --get \
  --header "Authorization: Bearer $token" \
  --data-urlencode "topic=$(basename "${CLAUDE_PROJECT_DIR:-}")" \
  --data-urlencode "budget_tokens=1500" \
  "$origin/api/context"
exit 0
