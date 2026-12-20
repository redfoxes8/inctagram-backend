#!/bin/bash
set -euo pipefail

if [ "$#" -ne 8 ]; then
  echo "Usage: $0 registry project tag deployment http-port namespace grpc-port output-dir" >&2
  exit 1
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
output_dir="$8"
mkdir -p "$output_dir"

for manifest in deployment.yaml service.yaml network-policy.yaml; do
  sed -e "s|REGISTRY_HOSTNAME|$1|g" \
      -e "s|PROJECT|$2|g" \
      -e "s|TAG_VERSION|$3|g" \
      -e "s|DEPLOYMENT_NAME|$4|g" \
      -e "s|PORT_CONTAINER|$5|g" \
      -e "s|NAMESPACE|$6|g" \
      -e "s|GRPC_CONTAINER_PORT|$7|g" \
      "$script_dir/$manifest" > "$output_dir/$manifest"
  if grep -Eq 'REGISTRY_HOSTNAME|PROJECT|TAG_VERSION|DEPLOYMENT_NAME|PORT_CONTAINER|NAMESPACE|GRPC_CONTAINER_PORT' "$output_dir/$manifest"; then
    echo "Unresolved placeholder in $manifest" >&2
    exit 1
  fi
done
