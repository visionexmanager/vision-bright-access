# Put the inverter-skill location block into an nginx site file, replacing any
# copy already there, and print the result.
#
#   awk -f site-block.awk block.conf site.conf > site.new
#
# What this writes is fenced between two sentinel comments, so a later run finds
# exactly what it wrote and replaces precisely that (idempotent by content, not
# by "something is already there"). A new block goes just inside the closing
# brace of the server block that listens on 443 - the one terminating TLS.
# Braces are counted, with `#` comments excluded from the count.

BEGIN { marker_open = "# >>> visionex-inverter-alexa (managed by deploy-inverter-alexa.yml) >>>" }
BEGIN { marker_close = "# <<< visionex-inverter-alexa <<<" }

# First file: the block to install.
FNR == NR { block[++n] = $0; next }

# Second file: the site, held whole.
{ line[++m] = $0 }

function braces(text,   stripped) {
  stripped = text
  sub(/#.*$/, "", stripped)
  return gsub(/\{/, "{", stripped) - gsub(/\}/, "}", stripped)
}

END {
  remove_from = 0
  remove_to = 0
  for (i = 1; i <= m; i++) {
    if (index(line[i], marker_open) > 0) {
      remove_from = i
      for (j = i; j <= m; j++) if (index(line[j], marker_close) > 0) { remove_to = j; break }
      if (remove_to == 0) { print "UNCLOSED_MARKER" > "/dev/stderr"; exit 1 }
      break
    }
  }

  if (remove_from > 0) {
    insert_before = remove_from
  } else {
    start = 0
    for (i = 1; i <= m; i++)
      if (line[i] ~ /listen[ \t]+(\[::\]:)?443/) { start = i; break }
    if (start == 0) { print "NO_443_BLOCK" > "/dev/stderr"; exit 1 }

    # Depth starts at 1: the `listen` line is already inside the server block.
    depth = 1
    insert_before = 0
    for (i = start; i <= m; i++) {
      depth += braces(line[i])
      if (depth <= 0) { insert_before = i; break }
    }
    if (insert_before == 0) { print "NO_CLOSING_BRACE" > "/dev/stderr"; exit 1 }
  }

  for (i = 1; i <= m; i++) {
    if (i == insert_before) {
      print "    " marker_open
      for (j = 1; j <= n; j++) print (block[j] == "" ? "" : "    " block[j])
      print "    " marker_close
    }
    if (remove_from > 0 && i >= remove_from && i <= remove_to) continue
    print line[i]
  }
}
