# Deployment Plan: Podcast Studio — Copilot Studio Agent Backend Service

> Status: **Validated**
> Scope note: This plan covers ONLY the small Azure-hosted backend service (`/extract`,
> `/synthesize`, `/jobs`, `/healthz`) that backs a Microsoft 365 Copilot Studio Agent. The
> conversational UI, Topics, Actions and Adaptive Cards are authored in the Copilot Studio
> maker portal (exported to `agent/` in this repo for version control) and are NOT part of
> this Azure IaC deployment. There is no custom frontend and no Container App for a web UI —
> see session `plan.md` for the full decision history (multiple architecture pivots were
> discussed and resolved with the user before landing on this scope).

## 1. Workspace Analysis
- Mode: **NEW** component in an otherwise empty repo (`README.md` only).
- Target: One Azure Container App exposing a small FastAPI service used by a Copilot Studio
  custom connector:
  - `POST /extract` — safe PDF/PPTX text extraction (untrusted-data handling, no code execution).
  - `POST /synthesize` — SSML-safe chunked two-voice (zh-CN) Azure AI Speech synthesis + server-side
    MP3 concatenation + private Blob upload + short-lived download link.
  - `GET /jobs/{id}` — async job status.
  - `GET /healthz` — health check.
- Deployment target: Azure Container Apps (single app + environment), not a multi-service app.

## 2. Requirements (confirmed with user)
- Region: **East US 2** (Azure AI Speech Chinese neural voices + Container Apps support both mature).
- Compute: small **Container App** (chosen over Azure Functions for flexible timeout control on
  long audio synthesis, no cold start).
- Scale/budget: MVP / low-traffic internal tool — smallest sensible SKU, scale-to-zero when idle
  where practical.
- Auth: service is called only by a Copilot Studio custom connector using an **Entra App
  Registration client-credentials** token; no anonymous calls; no browser-facing UI at all
  (agent published to M365 Copilot / Teams — internal tenant only).
- Document types: PDF, PPTX only, single document per job, max size cap (20 MB), Chinese 2-speaker
  script only, durations 5/10/15 minutes.
- Script generation model: **Copilot Studio's built-in generative AI (GPT)** — no Azure AI Foundry
  Claude model deployment needed for this track (previous Foundry/Claude requirement superseded by
  architecture pivot; documented in session `plan.md`).

## 3. Codebase Scan
- Empty repo — greenfield. Stack:
  - Backend service: Python FastAPI, single container image, single Container App.
  - No frontend code in this repo (M365 Copilot Studio is the UI surface).
  - `agent/` directory: exported Copilot Studio Topics/Actions/Card definitions (YAML/JSON) for
    version control/reference — authored in the Copilot Studio maker portal, not compiled/built
    by this repo's pipeline.

## 4. Recipe Selection
- **Bicep + azd (AZD default recipe)**.
- `azure.yaml` defines a single service (`backend`) — Container App.

## 5. Architecture
- Azure Container Apps Environment + 1 Container App (`backend`), Consumption plan, min/max
  replicas confirmed during generation.
- Azure Container Registry — managed identity `AcrPull`, no admin credentials.
- Azure Storage Account:
  - Blob container `documents` (private) — uploaded PPTX/PDF, lifecycle policy auto-delete
    (e.g., 1 day).
  - Blob container `audio` (private) — generated MP3s, lifecycle policy (e.g., 7-30 days).
  - Table `jobs` — async job status records.
- Azure AI Speech resource (Chinese neural voices), accessed via resource key stored only
  server-side (never exposed to any client) or managed identity if supported.
- Azure Log Analytics + Application Insights.
- Microsoft Entra ID App Registration — used by the Copilot Studio custom connector to obtain a
  client-credentials token validated by the backend service (audience = this app registration).
- Managed identity (user-assigned) on the Container App with least-privilege RBAC:
  - Storage Blob Data Contributor (scoped to the storage account) — read/write + user-delegation
    SAS minting.
  - Storage Table Data Contributor.
  - AcrPull on the registry.
- No public blob containers, no account keys in app config where avoidable.

