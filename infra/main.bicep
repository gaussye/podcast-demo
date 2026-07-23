targetScope = 'subscription'

@minLength(1)
@maxLength(64)
@description('Name of the azd environment (used to derive resource names).')
param environmentName string

@minLength(1)
@description('Primary Azure region for all resources.')
param location string = 'eastus2'

@description('Object ID of an operator to grant local dev / break-glass data-plane access. Leave empty to skip.')
param principalId string = ''

// A short, deterministic suffix so resource names are unique per environment
// without relying on manual input.
var resourceToken = toLower(uniqueString(subscription().id, environmentName, location))
var tags = {
  'azd-env-name': environmentName
  project: 'podcast-studio-backend'
}

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-${environmentName}'
  location: location
  tags: tags
}

module monitoring './modules/monitoring.bicep' = {
  name: 'monitoring'
  scope: rg
  params: {
    location: location
    resourceToken: resourceToken
    tags: tags
  }
}

module identity './modules/identity.bicep' = {
  name: 'identity'
  scope: rg
  params: {
    location: location
    resourceToken: resourceToken
    tags: tags
  }
}

module containerRegistry './modules/container-registry.bicep' = {
  name: 'containerRegistry'
  scope: rg
  params: {
    location: location
    resourceToken: resourceToken
    tags: tags
  }
}

module storage './modules/storage.bicep' = {
  name: 'storage'
  scope: rg
  params: {
    location: location
    resourceToken: resourceToken
    tags: tags
    managedIdentityPrincipalId: identity.outputs.principalId
    operatorPrincipalId: principalId
  }
}

module speech './modules/speech.bicep' = {
  name: 'speech'
  scope: rg
  params: {
    location: location
    resourceToken: resourceToken
    tags: tags
  }
}

module containerAppsEnvironment './modules/container-apps-environment.bicep' = {
  name: 'containerAppsEnvironment'
  scope: rg
  params: {
    location: location
    resourceToken: resourceToken
    tags: tags
    logAnalyticsCustomerId: monitoring.outputs.logAnalyticsCustomerId
    logAnalyticsSharedKey: monitoring.outputs.logAnalyticsSharedKey
  }
}

// Phase 1: Container App deployed with a placeholder public image and the
// user-assigned managed identity attached. `azd deploy` links the ACR
// identity and swaps in the real image after the first build/push — see
// modules/container-app.bicep for details. No `registries` block is set
// here, avoiding a circular dependency between the app and the AcrPull role
// assignment (see modules/acr-pull-role.bicep, deployed as Phase 2 below).
module backendApp './modules/container-app.bicep' = {
  name: 'backendApp'
  scope: rg
  params: {
    location: location
    resourceToken: resourceToken
    tags: tags
    containerAppsEnvironmentId: containerAppsEnvironment.outputs.id
    managedIdentityId: identity.outputs.id
    managedIdentityClientId: identity.outputs.clientId
    storageAccountUrl: storage.outputs.blobEndpoint
    storageTableUrl: storage.outputs.tableEndpoint
    documentsContainerName: storage.outputs.documentsContainerName
    audioContainerName: storage.outputs.audioContainerName
    jobsTableName: storage.outputs.jobsTableName
    speechRegion: location
    speechKeySecretValue: speech.outputs.key
    azureTenantId: subscription().tenantId
    // Populated post-deployment once the Entra App Registration for the
    // Copilot Studio custom connector exists (manual step — see
    // .azure/deployment-plan.md and agent/README.md). Left blank here so the
    // service starts in "auth not yet wired up" state rather than failing to
    // provision; update via `azd env set BACKEND_APP_CLIENT_ID <id>` + redeploy.
    backendAppClientId: ''
  }
}

// Phase 2: AcrPull role assignment as an independent module so neither the
// registry module nor the container app module depends on it directly.
module acrPullRole './modules/acr-pull-role.bicep' = {
  name: 'acrPullRole'
  scope: rg
  params: {
    acrName: containerRegistry.outputs.name
    principalId: identity.outputs.principalId
  }
}

output AZURE_RESOURCE_GROUP string = rg.name
output AZURE_CONTAINER_REGISTRY_ENDPOINT string = containerRegistry.outputs.loginServer
output AZURE_CONTAINER_REGISTRY_NAME string = containerRegistry.outputs.name
output BACKEND_CONTAINER_APP_NAME string = backendApp.outputs.name
output BACKEND_CONTAINER_APP_FQDN string = backendApp.outputs.fqdn
output AZURE_STORAGE_ACCOUNT_NAME string = storage.outputs.accountName
output AZURE_SPEECH_ENDPOINT string = speech.outputs.endpoint
output SERVICE_BACKEND_IDENTITY_PRINCIPAL_ID string = identity.outputs.principalId
