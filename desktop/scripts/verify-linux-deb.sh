#!/usr/bin/env bash
set -euo pipefail

DEB_PATH="${1:?Usage: verify-linux-deb.sh <path-to-deb> <version>}"
VERSION="${2:?Usage: verify-linux-deb.sh <path-to-deb> <version>}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXPECTED_DEB_VER="${VERSION//-/\~}"

echo "==> Inspecting .deb metadata: ${DEB_PATH}"
dpkg-deb -I "${DEB_PATH}"
PKG_NAME="$(dpkg-deb -f "${DEB_PATH}" Package)"
PKG_ARCH="$(dpkg-deb -f "${DEB_PATH}" Architecture)"
PKG_VER="$(dpkg-deb -f "${DEB_PATH}" Version)"
test "${PKG_NAME}" = "md-reader-rtl"
test "${PKG_ARCH}" = "amd64"
test "${PKG_VER}" = "${EXPECTED_DEB_VER}"

CONTENTS="$(dpkg-deb -c "${DEB_PATH}")"
echo "${CONTENTS}" | grep -q "usr/share/applications/md-reader-rtl.desktop"
echo "${CONTENTS}" | grep -Eq "usr/share/icons/hicolor/[0-9]+x[0-9]+/apps/md-reader-rtl\.png"
echo "${CONTENTS}" | grep -q "usr/share/mime/packages/md-reader-rtl.xml"
echo "${CONTENTS}" | grep -q "opt/Md Reader RTL/md-reader-rtl"
echo "${CONTENTS}" | grep -q "opt/Md Reader RTL/resources/app.asar"

echo "==> Preparing unprivileged test user and pre-existing user data"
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
  A[Linux] --> B[Offline]
```
MD
chown -R mdtester:mdtester "${USER_DOCS}" "${USER_PROFILE}"

echo "==> Testing upgrade path from previous version 0.2.9 -> ${EXPECTED_DEB_VER}"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT
mkdir -p "${WORK_DIR}/prev/DEBIAN"
cat > "${WORK_DIR}/prev/DEBIAN/control" <<'CTRL'
Package: md-reader-rtl
Version: 0.2.9
Section: utils
Priority: optional
Architecture: amd64
Maintainer: HamedSanaei <HamedSanaei@users.noreply.github.com>
Description: Previous Md Reader RTL placeholder for upgrade verification
CTRL
dpkg-deb --build "${WORK_DIR}/prev" "${WORK_DIR}/md-reader-rtl_0.2.9_amd64.deb"
dpkg -i "${WORK_DIR}/md-reader-rtl_0.2.9_amd64.deb"
test "$(dpkg-query -W -f='${Version}' md-reader-rtl)" = "0.2.9"

echo "==> Upgrading to ${DEB_PATH} via apt-get"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq xvfb desktop-file-utils shared-mime-info xdg-utils
apt-get install -y -qq "${DEB_PATH}"
test "$(dpkg-query -W -f='${Version}' md-reader-rtl)" = "${EXPECTED_DEB_VER}"

echo "==> Verifying desktop entry, icon, and Markdown MIME associations"
test -x /usr/bin/md-reader-rtl
test -f /usr/share/applications/md-reader-rtl.desktop
test -n "$(find /usr/share/icons/hicolor -path '*/apps/md-reader-rtl.png' -print -quit)"
test -f /usr/share/mime/packages/md-reader-rtl.xml
desktop-file-validate /usr/share/applications/md-reader-rtl.desktop
grep -q "MimeType=.*text/markdown" /usr/share/applications/md-reader-rtl.desktop
grep -q 'pattern="\*\.md"' /usr/share/mime/packages/md-reader-rtl.xml
grep -q 'pattern="\*\.markdown"' /usr/share/mime/packages/md-reader-rtl.xml
MIME_MD="$(xdg-mime query filetype "${USER_DOCS}/sample.md")"
echo "Detected MIME type for .md: ${MIME_MD}"
echo "${MIME_MD}" | grep -Eq '^text/(x-)?markdown$'

echo "==> Launching installed app as unprivileged user mdtester under Xvfb"
su - mdtester -c "ELECTRON_RUN_AS_NODE=1 xvfb-run -a '/opt/Md Reader RTL/md-reader-rtl' '${SCRIPT_DIR}/smoke-linux-installed.cjs' /usr/bin/md-reader-rtl '${USER_DOCS}/sample.md' '${USER_PROFILE}'"

echo "==> Verifying user settings and documents survived upgrade and run"
grep -q '"fontSize": 20' "${USER_PROFILE}/settings.json"
grep -q 'آزمایش لینوکس' "${USER_DOCS}/sample.md"

echo "==> Uninstalling md-reader-rtl and verifying user data remains intact"
apt-get remove -y -qq md-reader-rtl
test ! -e /usr/bin/md-reader-rtl
test ! -d "/opt/Md Reader RTL"
grep -q '"fontSize": 20' "${USER_PROFILE}/settings.json"
grep -q 'آزمایش لینوکس' "${USER_DOCS}/sample.md"

echo "==> Verifying fresh clean install and removal"
apt-get install -y -qq "${DEB_PATH}"
test -x /usr/bin/md-reader-rtl
apt-get remove -y -qq md-reader-rtl
test ! -e /usr/bin/md-reader-rtl
echo "DEBIAN_PACKAGE_VERIFICATION_PASSED"
