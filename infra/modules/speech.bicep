@description('Azure region for the Speech resource.')
param location string

@description('Deterministic suffix used to build unique resource names.')
param resourceToken string

@description('Common resource tags.')
param tags object

resource speechAccount 'Microsoft.CognitiveServices/accounts@2023-05-01' = {
  name: 'spch-${resourceToken}'
  location: location
  tags: tags
  kind: 'SpeechServices'
  sku: {
    name: 'S0'
  }
  properties: {
    customSubDomainName: 'spch-${resourceToken}'
    publicNetworkAccess: 'Enabled'
  }
}

output id string = speechAccount.id
output endpoint string = speechAccount.properties.endpoint
// Speech's SDK/REST auth model is resource-key or token-exchange-from-key —
// there is no managed-identity code path for the Speech SDK today (see
// .azure/deployment-plan.md, open question #1). The key is only ever
// consumed server-side by app/speech.py and is injected as a Container Apps
// *secret* (encrypted at rest, never returned by the Container Apps API to
// unauthenticated callers, never sent to the browser/user) — it is not
// exposed to end users or to Copilot Studio.
#disable-next-line outputs-should-not-contain-secrets
output key string = speechAccount.listKeys().key1
