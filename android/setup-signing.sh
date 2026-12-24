#!/usr/bin/env bash
# Run once by the repository owner: creates the key that signs the Android app and
# stores it in the repository's secrets. With a key already there, only the
# secrets are uploaded again. A new key could not update the installed app.
set -euo pipefail
umask 077

die() {
  echo "error: $*" >&2
  exit 1
}

dir=${XDG_CONFIG_HOME:-$HOME/.config}/deco-panel
keystore=$dir/release.jks
password_file=$dir/release.password

if [[ -n ${JAVA_HOME:-} ]]; then
  keytool=$JAVA_HOME/bin/keytool
else
  keytool=keytool
fi
command -v "$keytool" > /dev/null || die "keytool not found: install a JDK or set JAVA_HOME"
command -v gh > /dev/null || die "gh not found: install the GitHub CLI and run 'gh auth login'"

if [[ -e $keystore ]]; then
  [[ -s $password_file ]] || die "$keystore exists but $password_file is missing: restore it from your backup"
  echo "Using the existing keystore $keystore"
else
  mkdir -p "$dir"
  head -c 32 /dev/urandom | base64 | tr -d '+/=\n' > "$password_file"
  # Built aside and moved into place, so a failed run leaves no half-made keystore.
  rm -f "$keystore.tmp"
  "$keytool" -genkeypair -keystore "$keystore.tmp" -storetype PKCS12 -alias deco-panel \
    -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Deco Panel" \
    -storepass:file "$password_file"
  mv "$keystore.tmp" "$keystore"
  echo "Created $keystore"
fi

# gh picks the repository from the checkout this script is in.
cd "$(dirname "${BASH_SOURCE[0]}")"
# Over stdin: arguments are visible to other processes.
base64 < "$keystore" | tr -d '\n' | gh secret set ANDROID_KEYSTORE_BASE64
tr -d '\n' < "$password_file" | gh secret set ANDROID_KEYSTORE_PASSWORD

echo "Now back up both files somewhere safe:"
echo "  $keystore"
echo "  $password_file"
echo "If they are lost, the app cannot be updated without uninstalling it first."
