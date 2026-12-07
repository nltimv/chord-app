{{- define "chordlark.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "chordlark.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "chordlark.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "chordlark.selectorLabels" -}}
app.kubernetes.io/name: {{ include "chordlark.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "chordlark.labels" -}}
helm.sh/chart: {{ include "chordlark.chart" . }}
{{ include "chordlark.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | replace "+" "_" | trunc 63 | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "chordlark.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "chordlark.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{- define "chordlark.image" -}}
{{- if .Values.image.digest }}
{{- printf "%s@%s" .Values.image.repository .Values.image.digest }}
{{- else }}
{{- printf "%s:%s" .Values.image.repository (default (.Chart.AppVersion | replace "+" "_") .Values.image.tag) }}
{{- end }}
{{- end }}

{{/* The Secret holding APP_PASSWORD: the user's own, or the chart's. */}}
{{- define "chordlark.secretName" -}}
{{- default (include "chordlark.fullname" .) .Values.auth.existingSecret }}
{{- end }}

{{- define "chordlark.secretKey" -}}
{{- if .Values.auth.existingSecret }}
{{- .Values.auth.existingSecretKey }}
{{- else -}}
app-password
{{- end }}
{{- end }}

{{/* The password the chart stores: from values, else the one already stored, else a new one. */}}
{{- define "chordlark.password" -}}
{{- if .Values.auth.password }}
{{- .Values.auth.password }}
{{- else }}
{{- $existing := lookup "v1" "Secret" .Release.Namespace (include "chordlark.fullname" .) }}
{{- if and $existing $existing.data (index $existing.data "app-password") }}
{{- index $existing.data "app-password" | b64dec }}
{{- else }}
{{- randAlphaNum 24 }}
{{- end }}
{{- end }}
{{- end }}

{{- define "chordlark.forwardedAllowIps" -}}
{{- if .Values.config.forwardedAllowIps }}
{{- .Values.config.forwardedAllowIps }}
{{- else if .Values.ingress.enabled -}}
*
{{- else -}}
127.0.0.1
{{- end }}
{{- end }}

{{/* Stop early, with a plain message, on settings the app would refuse to start with. */}}
{{- define "chordlark.validate" -}}
{{- if and (eq .Values.auth.mode "none") (not .Values.auth.behindLoginProxy) }}
{{- fail "auth.mode=none lets anyone who can reach Chordlark use it. Set auth.behindLoginProxy=true only if a proxy in front asks for a login; otherwise use auth.mode=password." }}
{{- end }}
{{- if .Values.ingress.enabled }}
{{- range .Values.ingress.hosts }}
{{- range .paths }}
{{- if ne .path "/" }}
{{- fail (printf "ingress path %q: Chordlark must be served at the root path \"/\" of its host (it can't live under a sub-path)." .path) }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}
{{- if and (eq .Values.auth.mode "password") .Values.auth.password (lt (len .Values.auth.password) 8) }}
{{- fail "auth.password must be at least 8 characters long." }}
{{- end }}
{{- end }}
