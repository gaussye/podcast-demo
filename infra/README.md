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
$RESOURCE_GROUP = "rg-podcast-studio-eastus2"
$LOCATION = "eastus2"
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

# 创建 Node 20 Web App
az webapp create `
  --name $WEB_APP `
  --resource-group $RESOURCE_GROUP `
  --plan $APP_SERVICE_PLAN `
  --runtime "NODE:20-lts"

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

$STORAGE_ACCOUNT_ID = az storage account show `
  --name $STORAGE_ACCOUNT `
  --resource-group $RESOURCE_GROUP `
  --query id -o tsv

# 创建私有容器：documents / audio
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

az webapp config appsettings set `
  --name $WEB_APP `
  --resource-group $RESOURCE_GROUP `
  --settings `
    PORT=8080 `
    STORAGE_ACCOUNT_URL=$STORAGE_ACCOUNT_URL `
    SPEECH_REGION=$LOCATION `
    APPINSIGHTS_CONNECTION_STRING=$APPINSIGHTS_CONNECTION_STRING `
    WORKFLOW_TRIGGER_URL="@Microsoft.KeyVault(VaultName=$KEY_VAULT;SecretName=workflow-trigger-url)" `
    WORKFLOW_SHARED_SECRET="@Microsoft.KeyVault(VaultName=$KEY_VAULT;SecretName=workflow-shared-secret)" `
    SPEECH_KEY="@Microsoft.KeyVault(VaultName=$KEY_VAULT;SecretName=speech-key)"
```

## 10. 后续部署

资源准备完后，再人工选择部署方式，例如：

- `az webapp deploy`
- GitHub Actions / Azure DevOps

本仓库代码默认本地 / CI 运行时会自动退回到：

- mock workflow
- mock speech synthesizer
- local disk blob store
- file-backed JobStore

因此**不要**在未获批准时运行任何会创建 Azure 资源的命令。
