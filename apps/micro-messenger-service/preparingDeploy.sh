#!/bin/bash
set -euo pipefail

if [ "$#" -ne 7 ]; then
  echo "Usage: $0 registry project tag deployment http-port namespace grpc-port" >&2
  exit 1
fi

for manifest in deployment.yaml service.yaml network-policy.yaml; do
  file="./apps/micro-messenger-service/$manifest"
  sed -i -e "s|REGISTRY_HOSTNAME|$1|g" \
      -e "s|PROJECT|$2|g" \
      -e "s|TAG_VERSION|$3|g" \
      -e "s|DEPLOYMENT_NAME|$4|g" \
      -e "s|PORT_CONTAINER|$5|g" \
      -e "s|NAMESPACE|$6|g" \
      -e "s|GRPC_CONTAINER_PORT|$7|g" "$file"
  if grep -Eq 'REGISTRY_HOSTNAME|PROJECT|TAG_VERSION|DEPLOYMENT_NAME|PORT_CONTAINER|NAMESPACE|GRPC_CONTAINER_PORT' "$file"; then
    echo "Unresolved placeholder in $file" >&2
    exit 1
  fi
done