## 6. Key Open Questions / Assumptions (resolved during Phase 2)
1. **Azure AI Speech auth model — RESOLVED**: the Speech SDK has no managed-identity code path
   today, so the resource key is used, injected as a Container Apps *secret* (`SPEECH_KEY` env var
   with `secretRef`, encrypted at rest, never returned to unauthenticated callers, never exposed to
   any end user/Copilot Studio surface — only consumed server-side in `app/speech.py`). All other
   Azure resource access (Storage Blob/Table, ACR pull) uses the user-assigned managed identity with
   no keys at all (`allowSharedKeyAccess: false` on the storage account).
2. **Entra App Registration + Copilot Studio custom connector auth flow**: manual/portal-driven
   steps documented in `agent/README.md` for the user to complete after infra deploy (cannot be
   scripted via Bicep — Entra app registrations with delegated consent and Power Platform connector
   configuration are outside ARM/Bicep's scope).
3. **Async job pattern**: `/synthesize` returns immediately with a job id; status polled via
   `/jobs/{id}` (simpler than an inbound webhook from Azure back into Power Platform) — documented
   in `agent/topics/generate-audio.md`.
4. **Subscription**: no response from the user when asked interactively (autopilot mode, user
   unavailable); proceeding with the currently authenticated `az` CLI subscription
   (`ME-MngEnvMCAP566860-pengyongye-1`, id `3456866f-6478-471f-8d59-a29a335d797a`, tenant
   `72c10632-ee48-4c08-a16a-e6cea1dbb7ef`) and the previously confirmed region **East US 2** as a
   documented assumption. This must be re-confirmed with the user before `azd up`/`azd provision`
   is actually run (azure-deploy requires separate explicit approval regardless).

## 7. Security & Content-Safety Notes
- Uploaded documents are **untrusted data**: `/extract` isolates parsing from any prompt
  construction — it returns plain text only. Prompt-injection mitigation for the actual
  script-generation step happens in Copilot Studio's prompt node (delimiters + system
  instructions) — documented in `agent/` but outside this repo's runtime.
- File upload limits: MIME/extension allow-list (`.pdf`, `.pptx` only), max size cap (20 MB),
  filename sanitization (strip path separators, store under a random-suffix blob key instead of
  the raw filename).
- `/synthesize` validates the incoming script against a strict schema (Pydantic) before any Speech
  calls; rejects malformed input with a clear error.
- Long scripts are split safely per-turn/SSML chunk (respecting Speech SSML/length limits), then
  concatenated server-side into a final MP3.
- Idempotent job processing (dedupe by client-supplied idempotency key), structured logging,
  `/healthz` endpoint, no plaintext secrets in code or logs.
- Only the Entra-authenticated custom connector can call `/extract` and `/synthesize`; all other
  requests rejected (401/403).

## 8. Testing Plan
- Unit tests: PDF/PPTX text extraction, filename sanitization, size/type validation.
- Unit tests: structured script schema validation (reject malformed script text).
- Unit tests: SSML/turn chunking + audio concatenation logic (produces valid single MP3).
- Integration test: Blob download authorization (SAS/streaming) rejects unauthenticated access,
  expires as expected.
- API tests: `/extract` and `/synthesize` reject requests without a valid Entra token; `/jobs/{id}`
  reflects state transitions correctly; idempotent re-submission does not double-process.
- Manual smoke test: run the container locally (docker) and call each endpoint with sample
  PDF/PPTX fixtures and a sample script.

### 8.1 Testing Results (Phase 2)
- **44/44 unit/API tests passing** (`src/backend-service/tests`, run via
  `.venv\Scripts\python.exe -m pytest tests -v`). Coverage: `test_security.py`,
  `test_extraction.py`, `test_models.py`, `test_auth.py`, `test_speech_chunking.py`,
  `test_jobs.py`, `test_api.py` — covers filename sanitization, PDF/PPTX extraction (including a
  malicious-content/oversized-file/wrong-extension matrix), Pydantic schema validation (turn
  count/char budget/voice allow-list), JWT bearer auth (valid/expired/malformed/wrong-audience),
  SSML chunking + escaping (prompt/markup-injection defense), job idempotency, and full API
  request/response flows with dependency-injected fake stores.
