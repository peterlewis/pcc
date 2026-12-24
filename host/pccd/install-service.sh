#!/bin/sh
# install-service.sh — run pccd as an always-on service: it starts at boot, restarts if it dies, serves
# the bundled app at http://localhost:4192 (any browser), and is ready to feed chrony as a stratum-1
# source. Ships INSIDE each release tarball, next to pccd + pcc-web. Run it from there:
#
#     curl -L <asset-url> | tar xz && cd pcc && sudo ./install-service.sh
#
# It copies the bundle to a stable, root-owned prefix so pccd can update ITSELF in place (the app's
# UPDATE NOW button and `pccd --update` both keep working — launchd/systemd keep tracking the same PID).
# Re-running it upgrades an existing install and keeps the options its service has.
# `sudo ./install-service.sh --uninstall` removes it.
set -eu

LABEL=ws.ptrl.pcc.d                       # macOS LaunchDaemon label (reverse-DNS of ptrl.ws, the app's home) / Linux unit is pccd.service
PREFIX=${PCC_PREFIX:-/usr/local/pcc}      # bundle lives here: $PREFIX/pccd + $PREFIX/pcc-web (the tests set both of these)
PLISTS=${PCC_SERVICES:-/Library/LaunchDaemons}
PLIST=$PLISTS/$LABEL.plist
UNIT=${PCC_SERVICES:-/etc/systemd/system}/pccd.service
OLD_LABELS="io.github.peterlewis.pccd is.peterlew.pcc.d"   # a pre-release build of this installer; before the app moved to pcc.ptrl.ws
OS=$(uname -s)
[ "$OS" = Darwin ] && SOCK=/var/run/chrony.pcc.sock || SOCK=/run/chrony.pcc.sock
SRC=$(cd "$(dirname "$0")" && pwd)

[ "$(id -u)" = 0 ] || { echo "needs root — run: sudo ./install-service.sh${1:+ $1}"; exit 1; }

stop_existing() {  # tear down any running pccd service so we can replace the binary + reclaim the serial port
  if [ "$OS" = Darwin ]; then
    # Boot the retired labels out too AND delete their plists, or they reload at boot and hold the
    # (exclusive) serial port against us. launchd may still be ending a job when bootout returns, and
    # refuses to start the new one until it has.
    for L in "$LABEL" $OLD_LABELS; do
      launchctl bootout system/"$L" 2>/dev/null || launchctl unload -w "$PLISTS/$L.plist" 2>/dev/null || true
      n=0; while [ $n -lt 50 ] && launchctl print system/"$L" >/dev/null 2>&1; do sleep 0.1; n=$((n+1)); done
    done
    for L in $OLD_LABELS; do rm -f "$PLISTS/$L.plist"; done
  else
    systemctl disable --now pccd.service 2>/dev/null || true
  fi
}

# What the service that is there now was told, for the new service file: its options, and its environment. They
# stay as they are written there, so nothing has to be quoted again. `-w DIR` is left out: it names a developer's
# copy of the app, and this installs the app beside the program.
OPTIONS=""; ENVIRONMENT=""
# The systemd unit, with each line that goes on after a backslash made into one.
unit() { sed -e ':a' -e '/\\$/{' -e 'N' -e 's/\\\n[[:space:]]*/ /' -e 'ta' -e '}' "$UNIT"; }
read_service() {
  if [ "$OS" = Darwin ]; then
    for L in "$LABEL" $OLD_LABELS; do
      [ -f "$PLISTS/$L.plist" ] || continue
      OPTIONS=$(plutil -extract ProgramArguments xml1 -o - "$PLISTS/$L.plist" 2>/dev/null | sed -n 's/^[[:space:]]*\(<string>.*<\/string>\)[[:space:]]*$/    \1/p' |
        awk 'NR==1 {next} /<string>-w<\/string>/ {skip=1; next} skip {skip=0; next} {print}')
      ENVIRONMENT=$(plutil -extract EnvironmentVariables xml1 -o - "$PLISTS/$L.plist" 2>/dev/null | sed -n '/<dict>/,/<\/dict>/p')
      break
    done
  elif [ -f "$UNIT" ]; then
    OPTIONS=$(unit | sed -n 's/^ExecStart=[^ ]*//p' | sed -E 's/ -w ("[^"]*"|[^ ]*)//; s/^ *//')
    ENVIRONMENT=$(unit | grep '^Environment=' || true)
  fi
}

if [ "${1:-}" = "--uninstall" ]; then
  stop_existing
  [ "$OS" = Darwin ] && rm -f "$PLIST" || { rm -f "$UNIT"; systemctl daemon-reload 2>/dev/null || true; }
  echo "removed the pccd service. The bundle in $PREFIX, the recorded history and any chrony config were left in place."
  [ "$OS" = Darwin ] && echo "history: /Library/Application Support/Precision Clock Companion/pccd/history" || echo "history: /var/lib/pcc/history"
  exit 0
fi

[ -x "$SRC/pccd" ] || { echo "run this from the extracted tarball dir ($SRC/pccd not found)"; exit 1; }

