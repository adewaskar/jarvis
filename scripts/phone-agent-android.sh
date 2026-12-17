#!/data/data/com.termux/files/usr/bin/bash
# JARVIS phone agent (Android / Termux).
# Setup on the phone:
#   1) Install Termux + Termux:API from F-Droid
#   2) pkg install termux-api jq curl coreutils
#   3) Set JARVIS_URL to your laptop (Tailscale IP recommended) and TOKEN below
#   4) bash phone-agent-android.sh (or add to Termux:Boot to autostart)
JARVIS_URL="${JARVIS_URL:-http://REPLACE_LAPTOP_IP:8799/phone}"
TOKEN="${PHONE_INGEST_TOKEN:-REPLACE_TOKEN}"
INTERVAL="${INTERVAL:-120}"
STATE_FILE="${NOTIFICATION_STATE_FILE:-$HOME/.jarvis-notification-state.json}"
umask 077

# Keep only hashes for already delivered notifications. Text is retained only
# in the pending queue until the ingest endpoint accepts the snapshot.
if [ ! -f "$STATE_FILE" ]; then
  printf '%s\n' '{"sent":[],"pending":[]}' > "$STATE_FILE"
fi

while true; do
  batt=$(termux-battery-status 2>/dev/null || echo null)
  notifs=$(termux-notification-list 2>/dev/null || echo '[]')
  loc=$(timeout 15 termux-location -p network 2>/dev/null || echo null)

  state=$(jq -c 'if type == "object" then {sent:(.sent // []), pending:(.pending // [])} else {sent:[], pending:[]} end' "$STATE_FILE" 2>/dev/null || echo '{"sent":[],"pending":[]}')

  # Build stable keys from app, notification id, title and content. A changed
  # notification gets a new key; an unchanged active notification is sent once.
  current='[]'
  while IFS= read -r item; do
    [ -z "$item" ] && continue
    app=$(printf '%s' "$item" | jq -r '.packageName // .package_name // .app // "" | tostring')
    nid=$(printf '%s' "$item" | jq -r '.id // "" | tostring')
    title=$(printf '%s' "$item" | jq -r '.title // "" | tostring')
    body=$(printf '%s' "$item" | jq -r '.content // .text // "" | tostring')
    key=$(printf '%s\0%s\0%s\0%s' "$app" "$nid" "$title" "$body" | sha256sum | awk '{print $1}')
    label="$title: $body"
    entry=$(jq -cn --arg key "$key" --arg text "$label" '{key:$key,text:$text}')
    current=$(jq -cn --argjson arr "$current" --argjson entry "$entry" '$arr + [$entry]')
  done < <(
    printf '%s' "$notifs" | jq -c '
      .[]? |
      select((((.title // "") | tostring) + " " + ((.content // .text // "") | tostring)
        | test("(?i)code|verify|login|sign.?in|otp|2fa|alert|bank"))
    ' 2>/dev/null
  )

  # Keep failed submissions pending. A pending notification is retried even if
  # it disappears from the phone's active-notification list before next poll.
  pending=$(jq -cn --argjson state "$state" --argjson current "$current" '
    ($state.pending + [
      $current[] as $item |
      select(
        ($state.sent | index($item.key)) == null and
        ($state.pending | map(.key) | index($item.key)) == null
      ) |
      $item
    ]) | unique_by(.key)
  ')
  urgent=$(printf '%s' "$pending" | jq -r '[.[].text] | join("\n")')

  payload=$(jq -cn --argjson b "${batt:-null}" --argjson n "${notifs:-[]}" --argjson l "${loc:-null}" --arg u "$urgent" \
    '{device:"android", battery:$b, notifications:$n, location:$l} + (if $u=="" then {} else {urgent:$u} end)' 2>/dev/null)

  if [ -n "$payload" ]; then
    http_code=$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' \
      -X POST "$JARVIS_URL" \
      -H "Authorization: Bearer $TOKEN" \
      -H "content-type: application/json" \
      --data-binary "$payload" 2>/dev/null || true)

    case "$http_code" in
      2[0-9][0-9])
        next_state=$(jq -cn --argjson state "$state" --argjson pending "$pending" '
          {
            sent: (($state.sent + ($pending | map(.key))) | unique | .[-2000:]),
            pending: []
          }
        ')
        printf '%s\n' "$next_state" > "$STATE_FILE.tmp" && mv "$STATE_FILE.tmp" "$STATE_FILE"
        ;;
      *)
        next_state=$(jq -cn --argjson state "$state" --argjson pending "$pending" '{sent:$state.sent,pending:$pending}')
        printf '%s\n' "$next_state" > "$STATE_FILE.tmp" && mv "$STATE_FILE.tmp" "$STATE_FILE"
        echo "[jarvis-phone] ingest failed (HTTP ${http_code:-unknown}); urgent notifications remain pending" >&2
        ;;
    esac
  fi

  sleep "$INTERVAL"
done
