#!/usr/bin/env bash
set -euo pipefail

PACMAN_PATH="${1:?Usage: verify-linux-arch.sh <path-to-pacman> <version>}"
VERSION="${2:?Usage: verify-linux-arch.sh <path-to-pacman> <version>}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXPECTED_ARCH_VER="${VERSION//-/_}"

echo "==> Inspecting Arch package metadata: ${PACMAN_PATH}"
PKGINFO="$(tar -xJf "${PACMAN_PATH}" -O .PKGINFO)"
echo "${PKGINFO}"
echo "${PKGINFO}" | grep -Fxq "pkgname = md-reader-rtl"
echo "${PKGINFO}" | grep -Fxq "arch = x86_64"
echo "${PKGINFO}" | grep -Eq "^pkgver = ${EXPECTED_ARCH_VER}-"
! echo "${PKGINFO}" | grep -Fq "depend = http-parser"

CONTENTS="$(tar -tJf "${PACMAN_PATH}")"
echo "${CONTENTS}" | grep -q "usr/share/applications/md-reader-rtl.desktop"
echo "${CONTENTS}" | grep -Eq "usr/share/icons/hicolor/[0-9]+x[0-9]+/apps/md-reader-rtl\.png"
echo "${CONTENTS}" | grep -q "usr/share/mime/packages/md-reader-rtl.xml"
echo "${CONTENTS}" | grep -q "opt/Md Reader RTL/md-reader-rtl"
echo "${CONTENTS}" | grep -q "opt/Md Reader RTL/resources/app.asar"

echo "==> Inspecting Arch package .INSTALL hooks"
INSTALL_SCRIPT="$(tar -xJf "${PACMAN_PATH}" -O .INSTALL)"
echo "${INSTALL_SCRIPT}"
echo "${INSTALL_SCRIPT}" | grep -q "post_install"
echo "${INSTALL_SCRIPT}" | grep -q "post_upgrade"
echo "${INSTALL_SCRIPT}" | grep -q "post_remove"

echo "==> Preparing Arch test dependencies and unprivileged user"
pacman -Syu --noconfirm --needed xorg-server-xvfb desktop-file-utils shared-mime-info xdg-utils which
if ! id -u mdtester >/dev/null 2>&1; then
  useradd -m -s /bin/bash mdtester
fi
USER_HOME="/home/mdtester"
USER_DOCS="${USER_HOME}/docs"
USER_PROFILE="${USER_HOME}/profile"
install -d -o mdtester -g mdtester "${USER_DOCS}" "${USER_PROFILE}"
cat > "${USER_PROFILE}/settings.json" <<'JSON'
{
  "fontSize": 20,
  "appearance": "dark"
}
JSON
printf 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=' | base64 -d > "${USER_DOCS}/pixel.png"
cat > "${USER_DOCS}/sample.md" <<'MD'
# آزمایش لینوکس

این سند فارسی باید راست‌به‌چپ نمایش داده شود.

English LTR paragraph with math $E = mc^2$.

![Local image](pixel.png)

```mermaid
flowchart LR
  A[Arch] --> B[Offline]
```
MD
chown -R mdtester:mdtester "${USER_DOCS}" "${USER_PROFILE}"

verify_sandbox() {
  local mode=4755
  if runuser -u mdtester -- unshare --user true 2>/dev/null; then
    mode=755
  fi
  echo "==> Checking chrome-sandbox owner and mode for mdtester (root:root $mode)"
  test "$(stat -c '%u:%g:%a' '/opt/Md Reader RTL/chrome-sandbox')" = "0:0:$mode"
}

echo "==> Testing upgrade path from previous version 0.2.9-1 -> ${EXPECTED_ARCH_VER}"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT
cat > "${WORK_DIR}/.PKGINFO" <<'INFO'
pkgname = md-reader-rtl
pkgbase = md-reader-rtl
pkgver = 0.2.9-1
pkgdesc = Previous Md Reader RTL placeholder for upgrade verification
url = https://github.com/HamedSanaei/md-reader-rtl
builddate = 1700000000
packager = HamedSanaei <HamedSanaei@users.noreply.github.com>
size = 0
arch = x86_64
license = MIT
INFO
tar -cJf "${WORK_DIR}/md-reader-rtl-0.2.9-1-x86_64.pkg.tar.xz" -C "${WORK_DIR}" .PKGINFO
pacman -U --noconfirm "${WORK_DIR}/md-reader-rtl-0.2.9-1-x86_64.pkg.tar.xz"
pacman -Q md-reader-rtl | grep -q "0.2.9-1"

echo "==> Upgrading to ${PACMAN_PATH} via pacman -U"
pacman -U --noconfirm "${PACMAN_PATH}"
verify_sandbox
pacman -Q md-reader-rtl | grep -Eq "^md-reader-rtl ${EXPECTED_ARCH_VER}-"

echo "==> Verifying desktop entry, icon, and Markdown MIME associations"
ls -la /usr/bin/md-reader-rtl
test -x /usr/bin/md-reader-rtl
test -f /usr/share/applications/md-reader-rtl.desktop
test -n "$(find /usr/share/icons/hicolor -path '*/apps/md-reader-rtl.png' -print -quit)"
test -f /usr/share/mime/packages/md-reader-rtl.xml
desktop-file-validate /usr/share/applications/md-reader-rtl.desktop
grep -q "MimeType=.*text/markdown" /usr/share/applications/md-reader-rtl.desktop
grep -q 'pattern="\*\.md"' /usr/share/mime/packages/md-reader-rtl.xml
grep -q 'pattern="\*\.markdown"' /usr/share/mime/packages/md-reader-rtl.xml
MIME_MD="$(gio info -a standard::content-type "${USER_DOCS}/sample.md" 2>/dev/null | awk -F': ' '/standard::content-type/{print $2}' || xdg-mime query filetype "${USER_DOCS}/sample.md")"
echo "Detected MIME type for .md: ${MIME_MD}"
echo "${MIME_MD}" | grep -Eq '^text/(x-)?markdown$'

echo "==> Verifying all Electron shared libraries resolve"
! ldd "/opt/Md Reader RTL/md-reader-rtl" | grep -q "not found"

echo "==> Launching installed app as unprivileged user mdtester under Xvfb"
su - mdtester -c "ELECTRON_RUN_AS_NODE=1 xvfb-run -a '/opt/Md Reader RTL/md-reader-rtl' '${SCRIPT_DIR}/smoke-linux-installed.cjs' /usr/bin/md-reader-rtl '${USER_DOCS}/sample.md' '${USER_PROFILE}'"

echo "==> Verifying user settings and documents survived upgrade and run"
grep -q '"fontSize": 20' "${USER_PROFILE}/settings.json"
grep -q 'آزمایش لینوکس' "${USER_DOCS}/sample.md"

echo "==> Uninstalling md-reader-rtl via pacman -R and verifying user data remains intact"
pacman -R --noconfirm md-reader-rtl
test ! -e /usr/bin/md-reader-rtl
test ! -d "/opt/Md Reader RTL"
grep -q '"fontSize": 20' "${USER_PROFILE}/settings.json"
grep -q 'آزمایش لینوکس' "${USER_DOCS}/sample.md"

echo "==> Verifying fresh clean install and removal"
pacman -U --noconfirm "${PACMAN_PATH}"
verify_sandbox
test -x /usr/bin/md-reader-rtl
pacman -R --noconfirm md-reader-rtl
test ! -e /usr/bin/md-reader-rtl
echo "ARCH_PACKAGE_VERIFICATION_PASSED"
