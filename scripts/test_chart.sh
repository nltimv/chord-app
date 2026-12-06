#!/bin/sh
# Install the Helm chart into a kind cluster with a locally built image and check that it works:
# helm test, a generated password that survives an upgrade, a network policy that blocks outbound
# connections and lets in only the allowed clients, a library that survives uninstall and
# reinstall, and a release in a namespace that enforces the "restricted" Pod Security Standard.
# Usage: scripts/test_chart.sh IMAGE:TAG
# KIND_CLUSTER names the cluster (default "chordlark"). CHECK_NETWORK_POLICY=false skips the checks
# that need the network plugin to enforce network policies.
set -eu
cd "$(dirname "$0")/.."
IMAGE="${1:?usage: test_chart.sh IMAGE:TAG}"
CLUSTER="${KIND_CLUSTER:-chordlark}"
NETPOL="${CHECK_NETWORK_POLICY:-true}"
CHART=charts/chordlark
set -- --set "image.repository=${IMAGE%:*}" --set "image.tag=${IMAGE##*:}" --wait --timeout 5m

dns='import socket; socket.getaddrinfo("kubernetes.default.svc.cluster.local", 443)'
reach='import urllib.request; urllib.request.urlopen("http://cl-chordlark:8080/api/health", timeout=10)'

# reaches NAME [LABELS]: can a new pod (with these labels) reach Chordlark?
reaches() {
  kubectl run "$1" --image="$IMAGE" --image-pull-policy=Never --restart=Never \
    --labels="${2:-role=other}" --command -- python -c "$reach" > /dev/null
  phase=Pending
  for _ in $(seq 90); do
    phase=$(kubectl get pod "$1" -o jsonpath='{.status.phase}')
    case "$phase" in Succeeded | Failed) break ;; esac
    sleep 2
  done
  kubectl delete pod "$1" --wait=false > /dev/null
  echo "pod $1 (${2:-role=other}): $phase"
  [ "$phase" = Succeeded ]
}

kind load docker-image "$IMAGE" --name "$CLUSTER"

echo "== install with a generated password"
helm install cl "$CHART" "$@"
helm test cl --logs
before=$(kubectl get secret cl-chordlark -o jsonpath='{.data.app-password}')
kubectl exec deploy/cl-chordlark -- python -c "$dns"
reaches open-before

echo "== upgrade with the network policy on, letting in only pods labelled role=client"
helm upgrade cl "$CHART" "$@" --set networkPolicy.enabled=true \
  --set 'networkPolicy.ingressFrom[0].podSelector.matchLabels.role=client'
after=$(kubectl get secret cl-chordlark -o jsonpath='{.data.app-password}')
[ "$before" = "$after" ] || { echo "the generated password changed on upgrade" >&2; exit 1; }
helm test cl --logs
reaches client role=client
if [ "$NETPOL" = true ]; then
  if reaches other; then
    echo "a pod without role=client got in, so the network policy did not block it" >&2
    exit 1
  fi
  echo "-- the pod can't make outbound connections, not even DNS"
  if kubectl exec deploy/cl-chordlark -- timeout 20 python -c "$dns"; then
    echo "DNS worked, so the network policy did not block egress" >&2
    exit 1
  fi
fi

echo "== the library survives uninstall and reinstall"
kubectl exec deploy/cl-chordlark -- python -c \
  "import sqlite3; c = sqlite3.connect('/data/chordlark.db'); c.execute(\"INSERT OR REPLACE INTO settings (key, value) VALUES ('chart-test', 'kept')\"); c.commit()"
helm uninstall cl --wait
kubectl get pvc cl-chordlark
helm install cl "$CHART" "$@"
kubectl exec deploy/cl-chordlark -- python -c \
  "import sqlite3; v = sqlite3.connect('/data/chordlark.db').execute(\"SELECT value FROM settings WHERE key = 'chart-test'\").fetchone(); assert v == ('kept',), v"
helm test cl --logs

echo "== runs under the restricted Pod Security Standard"
kubectl create namespace restricted
kubectl label namespace restricted pod-security.kubernetes.io/enforce=restricted
helm install psa "$CHART" "$@" --namespace restricted --set persistence.enabled=false
helm test psa --namespace restricted --logs
echo "chart install test passed"
