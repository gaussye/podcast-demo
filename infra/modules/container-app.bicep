@description('Azure region for the Container App.')
param location string

@description('Deterministic suffix used to build unique resource names.')
param resourceToken string

@description('Common resource tags.')
param tags object

@description('Resource ID of the Container Apps managed environment.')
param containerAppsEnvironmentId string

@description('Resource ID of the user-assigned managed identity to attach to the app.')
param managedIdentityId string

@description('Client ID of the user-assigned managed identity (passed to the app so azure-identity can target it explicitly).')
param managedIdentityClientId string

@description('Blob service endpoint of the storage account.')
param storageAccountUrl string

@description('Table service endpoint of the storage account.')
param storageTableUrl string

@description('Name of the private blob container holding uploaded source documents.')
param documentsContainerName string

@description('Name of the private blob container holding generated audio.')
param audioContainerName string

@description('Name of the table used for job status tracking.')
param jobsTableName string

@description('Azure AI Speech resource region (short name, e.g. eastus2).')
param speechRegion string

@secure()
@description('Azure AI Speech resource key, injected as a Container Apps secret. Only consumed server-side; never returned to end users.')
param speechKeySecretValue string

@description('Entra tenant ID used to validate inbound bearer tokens from the Copilot Studio custom connector.')
param azureTenantId string

@description('Client (application) ID of the Entra App Registration representing this backend API — used as the expected JWT audience. Set post-deployment via `azd env set BACKEND_APP_CLIENT_ID <id>` once the registration exists.')
param backendAppClientId string

// Phase 1 placeholder image. `azd deploy` builds/pushes the real image from
// src/backend-service and updates this Container App's image + wires the ACR
// pull identity — see infra/modules/acr-pull-role.bicep for the Phase 2 RBAC
// grant that makes that pull possible without a circular module dependency.
var placeholderImage = 'mcr.microsoft.com/k8se/quickstart:latest'

resource backendApp 'Microsoft.App/containerApps@2023-05-01' = {
  name: 'ca-backend-${resourceToken}'
  location: location
  tags: union(tags, { 'azd-service-name': 'backend' })
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${managedIdentityId}': {}
    }
  }
  properties: {
    environmentId: containerAppsEnvironmentId
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 8080
        transport: 'auto'
        allowInsecure: false
      }
      secrets: [
        {
          name: 'speech-key'
          value: speechKeySecretValue
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'backend'
          image: placeholderImage
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          env: [
            // AZURE_CLIENT_ID is the standard DefaultAzureCredential env var
            // (used e.g. by the Speech SDK's own credential resolution path
            // if ever enabled); STORAGE_IDENTITY_CLIENT_ID is read directly by
            // app/storage.py to pin ManagedIdentityCredential to this identity.
            { name: 'AZURE_CLIENT_ID', value: managedIdentityClientId }
            { name: 'STORAGE_IDENTITY_CLIENT_ID', value: managedIdentityClientId }
            { name: 'AZURE_TENANT_ID', value: azureTenantId }
            { name: 'BACKEND_APP_CLIENT_ID', value: backendAppClientId }
            { name: 'STORAGE_ACCOUNT_URL', value: storageAccountUrl }
            { name: 'STORAGE_TABLE_URL', value: storageTableUrl }
            { name: 'DOCUMENTS_CONTAINER', value: documentsContainerName }
            { name: 'AUDIO_CONTAINER', value: audioContainerName }
            { name: 'JOBS_TABLE', value: jobsTableName }
            { name: 'SPEECH_REGION', value: speechRegion }
            { name: 'SPEECH_KEY', secretRef: 'speech-key' }
            { name: 'DISABLE_AUTH', value: 'false' }
          ]
          probes: [
            {
              type: 'Liveness'
              httpGet: {
                path: '/healthz'
                port: 8080
              }
              initialDelaySeconds: 5
              periodSeconds: 15
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/ready'
                port: 8080
              }
              initialDelaySeconds: 5
              periodSeconds: 10
            }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 3
        rules: [
          {
            name: 'http-scale'
            http: {
              metadata: {
                concurrentRequests: '20'
              }
            }
          }
        ]
      }
    }
  }
}

output id string = backendApp.id
output name string = backendApp.name
output fqdn string = backendApp.properties.configuration.ingress.fqdn
