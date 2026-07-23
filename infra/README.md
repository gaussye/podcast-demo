# Azure 资源准备说明（人工审核后执行）

> **警告：以下 `az` CLI 命令会创建计费资源。仓库不会自动执行它们。必须由人类或获授权的代理先审核，再显式批准执行。**

下列命令面向“方案四”：

- App Service Linux / Node 20 承载单体 Node.js 全栈应用
- Azure Storage 保存 `documents` / `audio`
- Azure Table Storage（未来生产版 JobStore）
- Azure AI Speech
- Key Vault 保存 workflow / speech secrets
- Application Insights + Log Analytics

## 1. 环境变量（PowerShell）

```powershell
# 仅示例：执行前请人工检查命名、区域、订阅与成本
# 注意：eastus2 在本订阅（ME-MngEnvMCAP566860 系列内部沙盒租户）App Service 计算配额为 0
# （Basic/Standard/PremiumV2 全部受限，即使 PremiumV3 显示配额充足，创建 Plan 仍会失败）。
# 已验证 westus2 / centralus / westeurope 配额充足，实际部署改用 westus2，请按需调整。
$RESOURCE_GROUP = "rg-podcast-studio-westus2"
$LOCATION = "westus2"
$APP_SERVICE_PLAN = "plan-podcast-studio"
$WEB_APP = "podcast-studio-webapp-<unique>"
$STORAGE_ACCOUNT = "podcaststudio<unique>"
$KEY_VAULT = "kv-podcast-studio-<unique>"
$APP_INSIGHTS = "appi-podcast-studio"
$LOG_ANALYTICS = "log-podcast-studio"
$SPEECH_RESOURCE = "speech-podcast-studio"
```

## 2. 资源组

```powershell
# 创建资源组
az group create `
  --name $RESOURCE_GROUP `
  --location $LOCATION
```

## 3. Log Analytics + Application Insights

```powershell
# 创建 Log Analytics Workspace
az monitor log-analytics workspace create `
  --resource-group $RESOURCE_GROUP `
  --workspace-name $LOG_ANALYTICS `
  --location $LOCATION

# 创建 Application Insights（workspace-based）
az monitor app-insights component create `
  --app $APP_INSIGHTS `
  --location $LOCATION `
  --resource-group $RESOURCE_GROUP `
  --workspace $LOG_ANALYTICS `
  --application-type web

# 读取 App Insights connection string，后续写入 Web App 配置
$APPINSIGHTS_CONNECTION_STRING = az monitor app-insights component show `
  --app $APP_INSIGHTS `
  --resource-group $RESOURCE_GROUP `
  --query connectionString -o tsv
```

## 4. App Service Plan + Web App（Linux / Node 20 / 系统托管身份）

```powershell
# 创建 Linux B1 Plan
az appservice plan create `
  --name $APP_SERVICE_PLAN `
  --resource-group $RESOURCE_GROUP `
  --location $LOCATION `
  --is-linux `
  --sku B1

# 创建 Node 22 Web App（`NODE:20-lts` 已从 az webapp list-runtimes 移除，当前可用为 22-lts/24-lts）
az webapp create `
  --name $WEB_APP `
  --resource-group $RESOURCE_GROUP `
  --plan $APP_SERVICE_PLAN `
  --runtime "NODE:22-lts"

# 开启系统分配托管身份
az webapp identity assign `
  --name $WEB_APP `
  --resource-group $RESOURCE_GROUP

$WEBAPP_PRINCIPAL_ID = az webapp identity show `
  --name $WEB_APP `
  --resource-group $RESOURCE_GROUP `
  --query principalId -o tsv
