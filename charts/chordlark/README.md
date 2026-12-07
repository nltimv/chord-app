# Chordlark Helm chart

Runs [Chordlark](../../README.md) on Kubernetes: one pod, a volume for the library, and optionally
an ingress and a network policy.

Requirements: Kubernetes 1.25 or newer, Helm 3.8 or newer (Helm 4 works too) and a storage class
that provides `ReadWriteOnce` volumes. Nodes can be x86-64 or arm64.

## 1. Install

Released charts and images are published to the GitHub Container Registry (see
[docs/releasing.md](../../docs/releasing.md)):

```bash
helm install chordlark oci://ghcr.io/nltimv/charts/chordlark --namespace chordlark --create-namespace
```

This installs the newest release; add `--version 1.2.3+42` for a particular one. Each chart deploys
the image it was released with (`ghcr.io/nltimv/chordlark:1.2.3_42` for chart `1.2.3+42`); set
`image.tag`, or `image.digest`, to run another one. The image is about 3.2 GB and holds the model
weights, so the pod needs no internet access.

To run your own build instead, build the image from this repository, push it to a registry your
cluster can pull from, and install the chart from the repository:

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t registry.example.com/chordlark:dev --push .
```

```bash
helm install chordlark ./charts/chordlark --namespace chordlark --create-namespace --set image.repository=registry.example.com/chordlark --set image.tag=dev
```

Build only the platform your nodes use to save time (for example `--platform linux/amd64`). If your
registry needs a login, create a pull secret and list it in `imagePullSecrets`.

## 2. Log in

The chart generates a password and prints how to read it; open Chordlark with a port-forward:

```bash
kubectl --namespace chordlark get secret chordlark -o jsonpath='{.data.app-password}' | base64 -d; echo
```

```bash
kubectl --namespace chordlark port-forward service/chordlark 8080:8080
```

then go to <http://localhost:8080>. `helm test chordlark --namespace chordlark` checks that the app
is up and serving the web page.

## 3. Make it reachable with an ingress

Put the settings in a file, for example `my-values.yaml`:

```yaml
ingress:
  enabled: true
  className: nginx
  annotations:
    # Allow uploads up to config.maxUploadMb (200 MB by default).
    nginx.ingress.kubernetes.io/proxy-body-size: 210m
    cert-manager.io/cluster-issuer: letsencrypt
  hosts:
    - host: chords.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: chordlark-tls
      hosts:
        - chords.example.com

networkPolicy:
  enabled: true
  ingressFrom:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: ingress-nginx
