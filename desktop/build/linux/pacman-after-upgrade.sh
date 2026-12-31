#!/bin/bash

sandbox='/opt/Md Reader RTL/chrome-sandbox'
if [[ ! -f "$sandbox" || "$(realpath -e -- "$sandbox")" != "$sandbox" || "$(stat -c %h -- "$sandbox")" != 1 ]]; then
    echo "Missing or linked Electron sandbox: $sandbox" >&2
    exit 1
fi

# Pacman runs both hooks as root. Probe the policy a regular user sees.
mode=0755
if ! runuser -u nobody -- unshare --user true 2>/dev/null; then
    chown root:root "$sandbox" || exit 1
    mode=4755
fi
chmod "$mode" "$sandbox" || exit 1

ln -sfn '/opt/Md Reader RTL/md-reader-rtl' '/usr/bin/md-reader-rtl' || exit 1
