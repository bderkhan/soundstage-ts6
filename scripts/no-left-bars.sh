#!/bin/sh
# Lint for ui/**/*.css: fails while any one-edge stripe is left.
# Flags: border-left / border-inline-start 2 px or wider; inset box-shadow
# whose x offset is 2 px or more with y 0 (a stripe, left or right edge);
# the 4 px grid column under .oa-chyron; the rail ::before pills; and the two
# 1 px left rules that read as stripes (#topic, .channelChildren).
# Allowed (structure, not highlight): 1 px full-height pane dividers between
# columns (.members, #conversation, #sideFiles, .settingsNav, nav, #sidebar,
# .emojiRail, .ed-rd) drawn with --oa-rule.
# Usage: scripts/no-left-bars.sh [path/to/ui]   (default: this repo's ui/)
# From shell-nav-ux-027 src/tools/no-left-bars.sh; only the default path differs.
UI="${1:-$(dirname "$0")/../ui}"
# A path that moved must not pass silently (grep finds nothing in nothing).
if [ ! -d "$UI" ]; then echo "FAIL: $UI is not a directory"; exit 2; fi
hits=$(grep -rnE --include=*.css \
  -e 'border-(left|inline-start)(-width)?:[[:space:]]*([2-9]|[1-9][0-9])(\.[0-9]+)?px' \
  -e 'inset[[:space:]]+-?([2-9]|[1-9][0-9])(\.[0-9]+)?px[[:space:]]+0([[:space:]]|px|[[:space:]]*0)' \
  -e 'grid-template-columns:[[:space:]]*[1-6]px[[:space:]]' \
  -e '(#badge|#home|#serverRail button)[^{]*:{1,2}before\{content:.?.?;position:absolute' \
  -e '#topic\{[^}]*border-left:1px' \
  -e 'channelChildren\{[^}]*border-inline-start:1px' \
  "$UI" | grep -v '/vendor/')
if [ -n "$hits" ]; then echo "$hits" | cut -c1-160; echo "FAIL: $(echo "$hits" | wc -l) one-edge stripe rule(s)"; exit 1; fi
echo "PASS: no one-edge stripes in $UI"
