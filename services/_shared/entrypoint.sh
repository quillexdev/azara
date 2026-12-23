# Starts the command without the rights of root, for a service with a volume. Railway mounts it as
# root, so it is handed over first, with everything that an earlier version has left in it.
set -eu
volume="${RAILWAY_VOLUME_MOUNT_PATH:-}"
if [ -n "$volume" ]; then chown -R node:node "$volume"; fi
export HOME=/home/node
exec setpriv --reuid=node --regid=node --init-groups -- "$@"