[ "$SRC" = "$PREFIX" ] && echo "[pccd] repairing/upgrading the install in place ($PREFIX)"
echo "[pccd] installing the bundle to $PREFIX"
mkdir -p "$PREFIX"
# The service runs as root, so whoever can write these files is root. They belong to root, and to root alone.
# The folder first: from here on no other account can put anything into it. What one may have left under the
# names used below goes: a link there would be written through, and then installed as the program.
chown 0:0 "$PREFIX"; chmod go-w "$PREFIX"
rm -rf "$PREFIX/.pccd.new" "$PREFIX/.pcc-web.new" "$PREFIX/.install-service.sh.new"
# Stage into .new siblings FIRST, from SRC while it is still intact. SRC may BE $PREFIX (a user re-running
# the copy this script plants at line ~72), so nothing destructive may happen until every copy has landed;
# with `set -e` a failed copy here aborts BEFORE stop_existing, leaving the running service untouched.
cp "$SRC/pccd" "$PREFIX/.pccd.new"
cp -R "$SRC/pcc-web" "$PREFIX/.pcc-web.new"
cp "$SRC/install-service.sh" "$PREFIX/.install-service.sh.new"
chown -R 0:0 "$PREFIX/.pccd.new" "$PREFIX/.pcc-web.new" "$PREFIX/.install-service.sh.new"
chmod -R u=rwX,go=rX "$PREFIX/.pcc-web.new"; chmod 755 "$PREFIX/.pccd.new" "$PREFIX/.install-service.sh.new"
read_service
# Everything is staged — now stop the service (frees the exclusive serial port + old binary) and swap.
stop_existing
mv -f "$PREFIX/.pccd.new" "$PREFIX/pccd"
rm -rf "$PREFIX/pcc-web.old"; [ -d "$PREFIX/pcc-web" ] && mv "$PREFIX/pcc-web" "$PREFIX/pcc-web.old" || true
mv "$PREFIX/.pcc-web.new" "$PREFIX/pcc-web"; rm -rf "$PREFIX/pcc-web.old"
mv -f "$PREFIX/.install-service.sh.new" "$PREFIX/install-service.sh"
rm -rf "$PREFIX/pcc-web-live" "$PREFIX/pcc-web-live.old"   # an app from Pages is served in front of the installed one, and is older now
# Whatever else is in the folder goes to root too: the program from before an update (pccd.bak), recordings from
# before 0.9 (history). -h: a link is changed itself, and what it points to is left alone.
chown -hR 0:0 "$PREFIX"; chmod -R go-w "$PREFIX"

if [ "$OS" = Darwin ]; then
  if [ -n "$OPTIONS" ]; then echo "[pccd] options kept:$(echo "$OPTIONS" | sed 's/<[^>]*>//g; s/^ */ /' | tr -d '\n')"
  else OPTIONS="    <string>-s</string><string>$SOCK</string>"; fi
  if [ -n "$ENVIRONMENT" ]; then ENVIRONMENT="  <key>EnvironmentVariables</key>
$ENVIRONMENT
"; fi
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$PREFIX/pccd</string>
$OPTIONS
  </array>
$ENVIRONMENT  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/var/log/pccd.log</string>
  <key>StandardErrorPath</key><string>/var/log/pccd.log</string>
</dict></plist>
EOF
  chmod 644 "$PLIST"
  launchctl bootstrap system "$PLIST" 2>/dev/null || launchctl load -w "$PLIST"
  echo "[pccd] started as LaunchDaemon $LABEL — logs: /var/log/pccd.log"
elif [ "$OS" = Linux ]; then
  if [ -n "$OPTIONS" ]; then echo "[pccd] options kept: $OPTIONS"; else OPTIONS="-s $SOCK"; fi
  cat > "$UNIT" <<EOF
[Unit]
Description=PCC bridge daemon (Precision Clock Mk IV -> WebSocket + chrony stratum-1)
After=network.target chronyd.service chrony.service

[Service]
ExecStart=$PREFIX/pccd $OPTIONS
${ENVIRONMENT:+$ENVIRONMENT
}StateDirectory=pcc
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now pccd.service
  echo "[pccd] started as systemd unit pccd.service — logs: journalctl -u pccd -f"
else
  echo "unsupported OS: $OS (macOS or Linux only)"; exit 1
fi

cat <<EOF

  Done. Open  http://localhost:4192  in any browser and click CONNECT DEVICE.
  It updates itself: DEVICE -> UPDATES -> UPDATE NOW (or run: $PREFIX/pccd --update).

  Stratum-1 chrony feed (optional): pccd already offers PPS to $SOCK. To use it, add a
  refclock to chrony and restart chronyd (see host/pccd/README.md, or chrony.conf.example):
      refclock SOCK $SOCK refid PCC precision $([ "$OS" = Darwin ] && echo 1e-4 || echo 1e-2)
$([ "$OS" = Darwin ] && echo "  macOS: also turn OFF System Settings -> General -> Date & Time -> Set time automatically.")
EOF