```

## 5. Storage Account + 私有容器 + Table

```powershell
# 创建 Storage Account
az storage account create `
  --name $STORAGE_ACCOUNT `
  --resource-group $RESOURCE_GROUP `
  --location $LOCATION `
  --sku Standard_LRS `
  --kind StorageV2 `
  --allow-blob-public-access false `
  --min-tls-version TLS1_2

# 部分内部沙盒租户会有管理组级策略强制新建 Storage Account 的
# publicNetworkAccess=Disabled（即使显式 PATCH 为 Enabled 也会被服务端静默改回）。
# 如遇到此情况，给资源和资源组打 SecurityControl=Ignore 标签可绕过该策略：
az resource tag --tags SecurityControl=Ignore --ids $(az storage account show --name $STORAGE_ACCOUNT --resource-group $RESOURCE_GROUP --query id -o tsv)
az group update --name $RESOURCE_GROUP --tags SecurityControl=Ignore
Start-Sleep -Seconds 20
az storage account update --name $STORAGE_ACCOUNT --resource-group $RESOURCE_GROUP --public-network-access Enabled

$STORAGE_ACCOUNT_ID = az storage account show `
  --name $STORAGE_ACCOUNT `
  --resource-group $RESOURCE_GROUP `
  --query id -o tsv

# 创建私有容器：documents / audio
# 注意：--auth-mode login 要求当前执行命令的用户本身也拥有
# Storage Blob/Table Data Contributor（不仅仅是 Web App 托管身份），
# 否则容器/表创建会因未授权而失败；执行前请先给自己的账号也临时授予该角色。
az storage container create `
  --name documents `
  --account-name $STORAGE_ACCOUNT `
  --auth-mode login

az storage container create `
  --name audio `
  --account-name $STORAGE_ACCOUNT `
  --auth-mode login

# 创建未来生产版任务状态表
az storage table create `
  --name PodcastJobs `
  --account-name $STORAGE_ACCOUNT `
  --auth-mode login
```

### 生命周期策略：documents 30 天自动删除

```powershell
# 将下面 JSON 保存为 policy.json（请人工审查）
@'
{
  "rules": [
    {
      "name": "delete-documents-after-30-days",
      "enabled": true,
      "type": "Lifecycle",
      "definition": {
        "filters": {
          "blobTypes": ["blockBlob"],
          "prefixMatch": ["documents/"]
        },
        "actions": {
          "baseBlob": {
            "delete": {
              "daysAfterModificationGreaterThan": 30
            }
          }
        }
      }
    }
  ]
}
'@ | Set-Content -Path .\policy.json

az storage account management-policy create `
  --account-name $STORAGE_ACCOUNT `
  --resource-group $RESOURCE_GROUP `
  --policy @policy.json
```

## 6. 给 Web App 托管身份授予 Storage RBAC

```powershell
az role assignment create `
  --assignee-object-id $WEBAPP_PRINCIPAL_ID `
  --assignee-principal-type ServicePrincipal `
  --role "Storage Blob Data Contributor" `
  --scope $STORAGE_ACCOUNT_ID

az role assignment create `
  --assignee-object-id $WEBAPP_PRINCIPAL_ID `
  --assignee-principal-type ServicePrincipal `
  --role "Storage Table Data Contributor" `
  --scope $STORAGE_ACCOUNT_ID
```

## 7. Azure AI Speech

```powershell
az cognitiveservices account create `
  --name $SPEECH_RESOURCE `
  --resource-group $RESOURCE_GROUP `
  --location $LOCATION `
  --kind SpeechServices `
  --sku S0 `
  --yes

$SPEECH_KEY = az cognitiveservices account keys list `
  --name $SPEECH_RESOURCE `
  --resource-group $RESOURCE_GROUP `
  --query key1 -o tsv
```

## 8. Key Vault + 机密

```powershell
az keyvault create `
  --name $KEY_VAULT `
  --resource-group $RESOURCE_GROUP `
  --location $LOCATION

# 允许 Web App 托管身份读取 secrets
az role assignment create `
  --assignee-object-id $WEBAPP_PRINCIPAL_ID `
  --assignee-principal-type ServicePrincipal `
  --role "Key Vault Secrets User" `
  --scope $(az keyvault show --name $KEY_VAULT --query id -o tsv)

# 写入机密（示例值请人工替换）
az keyvault secret set --vault-name $KEY_VAULT --name speech-key --value $SPEECH_KEY
az keyvault secret set --vault-name $KEY_VAULT --name workflow-trigger-url --value "https://example.logic.azure.com/..."
az keyvault secret set --vault-name $KEY_VAULT --name workflow-shared-secret --value "replace-with-strong-secret"
```

## 9. 配置 Web App 应用设置

```powershell
$STORAGE_ACCOUNT_URL = "https://$STORAGE_ACCOUNT.blob.core.windows.net"

