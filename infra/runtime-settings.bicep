targetScope = 'resourceGroup'

param functionAppName string
param storageAccountName string
param appOrigin string = 'https://dive.miquelmartin.org'
param microsoftClientId string
param ownerTenantId string
param ownerObjectId string
@secure()
param microsoftClientSecret string
@secure()
param sessionSecret string

resource app 'Microsoft.Web/sites@2024-04-01' existing = {
  name: functionAppName
}

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: '${functionAppName}-identity'
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: storageAccountName
}

resource settings 'Microsoft.Web/sites/config@2024-04-01' = {
  parent: app
  name: 'appsettings'
  properties: {
    AzureWebJobsStorage__accountName: storage.name
    AzureWebJobsStorage__credential: 'managedidentity'
    AzureWebJobsStorage__clientId: identity.properties.clientId
    AZURE_CLIENT_ID: identity.properties.clientId
    LIBRARY_STORAGE_URL: storage.properties.primaryEndpoints.blob
    APP_ORIGIN: appOrigin
    MICROSOFT_CLIENT_ID: microsoftClientId
    MICROSOFT_CLIENT_SECRET: microsoftClientSecret
    SESSION_SECRET: sessionSecret
    OWNER_TENANT_ID: ownerTenantId
    OWNER_OBJECT_ID: ownerObjectId
  }
}
