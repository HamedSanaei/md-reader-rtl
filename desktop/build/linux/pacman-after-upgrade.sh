#!/bin/bash

ln -sf '/opt/Md Reader RTL/md-reader-rtl' '/usr/bin/md-reader-rtl'

if ! { [[ -L /proc/self/ns/user ]] && unshare --user true; }; then
    chmod 4755 '/opt/Md Reader RTL/chrome-sandbox' || true
else
    chmod 0755 '/opt/Md Reader RTL/chrome-sandbox' || true
fi
