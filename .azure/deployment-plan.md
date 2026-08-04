# Azure Deployment Plan

> **Status:** Deployed

Generated: 2026-08-04T14:38:00+08:00

---

## 1. Project Overview

**Goal:** Update the existing production Podcast Studio App Service so its MCP endpoint exposes
`save_generated_script`, then configure the existing Copilot Studio Agent through Playwright.

**Path:** Modify Existing

**Scope:** Application code update only. Do not provision, delete, resize, or migrate Azure resources.

---

## 2. Requirements

| Attribute | Value |
|-----------|-------|
| Classification | Production |
| Scale | Existing small App Service deployment |
| Budget | No new resources or SKU changes |
| Subscription | ME-MngEnvMCAP566860-pengyongye-1 (`3456866f-6478-471f-8d59-a29a335d797a`) — confirmed 2026-08-04 |
| Location | West US 2 — confirmed 2026-08-04 |
| Resource group | `rg-podcast-studio-westus2` |
| Deployment target | `podcast-studio-webapp-cvhz6a` |
| Endpoint | `https://podcast-studio-webapp-cvhz6a.azurewebsites.net` |

---

## 3. Components Detected

| Component | Type | Technology | Path |
|-----------|------|------------|------|
| Podcast Studio | Web UI + API + MCP | Node.js, Express, TypeScript, React/Vite | `src/frontend-app` |
| Agent definitions | Copilot Studio configuration | Markdown, OpenAPI, Adaptive Cards | `agent` |

---

## 4. Recipe Selection

**Selected:** AZCLI

**Rationale:** The existing deployment uses an imperative, documented App Service zip-deploy
procedure in `infra/README.md`. This update changes application code only and must not reprovision
the established infrastructure.

---

## 5. Architecture

**Stack:** Existing Azure App Service Linux / Node 20

### Service Mapping

| Component | Azure Service | Change |
|-----------|---------------|--------|
| Node.js web/API/MCP application | Existing Azure App Service | Zip-deploy updated build |
| Storage, Speech, Azure OpenAI, Key Vault, App Insights | Existing resources | No configuration or resource changes |
| Copilot Studio Agent | Existing Power Platform environment | Update Instructions/tools after backend deployment |

### Security

- Preserve existing `X-Agent-Api-Key` authentication for `/mcp` and `/api/agent/*`.
- Preserve managed identity/RBAC for Azure Storage and Azure OpenAI.
- Do not print, read into chat, or modify secrets.
- The imported script remains `confirmed=false`; server-side confirmation remains mandatory.

---

## 6. Provisioning Limit Checklist

No Azure resources are being provisioned and no SKU/capacity is changing.

| Resource Type | Number to Deploy | Total After Deployment | Limit/Quota | Notes |
|---------------|------------------|------------------------|-------------|-------|
| Azure resources | 0 | Unchanged | Not applicable | Application zip update only |

**Status:** ✅ No provisioning capacity required.

---

## 7. Execution Checklist

### Phase 1: Planning
- [x] Analyze workspace
- [x] Gather requirements
- [x] Confirm subscription and location with user
- [x] Confirm zero-resource provisioning inventory
- [x] Scan codebase
- [x] Select AZCLI recipe
- [x] Plan application-only update
- [x] User approved this plan

### Phase 2: Execution
- [x] Implement and review `save_generated_script`
- [x] Add Agent Instructions and versioned Topic/OpenAPI updates
- [x] Add targeted MCP and REST tests
- [x] Package production artifact (performed as part of validation)
- [x] Update status to Ready for Validation

### Phase 3: Validation
- [x] Invoke azure-validate skill
- [x] Confirm Azure CLI authentication and target app state
- [x] Run full test suite
- [x] Run production build
- [x] Verify deployment archive contains `dist/server/index.js`
- [x] Record validation proof
- [x] Update status to Validated

### Phase 4: Deployment
- [x] Invoke azure-deploy skill
- [x] Zip-deploy to the existing App Service
- [x] Verify `/healthz`, `/readyz`, and MCP `tools/list`
- [x] Use Playwright/CDP to update Copilot Studio Agent Instructions/tools
- [x] Run attachment-to-script confirmation-gate test
- [x] Update status to Deployed

---

## 8. Validation Proof

| Check | Command Run | Result | Timestamp |
|-------|-------------|--------|-----------|
| Azure CLI | `az version` | ✅ Azure CLI 2.81.0 | 2026-08-04 14:47 +08:00 |
| Subscription | `az account show` | ✅ `3456866f-6478-471f-8d59-a29a335d797a` | 2026-08-04 14:47 +08:00 |
| Deployment target | `az webapp show -g rg-podcast-studio-westus2 -n podcast-studio-webapp-cvhz6a` | ✅ Running, West US 2, SystemAssigned identity | 2026-08-04 14:47 +08:00 |
| Tests | `npm test` | ✅ 51 tests passed across 9 files | 2026-08-04 14:47 +08:00 |
| Build | `npm run build` | ✅ TypeScript and Vite production build | 2026-08-04 14:47 +08:00 |
| Package dependencies | `npm ci --omit=dev` in isolated artifact directory | ✅ 251 production packages | 2026-08-04 14:47 +08:00 |
| Archive structure | Inspect `deploy.zip` entries | ✅ `dist/server/index.js` present; 34,652,677 bytes | 2026-08-04 14:47 +08:00 |
| Initial deployment | `az webapp deploy --type zip` | ✅ `RuntimeSuccessful`; 8 MCP tools discovered | 2026-08-04 14:55 +08:00 |
| Copilot Studio compatibility fix | MCP `turns` Table changed to validated `turnsJson` | ✅ Avoids nested-table speaker elicitation | 2026-08-04 15:10 +08:00 |
| Final deployment | `az webapp deploy --type zip --clean true` | ✅ `RuntimeSuccessful`; health/readiness ready | 2026-08-04 15:13 +08:00 |
| Native attachment E2E | Playwright/CDP Test panel | ✅ PDF analyzed, 17-turn script saved as `confirmed=false`, then explicitly confirmed | 2026-08-04 15:22 +08:00 |
| Speech/download E2E | MCP tools + user-delegation SAS | ✅ 1,524,672-byte `audio/mpeg`, MPEG header `FF F3` | 2026-08-04 15:27 +08:00 |

**Validated by:** azure-validate skill
**Validation timestamp:** 2026-08-04 14:47:27 +08:00

---

## 9. Files

| File | Purpose | Status |
|------|---------|--------|
| `.azure/deployment-plan.md` | Deployment source of truth | ✅ |
| `src/frontend-app/server/mcpServer.ts` | New MCP tool | ✅ |
| `src/frontend-app/server/app.ts` | Import/persistence handler | ✅ |
| `agent/instructions.md` | Copilot Studio runtime instructions | ✅ |
| `agent/topics/upload.md` | Native attachment workflow | ✅ |

---

## 10. Rollback

If health/readiness or MCP discovery fails, redeploy the immediately previous known-good App Service
package. No data migration or infrastructure rollback is required.

---

## 11. Next Steps

Deployment and Copilot Studio Preview validation are complete. Publishing the Agent to organizational
channels remains a separate user-approved action.
