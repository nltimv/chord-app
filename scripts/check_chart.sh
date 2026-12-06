#!/bin/sh
# Static checks for the Helm chart: versions in step, lint, render every CI value set and validate
# it against the Kubernetes schemas, and make sure bad settings are refused.
# Needs helm and kubeconform on the PATH (or HELM / KUBECONFORM set).
set -eu
cd "$(dirname "$0")/.."
HELM="${HELM:-helm}"
KUBECONFORM="${KUBECONFORM:-kubeconform}"
K8S="${K8S_VERSION:-1.31.0}"
CHART=charts/chordlark

app=$(sed -n 's/^appVersion: *"\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$CHART/Chart.yaml")
py=$(sed -n 's/^version = "\(.*\)"$/\1/p' pyproject.toml | head -1)
if [ "$app" != "$py" ]; then
  echo "Chart appVersion ($app) differs from pyproject.toml version ($py)" >&2
  exit 1
fi

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
for f in "$CHART"/ci/*-values.yaml; do
  name=$(basename "$f" .yaml)
  echo "== $name"
  "$HELM" lint "$CHART" --strict --kube-version "$K8S" -f "$f"
  "$HELM" template ci "$CHART" --kube-version "$K8S" -f "$f" > "$out/$name.yaml"
  "$KUBECONFORM" -strict -summary -kubernetes-version "$K8S" "$out/$name.yaml"
done

refused() {
  if "$HELM" template ci "$CHART" --kube-version "$K8S" "$@" > /dev/null 2>&1; then
    echo "expected the chart to refuse: $*" >&2
    exit 1
  fi
  echo "refused as expected: $*"
}
refused --set auth.mode=none
refused --set auth.password=short
refused --set config.secureCookies=yes
refused --set ingress.enabled=true --set 'ingress.hosts[0].host=a.example' \
  --set 'ingress.hosts[0].paths[0].path=/chords' --set 'ingress.hosts[0].paths[0].pathType=Prefix'
echo "chart checks passed"