```

```bash
helm upgrade --install chordlark oci://ghcr.io/nltimv/charts/chordlark --namespace chordlark --create-namespace -f my-values.yaml
```

Use HTTPS: the password and the session cookie should not cross the network in plain text. Things
to know about the ingress:

- Chordlark must be served at the root (`/`) of its own host name; it can't live under a sub-path
  such as `/chords`. The chart refuses other paths.
- Allow request bodies at least as large as `config.maxUploadMb` (ingress-nginx's default is 1 MB,
  hence the annotation above). Other controllers have their own setting.
- Analysis progress is streamed as server-sent events. Chordlark sends `X-Accel-Buffering: no` and a
  keepalive every 15 seconds, which is enough for ingress-nginx; other proxies must not buffer
  `/api/analyses/*/events`.
- With the ingress enabled, Chordlark trusts `X-Forwarded-For` and `X-Forwarded-Proto` from any
  address (`config.forwardedAllowIps` becomes `*`), so it sees the real client address for the login
  rate limit and knows the request came over HTTPS. Only the ingress controller should be able to
  reach the pod, which is what `networkPolicy.ingressFrom` above does. If you can, set
  `config.forwardedAllowIps` to the controller's pod network instead.

## Logging in

| Setup | Values |
|---|---|
| Generated password (default) | nothing to set |
| Your own password | `auth.password` (at least 8 characters) |
| Password from your own Secret | `auth.existingSecret`, and `auth.existingSecretKey` if the key is not `app-password` |
| Single sign-on, everyone with their own songs | `auth.mode: oidc`, `auth.oidc.issuer`, `auth.oidc.clientId`, `auth.oidc.clientSecret` (or `auth.oidc.existingSecret`), and an ingress with TLS (or `auth.oidc.publicUrl`) |
| A login proxy in front (such as oauth2-proxy) | `auth.mode: none` and `auth.behindLoginProxy: true` |

A generated password is kept across upgrades. Uninstalling the release deletes it, so a reinstall
generates a new one (the library itself is kept, see below). Changing the password logs everyone
out. A password in the values restarts the pod when it changes; after changing your own Secret,
restart it yourself:

```bash
kubectl --namespace chordlark rollout restart deployment/chordlark
```

With `auth.mode: oidc`, people log in at an OpenID Connect provider (Authentik, Keycloak,
Authelia, Google, Microsoft Entra ID, …). Register `https://<your host>/api/auth/callback` as the
redirect URI there. Limit who may log in at the provider, or with `auth.oidc.allowedEmails` /
`auth.oidc.allowedGroups`: with neither, anyone the provider lets log in to the client can use
Chordlark. Songs from before go to the first person who logs in; `chordlark users` and
`chordlark move-songs` (with `kubectl exec deploy/chordlark -- …`) show and change who has which.
With the network policy on, Chordlark may reach port 443 anywhere for the provider unless you set
`networkPolicy.oidcEgressTo`. See [docs/configuration.md](../../docs/configuration.md#single-sign-on-authoidc).

```yaml
auth:
  mode: oidc
  oidc:
    issuer: https://auth.example.com/application/o/chordlark/
    clientId: chordlark
    existingSecret: chordlark-oidc   # key: oidc-client-secret
    providerName: Authentik
    allowedGroups: [music]
```

`auth.mode: none` means anyone who can reach Chordlark can use it, which is why the chart only
accepts it with `auth.behindLoginProxy: true`. Use it only when the proxy in front asks for a login
and nothing else can reach the pod (the network policy helps there).

## Storage

The library (the SQLite database and the song files) lives on one `ReadWriteOnce` volume, 20 Gi by
default (`persistence.size`). A song takes about as much space as the uploaded file, or less when
`config.keepVideo` is `false`. Use `persistence.existingClaim` for a volume you made yourself, and
`persistence.storageClass` to pick a storage class.

The volume is kept when you uninstall the release (`persistence.retainOnUninstall`), and a new
install with the same release name in the same namespace picks it up again. To delete the library
for good, delete it yourself:

```bash
kubectl --namespace chordlark delete pvc chordlark
```

With `persistence.enabled: false` the library lives in an `emptyDir` and is lost whenever the pod
is replaced: fine for trying it out, not for keeping songs.

## One pod only

Chordlark keeps its library in SQLite and runs the analyses inside its own pod, so the chart always
runs exactly one pod and has no `replicaCount`. An upgrade stops the old pod before starting the
new one, so Chordlark is unavailable for the few seconds that takes; an analysis that was running
starts again from the beginning on the new pod.

## Memory and CPU

| Value | Default | Notes |
|---|---|---|
| `resources.requests.memory` | `1Gi` | |
| `resources.limits.memory` | `4Gi` | Each running analysis needs about 0.6 GB, and decoding a long video can need more. Add about 1 GB for each extra concurrent analysis. |
| `resources.requests.cpu` | `500m` | |
| `resources.limits.cpu` | none | With a limit, each analysis uses that many threads (rounded up). |
| `config.maxConcurrentAnalyses` | `1` | Songs analysed at the same time; others wait in a queue. |
| `config.analysisThreads` | from the CPU limit | Set it to choose the threads per analysis yourself. |

A 4-minute song takes about 10 to 15 seconds with 4 cores (see [docs/phase0.md](../../docs/phase0.md)).

## Network policy

With `networkPolicy.enabled: true` the chart adds a NetworkPolicy that

- lets in connections to the web port only from `networkPolicy.ingressFrom` (any pod in the cluster
  when it is empty), plus the chart's own `helm test` pod;
- blocks every outbound connection, DNS included: Chordlark needs none. With
  `config.experimentalYoutubeImport: true` it allows DNS and outbound HTTP(S) instead
  (`networkPolicy.youtubeEgress`), which you can narrow with `networkPolicy.youtubeEgressTo`.

Network policies only work if the cluster's network plugin enforces them (Calico, Cilium and
kind's kindnet do; some plugins don't, and then the policy silently does nothing).

## Security

The pod runs as user 10001 with a read-only root filesystem, no Linux capabilities, no privilege
escalation, the `RuntimeDefault` seccomp profile and no service account token, so it can run in a
namespace that enforces the `restricted` Pod Security Standard. `/tmp` is an `emptyDir` limited to 1 Gi
(`tmp.sizeLimit`). See [privacy and security](../../docs/privacy-and-security.md) for what
Chordlark stores and how it treats uploaded files.

## All values

| Key | Default | Description |
|---|---|---|
| `image.repository` | `ghcr.io/nltimv/chordlark` | Image to run. |
| `image.tag` | chart `appVersion` | Image tag; by default the build the chart was released with (`+` written as `_`). |
| `image.digest` | `""` | `sha256:…` digest; used instead of the tag when set. |
| `image.pullPolicy` | `IfNotPresent` | |
| `imagePullSecrets` | `[]` | |
| `nameOverride`, `fullnameOverride` | `""` | |
| `auth.mode` | `password` | `password`, `oidc` or `none` (see [Logging in](#logging-in)). |
| `auth.password` | `""` | Empty: use `auth.existingSecret`, or generate one. |
| `auth.existingSecret` | `""` | Secret that holds the password. |
| `auth.existingSecretKey` | `app-password` | Key in that Secret. |
| `auth.behindLoginProxy` | `false` | Required for `auth.mode: none`. |
| `auth.oidc.issuer`, `auth.oidc.clientId` | `""` | Required for `auth.mode: oidc`; the issuer must be `https://`. |
| `auth.oidc.clientSecret` | `""` | Empty: use `auth.oidc.existingSecret`, or none (a public client). |
| `auth.oidc.existingSecret`, `.existingSecretKey` | `""`, `oidc-client-secret` | Secret that holds the client secret. |
| `auth.oidc.publicUrl` | `""` | Where people open Chordlark (`https://`); empty: the first ingress host. |
| `auth.oidc.providerName` | `""` | Shown on the button: "Log in with …". |
| `auth.oidc.scopes` | `openid email profile` | |
| `auth.oidc.allowedEmails`, `.allowedGroups` | `[]` | Who may log in; both empty: whoever the provider lets in. |
| `auth.oidc.groupsClaim` | `groups` | Claim that lists a person's groups. |
| `auth.oidc.trustUnverifiedEmails` | `false` | Count addresses the provider doesn't mark as verified. |
| `config.maxUploadMb` | `200` | Largest upload (or import) in MB. |
| `config.maxSongMinutes` | `10` | Longest song accepted. |
| `config.keepVideo` | `true` | Keep the video of video files. |
| `config.maxConcurrentAnalyses` | `1` | Songs analysed at the same time. |
| `config.analysisThreads` | `null` | Threads per analysis; empty: the CPU limit, or the node's CPUs. |
| `config.analysisTimeoutSeconds` | `1800` | An analysis that takes longer fails. |
| `config.secureCookies` | `auto` | `auto`, `true` or `false`. |
| `config.forwardedAllowIps` | `""` | Trusted proxies; empty: `*` with the ingress, else `127.0.0.1`. |
| `config.experimentalYoutubeImport` | `false` | Experimental YouTube import (see [docs/youtube-import.md](../../docs/youtube-import.md)). |
| `extraEnv` | `[]` | More environment variables (see [docs/configuration.md](../../docs/configuration.md)). |
| `persistence.enabled` | `true` | |
| `persistence.existingClaim` | `""` | |
| `persistence.storageClass` | `""` | Empty: the default class; `-`: none. |
| `persistence.accessModes` | `[ReadWriteOnce]` | |
| `persistence.size` | `20Gi` | |
| `persistence.annotations` | `{}` | |
| `persistence.retainOnUninstall` | `true` | Keep the volume on `helm uninstall`. |
| `service.type`, `service.port` | `ClusterIP`, `8080` | |
| `service.annotations` | `{}` | |
| `ingress.enabled` | `false` | |
| `ingress.className` | `""` | |
| `ingress.annotations` | `{}` | |
| `ingress.hosts` | `chordlark.example.com`, path `/` | Paths must be `/`. |
| `ingress.tls` | `[]` | |
| `networkPolicy.enabled` | `false` | |
| `networkPolicy.ingressFrom` | `[]` | NetworkPolicy `from` entries; empty: any pod. |
| `networkPolicy.youtubeEgress` | `true` | Allow DNS and HTTP(S) out when YouTube import is on. |
| `networkPolicy.youtubeEgressTo` | `[]` | NetworkPolicy `to` entries for that traffic; empty: anywhere. |
| `networkPolicy.oidcEgress` | `true` | Allow DNS and HTTPS out to the provider with `auth.mode: oidc`. |
| `networkPolicy.oidcEgressTo` | `[]` | NetworkPolicy `to` entries for that traffic; empty: anywhere. |
| `networkPolicy.extraEgress` | `[]` | More egress rules. |
| `resources` | see above | |
| `tmp.sizeLimit` | `1Gi` | Size of `/tmp`. |
| `podSecurityContext`, `securityContext` | see `values.yaml` | |
| `serviceAccount.create`, `.name`, `.annotations` | `true`, `""`, `{}` | |
| `startupProbe`, `readinessProbe`, `livenessProbe` | `/api/health` | |
| `terminationGracePeriodSeconds` | `30` | |
| `podAnnotations`, `podLabels` | `{}` | |
| `priorityClassName`, `nodeSelector`, `tolerations`, `affinity` | empty | |

## Uninstall

```bash
helm uninstall chordlark --namespace chordlark
```

This keeps the library's volume; see [Storage](#storage) to delete it.
