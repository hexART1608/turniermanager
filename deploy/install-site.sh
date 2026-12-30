#!/bin/bash
# Turniermanager ohne Buchstabenklau ins Netz bringen (einmalig):
#   sudo bash deploy/install-site.sh
# Bei einem Fehler im nginx-Test wird die Änderung zurückgenommen.
set -euo pipefail
SITE="/etc/nginx/sites-available/turnier"
LINK="/etc/nginx/sites-enabled/turnier"
DIR="$(cd "$(dirname "$0")" && pwd)"
die() { echo "FEHLER: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "Bitte mit sudo ausführen."
[ ! -e /etc/nginx/sites-enabled/buchstabenklau ] || die "Die Buchstabenklau-Site ist noch aktiv."
[ -f /etc/nginx/buchstabenklau-extra/turnier.locations ] || die "turnier.locations fehlt."
[ -f /var/www/turnier/index.html ] || die "/var/www/turnier ist leer."
[ ! -e "$SITE" ] && [ ! -e "$LINK" ] || die "Die Site turnier gibt es schon."
install -o root -g root -m 0644 "$DIR/nginx-turnier-site.conf" "$SITE"
ln -s "$SITE" "$LINK"
if ! nginx -t; then
  rm -f "$LINK" "$SITE"
  die "nginx-Test fehlgeschlagen, Änderung zurückgenommen."
fi
systemctl reload nginx
echo "Fertig: https://buchstabenklau.ddns.net/turnier/"
