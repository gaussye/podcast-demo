# agent/ — M365 Copilot Studio Agent artifacts

This directory documents (and, where the format supports it, provides importable
definitions for) the **Copilot Studio side** of Podcast Studio. Copilot Studio Topics
and Agent Flows are authored and hosted in the Power Platform, not deployed via this
repo's Bicep/azd pipeline — so unlike `src/` and `infra/`, most of this directory is
**reference/design documentation** for whoever builds the Agent in the maker portal,
plus a small number of artifacts (the custom connector OpenAPI spec, the Adaptive
Card JSON templates) that can be imported/pasted directly.

See `.azure/deployment-plan.md` and the session decision log for why the architecture
ended up here (M365 Copilot Studio Agent + Adaptive Cards, backed by one small Azure
Container App) instead of a custom three-column web UI.

## Contents

| Path | What it is | How to use it |
|---|---|---|
| `connectors/podcast-backend-connector.json` | OpenAPI (Swagger 2.0) definition of the backend service's 3 connector-facing operations (`ExtractDocumentText`, `SynthesizeEpisode`, `GetJobStatus`). | In the Power Platform admin center / Copilot Studio maker portal, create a **Custom Connector** → *Import from OpenAPI file* → upload this file. Before importing, replace the three `REPLACE_WITH_*` placeholders (`host`, tenant ID in `tokenUrl`, app client ID in the OAuth2 scope) with the real values from the deployed infra (`azd env get-values`) and the Entra App Registration created for this connector (see below). |
| `cards/script-review-card.json` | Adaptive Card shown after script generation — the **user confirmation gate** before any Speech API call. | Paste into the Topic's "Adaptive Card" message node (JSON editor) in Copilot Studio. |
| `cards/voice-selection-card.json` | Adaptive Card for choosing host/guest zh-CN voices + target duration (5/10/15 min). | Same as above. |
| `cards/audio-ready-card.json` | Adaptive Card with the final MP3 download link. | Same as above. |
| `cards/error-card.json` | Generic reusable error card (bad upload, invalid script, failed job). | Same as above. |
| `topics/generate-script.md` | Design doc for the "upload → extract → generate script → confirm" Topic, including the exact prompt-injection-hardened system prompt to use in the generative-AI node. | Build the Topic by hand in Copilot Studio following this doc step by step. |
| `topics/generate-audio.md` | Design doc for the "voice/duration selection → synthesize → poll → deliver" Topic, plus the standalone "查询进度" (check progress) Topic. | Same as above. |

## One-time manual setup (outside this repo)

These steps happen in the Azure portal / Entra admin center / Power Platform admin
center and are **not** automated by `azd`/Bicep, because they involve interactive
consent flows and Power Platform environment concepts outside an ARM/Bicep
deployment's scope. Perform them once, after `azd provision`/`azd deploy` has created
the backend Container App:

1. **Entra App Registration for the connector** (client-credentials, service-to-service):
   - Register a new app (e.g. `podcast-studio-connector`).
   - Expose an API scope, e.g. `api://<app-client-id>/.default`.
   - Note the **Application (client) ID** — this is `BACKEND_APP_CLIENT_ID`. Set it on the
     already-deployed Container App via `azd env set BACKEND_APP_CLIENT_ID <id>` followed
     by `azd deploy backend` (or update the Container App env var directly), so the
     backend validates inbound tokens against the correct audience.
   - Create a client secret (or, preferably, a certificate) for the *custom connector*
     to authenticate as itself when requesting tokens — this credential is stored only
     in the Custom Connector's connection configuration inside Power Platform, never in
     this repo, never in a browser-visible setting.
   - Grant the app only what it needs: no delegated/application Graph permissions are
     required — it only needs to present a validly-issued token whose `aud` claim
     matches `BACKEND_APP_CLIENT_ID`, which the backend already validates itself
     (`app/auth.py`, `require_connector_auth`).
2. **Custom connector**: import `connectors/podcast-backend-connector.json` as described
   in the table above, then create a **Connection** using the client ID/secret from step 1.
3. **Copilot Studio Agent**: create the Agent, add the two Topics described in
   `topics/generate-script.md` and `topics/generate-audio.md` (plus the standalone
   "查询进度" topic), wire in the custom connector's three actions, and add the four
   Adaptive Cards.
4. **Publish**: publish the Agent to Teams / M365 Copilot, scoped to **tenant-internal
   availability only** (per the confirmed decision — no external/public listing).

## Why this can't all live in Bicep/YAML

Copilot Studio Topics, Agent Flows, and connections are Power Platform/Dataverse
objects, not ARM resources — there is no Bicep resource type for "Copilot Studio
Topic". Solutions can be exported as `.zip` (Dataverse solution packages) for
source control, which is a reasonable follow-up once the Agent is built by hand in
the maker portal; that exported solution file could later be added under this
directory for versioning, but hand-authoring is the practical starting point.
