# Starts the command without the rights of root. Railway mounts a volume as root, so it is
# handed over first.
set -eu
volume="${RAILWAY_VOLUME_MOUNT_PATH:-}"
if [ -n "$volume" ]; then chown node:node "$volume"; fi
export HOME=/home/node
exec setpriv --reuid=node --regid=node --init-groups -- "$@"
