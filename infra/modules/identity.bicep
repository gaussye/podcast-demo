@description('Azure region for the managed identity.')
param location string

@description('Deterministic suffix used to build unique resource names.')
param resourceToken string

@description('Common resource tags.')
param tags object

// User-assigned so the same identity can be referenced by both the
// Container App (for RBAC-based data access + ACR pull) and, if introduced
// later, any companion job/automation without re-provisioning per resource.
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-backend-${resourceToken}'
  location: location
  tags: tags
}

output id string = identity.id
output principalId string = identity.properties.principalId
output clientId string = identity.properties.clientId
