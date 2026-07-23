@description('Azure region for the registry.')
param location string

@description('Deterministic suffix used to build unique resource names.')
param resourceToken string

@description('Common resource tags.')
param tags object

// ACR names must be alphanumeric only (5-50 chars) — strip hyphens from the token.
var acrName = replace('acr${resourceToken}', '-', '')

resource containerRegistry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: acrName
  location: location
  tags: tags
  sku: {
    name: 'Basic'
  }
  properties: {
    adminUserEnabled: false
  }
}

output id string = containerRegistry.id
output name string = containerRegistry.name
output loginServer string = containerRegistry.properties.loginServer