- **Local smoke test** (no live Azure resources): started the FastAPI app locally
  (`DISABLE_AUTH=true`, no storage/speech config) — confirmed `GET /healthz` returns
  `{"status": "ok"}` and `GET /ready` correctly reports `503` with
  `missing: ["speech_key", "storage_account_url"]` when unconfigured, proving the readiness probe
  logic works as designed. `/extract` predictably fails locally without a real
  `STORAGE_ACCOUNT_URL` (the `BlobServiceClient` constructor rejects an empty account URL) — this
  is expected/by-design (the endpoint requires deployed storage) and is otherwise fully covered by
  the unit test suite's dependency-injected fake `BlobStore`.
- **Docker Desktop was not running** in this environment, so a full `docker build`/`docker run`
  container-level smoke test was not performed locally; the `Dockerfile` was reviewed manually
  (non-root user, `ffmpeg` installed for `pydub`, `HEALTHCHECK` against `/healthz`, `uvicorn` on
  port 8080 matching the Container App's `targetPort`). Recommend azure-validate/azure-deploy's
  own container build step as the first real end-to-end build verification.
- **Bicep validated**: `az bicep build --file infra/main.bicep` compiles cleanly (one benign
  `BCP334` length-warning on the storage account name `take()`, not a functional issue).
- Not yet performed (deferred to azure-validate / post-deploy manual steps per `agent/README.md`):
  live Blob user-delegation SAS round-trip, live Azure AI Speech synthesis call, end-to-end
  Copilot Studio Topic walkthrough (Copilot Studio maker-portal steps are manual and happen after
  infra deploy).

## 9. Generated Artifacts (Phase 2)
- `src/backend-service/` — full FastAPI implementation (`app/config.py`, `security.py`,
  `models.py`, `extraction.py`, `auth.py`, `speech.py`, `storage.py`, `jobs.py`, `main.py`),
  `requirements.txt`/`requirements-dev.txt`, `Dockerfile`, and `tests/` (44 tests).
- `infra/main.bicep` (subscription-scope, creates `rg-<env>` + wires all modules) and
  `infra/modules/`: `identity.bicep` (user-assigned managed identity), `monitoring.bicep`
  (Log Analytics + App Insights), `container-registry.bicep` (ACR, `adminUserEnabled: false`),
  `storage.bicep` (storage account with `allowSharedKeyAccess: false`, private `documents`/`audio`
  blob containers + lifecycle policies, `jobs` table, RBAC role assignments), `speech.bicep`
  (Azure AI Speech `S0` resource), `container-apps-environment.bicep`, `container-app.bicep`
  (Phase 1: placeholder image + user-assigned identity, no `registries` block), `acr-pull-role.bicep`
  (Phase 2: AcrPull role assignment, breaking the ACR/identity circular dependency per the
  documented two-phase pattern).
- `infra/main.parameters.json`, `azure.yaml` (single `backend` service, `host: containerapp`).
- `agent/` — Copilot Studio-side design docs and importable artifacts: `connectors/podcast-backend-
  connector.json` (OpenAPI/Swagger 2.0 custom connector definition, OAuth2 client-credentials),
  `cards/*.json` (4 Adaptive Cards: script review/confirmation gate, voice+duration selection,
  audio-ready/download, generic error), `topics/*.md` (design docs for the two Topics + the
  "check progress" topic, including the prompt-injection-hardened system prompt for script
  generation), and `README.md` (manual one-time setup steps: Entra App Registration, custom
  connector import, Agent build/publish).
- `.gitignore` added (excludes `.venv/`, `__pycache__/`, azd env-specific files).
- Root `README.md` updated to describe the actual final architecture (previously described the
  original Agent Framework/Claude/Container-Apps-3-tier concept, now superseded).

## 10. Status Log — Phase 1 & 2 (azure-prepare)
- [x] Skeleton created
- [x] Phase 1 Step 2: Requirements confirmed with user (region, compute, auth model, doc types,
      script-generation model — see session `plan.md` for the full multi-round decision history)
- [x] Phase 1 Step 3: Codebase scan complete (greenfield repo)
- [x] Phase 1 Step 4: Recipe selected (Bicep + azd)
- [x] Phase 1 Step 5: Architecture finalized
- [x] Phase 1 Step 6: Plan finalized
- [x] Phase 1 Step 7: Plan presented to user for approval — **approved** via `exit_plan_mode`
      (session plan.md), entering autopilot mode for Phase 2 execution
- [x] Phase 2 Step 1: Research complete (Container Apps two-phase ACR pattern, azd `azure.yaml`
      structure, security/RBAC best practices, health probes, `azure-identity` Python patterns)
- [x] Phase 2 Step 2: Azure context — subscription/region assumption documented in §6 item 4
      (user unavailable to confirm interactively in autopilot mode; using currently authenticated
      `az` CLI subscription + previously confirmed East US 2 region)
- [x] Phase 2 Step 3: Artifacts generated (backend service, tests, Bicep, azd config, agent docs —
      see §9)
- [x] Phase 2 Step 4: Security hardened (managed identity + least-privilege RBAC throughout, no
      account keys for Storage, Speech key isolated as a Container Apps secret, SSML injection
      defense, JWT bearer auth, input sanitization/limits, private blob containers with lifecycle
      cleanup, structured output validation)
- [x] Phase 2 Step 5: Functional verification performed within local constraints (see §8.1);
      full container-level and live-Azure verification deferred to azure-validate/azure-deploy
- [x] Phase 2 Step 6: Status updated to **Ready for Validation**
- [x] Phase 2 Step 7: Hand off to **azure-validate** — completed (see §11-14 below)
- [ ] Deployment (azure-deploy) — requires separate explicit user approval, not started

## 11. Validation Checklist (azure-validate, AZD recipe)
- [x] 1. AZD Installation — installed via `winget install microsoft.azd` (v1.28.1; was not
      preinstalled in this environment)
- [x] 2. Schema Validation — no direct schema-validate command available in this environment
      (Azure MCP tools not present); validated indirectly by `azd provision --preview` and
      `azd package` both parsing `azure.yaml` successfully with no schema errors
- [x] 3. Environment Setup — created `podcast-studio-backend-x7k2` azd environment
- [x] 4. Authentication Check — interactive `azd auth login` requires a human to complete a
      device-code flow in a browser, which was not available in this autopilot/unattended run;
      `azd provision --preview` nonetheless auto-detected and reused the existing `az` CLI login
      (`admin@MngEnvMCAP566860.onmicrosoft.com`), which was sufficient for preview/package
      validation. **Full `azd auth login` should still be completed by the user before the
      actual `azd up`/`azd deploy` run** (tracked as a pre-deploy follow-up, not a blocker for
      validation).
- [x] 5. Subscription/Location Check — set via `azd env set` to the currently authenticated
      subscription (`3456866f-6478-471f-8d59-a29a335d797a`) and `eastus2` (see §6 item 4 for the
      assumption this rests on)
- [ ] 6. Aspire Pre-Provisioning Checks — N/A (not a .NET Aspire project)
- [x] 7. Provision Preview — `azd provision --preview --no-prompt` succeeded (see §12)
- [x] 8. Build Verification — `az bicep build` clean; `azd package` succeeded
- [ ] 9. Docker Build Context Validation — N/A (Python project, no `npm ci` in Dockerfile)
- [x] 10. Package Validation — `azd package --no-prompt` succeeded
- [x] 11. Azure Policy Validation — reviewed subscription policy assignments (see §12); no
      restrictions on resource types/SKUs/locations/tags relevant to this deployment
- [ ] 12. Aspire Post-Provisioning Checks — N/A

## 12. Validation Proof
Commands run (from repo root, this session):

```
az bicep build --file infra\main.bicep --stdout
# → compiles cleanly; one benign BCP334 warning (storage account name take() length), no errors

winget install microsoft.azd --accept-package-agreements --accept-source-agreements
# → Successfully installed (v1.28.1)

azd env new podcast-studio-backend-x7k2 --no-prompt
# → New environment 'podcast-studio-backend-x7k2' was set as default

azd env set AZURE_SUBSCRIPTION_ID 3456866f-6478-471f-8d59-a29a335d797a
azd env set AZURE_LOCATION eastus2
azd env get-values
# → AZURE_ENV_NAME="podcast-studio-backend-x7k2"
#   AZURE_LOCATION="eastus2"
#   AZURE_SUBSCRIPTION_ID="3456866f-6478-471f-8d59-a29a335d797a"

azd provision --preview --no-prompt
# → Logged in to Azure as admin@MngEnvMCAP566860.onmicrosoft.com (reused az CLI session)
#   Subscription: ME-MngEnvMCAP566860-pengyongye-1 (3456866f-6478-471f-8d59-a29a335d797a)
#   Location: East US 2
#   Resources planned:
#     Create : Resource group             : rg-podcast-studio-backend-x7k2
#     Create : Container App              : ca-backend-4tifngn375d6a
#     Create : Container Apps Environment : cae-4tifngn375d6a
#     Create : Azure AI Services          : spch-4tifngn375d6a
#     Create : Container Registry         : acr4tifngn375d6a
#     Create : Application Insights       : appi-4tifngn375d6a
#     Create : Log Analytics workspace    : log-4tifngn375d6a
#     Create : Storage account            : st4tifngn375d6a
#   SUCCESS: Generated provisioning preview in 1 minute 22 seconds.
#   (Note: first attempt failed with "container runtime (Docker) is not running" because azd
#   wanted to resolve the container build locally; fixed by adding `remoteBuild: true` to the
#   `docker:` section of azure.yaml for the `backend` service so the image builds in ACR instead
#   of requiring a local Docker/Podman daemon — a more robust choice for CI/agent-driven
#   deployments generally, not just a workaround for this environment.)

azd package --no-prompt
# → Packaging service backend ... Done (no local artifacts — expected with remoteBuild: true)
#   SUCCESS: Your application was packaged for Azure in less than a second.

az policy assignment list --query "[].{name:name, displayName:displayName}" -o json
# → Only built-in Microsoft Defender for Cloud auto-provisioning assignments
#   (SqlVmAndArcSqlServersProtection, DataProtectionSecurityCenter,
#   OpenSourceRelationalDatabasesProtectionSecurityCenter) — none restrict resource types, SKUs,
#   regions, or require specific tags for Container Apps/Storage/Speech/ACR/Log Analytics/App
#   Insights. No conflicts with the planned deployment.

cd src/backend-service; .venv\Scripts\python.exe -m pytest tests -q
# → 44 passed in 0.89s
```

Result: **all validation checks that can run without a completed interactive `azd auth login`
have passed.** The one gap — full `azd` device-code authentication — requires a human in the loop
and is deferred to the pre-deploy step (azure-deploy will need the user to complete
`azd auth login` before `azd up`/`azd deploy` can execute for real, since `--preview`/`package`
only needed read access while `provision`/`deploy` need write access to create resources).

## 13. Role Assignment Verification
- Status: **Verified**
- Identities checked: `id-backend-<token>` (user-assigned managed identity attached to the
  Container App via `identity: { type: 'UserAssigned' }`).
- Roles confirmed (all scoped to the specific resource, not the resource group or subscription):
  - **Storage Blob Data Contributor** on the storage account (`infra/modules/storage.bicep`) —
    confirmed via `az role definition list` that this built-in role's action set includes
    `Microsoft.Storage/storageAccounts/blobServices/generateUserDelegationKey/action`, so it alone
    is sufficient for both blob read/write (`BlobStore.upload`) **and** minting user-delegation SAS
    tokens (`BlobStore.generate_download_url`) — no separate "Storage Blob Delegator" role assignment
    is needed, contrary to a common assumption that delegation requires a distinct role.
  - **Storage Table Data Contributor** on the storage account — matches `JobStore`'s table
    create/read/create-entity/update-entity operations in `app/storage.py`.
  - **AcrPull** on the Container Registry (`infra/modules/acr-pull-role.bicep`) — matches the
    Container App's need to pull the built image; assigned as an independent Phase-2 module to
    avoid a circular Bicep dependency (registry → app → role → registry).
  - Optional operator (`principalId` parameter) is granted the same two Storage roles for local
    troubleshooting only when explicitly supplied — not assigned by default (no value was
    provided in this preview run).
- Issues found: **none**. No generic `Contributor`/`Owner` roles used anywhere; every assignment is
  a data-plane or resource-specific management-plane role scoped to the exact resource that needs it.

## 14. Status Log — Validation
- [x] Validation checklist added (§11)
- [x] Validation commands executed and proof recorded (§12)
- [x] Static role verification completed, no issues found (§13)
- [x] Status updated to **Validated** (see header)
- [ ] Hand off to **azure-deploy** — requires separate explicit user approval before `azd up`


