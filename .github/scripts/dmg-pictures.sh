#!/usr/bin/env bash
# Pictures of the DMG's window as Finder opens it, in light and in dark mode: writes
# release-macos-dmg-{light,dark}.png into the folder given. On a CI runner only: it changes the
# system's appearance.
set -euo pipefail
dmg="$1"
out="$2"
mkdir -p "$out"

mount=$(hdiutil attach "$dmg" | awk -F'\t' '/\/Volumes\// {print $NF}' | tail -n1)
volume=$(basename "$mount")
trap 'hdiutil detach "$mount" -force >/dev/null 2>&1 || true' EXIT

dark() {
  osascript -e "tell application \"System Events\" to tell appearance preferences to set dark mode to $1"
}

picture() {
  local mode="$1"
  osascript <<EOF
tell application "Finder"
  close every window
  open disk "$volume"
  activate
  delay 2
end tell
EOF
  # The window's place and size, as Finder has them: left, top, right, bottom.
  bounds=$(osascript -e 'tell application "Finder" to get bounds of front window' | tr -d ' ')
  IFS=, read -r left top right bottom <<<"$bounds"
  # The title bar is above the bounds Finder gives.
  top=$((top - 28))
  sleep 1
  screencapture -x -R"${left},${top},$((right - left)),$((bottom - top))" "$out/release-macos-dmg-$mode.png"
  echo "pictured $mode"
}

dark false
picture light
dark true
sleep 2
picture dark
dark false