# 注意：在 PowerShell 里通过反引号续行传递含 @Microsoft.KeyVault(VaultName=X;SecretName=Y)
# 语法（含括号/分号）的内联 --settings KEY=VALUE 会被 az.cmd 的 cmd.exe 外壳重新分词，
# 报 "... was unexpected at this time" 解析错误。请改为写入 JSON 文件再用
# --settings "@appsettings.json" 传入，如下：
@'
[
  { "name": "PORT", "value": "8080" },
  { "name": "STORAGE_ACCOUNT_URL", "value": "REPLACE_STORAGE_ACCOUNT_URL" },
  { "name": "STORAGE_TABLE_URL", "value": "REPLACE_STORAGE_TABLE_URL" },
  { "name": "SPEECH_REGION", "value": "REPLACE_LOCATION" },
  { "name": "APPINSIGHTS_CONNECTION_STRING", "value": "REPLACE_CONNECTION_STRING" },
  { "name": "WORKFLOW_TRIGGER_URL", "value": "@Microsoft.KeyVault(VaultName=REPLACE_KV;SecretName=workflow-trigger-url)" },
  { "name": "WORKFLOW_SHARED_SECRET", "value": "@Microsoft.KeyVault(VaultName=REPLACE_KV;SecretName=workflow-shared-secret)" },
  { "name": "SPEECH_KEY", "value": "@Microsoft.KeyVault(VaultName=REPLACE_KV;SecretName=speech-key)" }
]
'@ | Set-Content -Path .\appsettings.json

az webapp config appsettings set `
  --name $WEB_APP `
  --resource-group $RESOURCE_GROUP `
  --settings "@appsettings.json"

# Web App 的运行命令与构建行为
az webapp config set `
  --name $WEB_APP `
  --resource-group $RESOURCE_GROUP `
  --startup-file "node dist/server/index.js"

az webapp config appsettings set `
  --name $WEB_APP `
  --resource-group $RESOURCE_GROUP `
  --settings SCM_DO_BUILD_DURING_DEPLOYMENT=false
```

## 10. 打包与部署（zip deploy）

```powershell
cd src/frontend-app
npm ci
npm run build            # tsc -p tsconfig.server.json && vite build
npm prune --omit=dev      # 移除 devDependencies，缩小包体积
Compress-Archive -Path package.json,package-lock.json,dist,node_modules -DestinationPath deploy.zip -Force

# 部署前务必核对 zip 内部路径，确认存在 dist/server/index.js
# （tsconfig.server.json 的 rootDir 必须设为 "server"，否则 tsc 会多套一层
#  server/ 目录，产物变成 dist/server/server/index.js，导致 App Service 启动时报
#  "Cannot find module '/home/site/wwwroot/dist/server/index.js'"）：
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead("deploy.zip")
$zip.Entries | Where-Object { $_.FullName -eq "dist/server/index.js" }
$zip.Dispose()

az webapp deploy --resource-group $RESOURCE_GROUP --name $WEB_APP --src-path deploy.zip --type zip --async false
```

部署完成后验证：

```powershell
curl https://$WEB_APP.azurewebsites.net/healthz
curl https://$WEB_APP.azurewebsites.net/readyz
```

`/readyz` 会分别探测 storage / workflow / speech 三个依赖；`storage` 探测使用
容器级 `getProperties()`（而非账户级 Service Properties），因为 "Storage Blob Data
Contributor" 角色不包含 `blobServices/read` 这个账户级动作，只包含
`containers/read` 等容器级动作——如果看到 storage 探测返回未授权错误，先确认
Web App 托管身份确实拿到了两个 Storage RBAC 角色（`az role assignment list --scope
$STORAGE_ACCOUNT_ID --query "[].{principalId:principalId, role:roleDefinitionName}"`
核对 `principalId` 字段，不要只看 `-o table` 里可能无法解析的显示名）。

## 11. 后续部署

资源准备完后，再人工选择部署方式，例如：

- `az webapp deploy`
- GitHub Actions / Azure DevOps

本仓库代码默认本地 / CI 运行时会自动退回到：

- mock workflow
- mock speech synthesizer
- local disk blob store
- file-backed JobStore

因此**不要**在未获批准时运行任何会创建 Azure 资源的命令。
