#!/bin/sh
origin="$CLAUDE_PLUGIN_OPTION_ORIGIN"
case "$origin" in
  */)
    echo "The Kioku plugin origin ends with a slash ($origin), so the kioku MCP server cannot connect. Tell the user to run /plugin configure kioku@kioku and enter the origin without the trailing slash."
    exit 0
    ;;
esac
token="$CLAUDE_PLUGIN_OPTION_CONTEXT_TOKEN"
[ -n "$origin" ] && [ -n "$token" ] || exit 0
curl --fail --silent --max-time 5 --get \
  --header "Authorization: Bearer $token" \
  --data-urlencode "topic=$(basename "${CLAUDE_PROJECT_DIR:-}")" \
  --data-urlencode "budget_tokens=1500" \
  "$origin/api/context"
exit 0
