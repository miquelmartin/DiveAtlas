import { app } from "@azure/functions";
import { DefaultAzureCredential, ManagedIdentityCredential } from "@azure/identity";
import { BlobServiceClient } from "@azure/storage-blob";
import { fileURLToPath } from "node:url";
import { createApi } from "./api.js";
import { MicrosoftAuth } from "./auth.js";
import { HttpError } from "./library.js";
import { BlobStore } from "./storage.js";
import { containerName } from "./sst-snapshot.js";
import { refreshSnapshot } from "./sst-refresh.js";
import { serveStatic } from "./static.js";

let auth;
let api;
let access;
let store;
const loadStore = () => store ??= configureStore();

function configureAuth() {
  const { APP_ORIGIN, MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, SESSION_SECRET } = process.env;
  return new MicrosoftAuth({
    origin: APP_ORIGIN, clientId: MICROSOFT_CLIENT_ID, clientSecret: MICROSOFT_CLIENT_SECRET, sessionSecret: SESSION_SECRET, loadStore,
  });
}

function configureStore() {
  const { LIBRARY_STORAGE_URL } = process.env;
  if (!/^https:\/\/[a-z0-9]+\.blob\.core\.windows\.net\/?$/.test(LIBRARY_STORAGE_URL)) {
    throw new Error("A library storage account URL is required");
  }
  const credential = process.env.WEBSITE_INSTANCE_ID
    ? new ManagedIdentityCredential({ clientId: process.env.AZURE_CLIENT_ID })
    : new DefaultAzureCredential();
  const service = new BlobServiceClient(LIBRARY_STORAGE_URL, credential);
  const library = new BlobStore(service.getContainerClient("libraries"), service);
  library.sst = new BlobStore(service.getContainerClient(containerName), service);
  return library;
}

app.timer("refreshSST", {
  schedule: "0 15 5,17 * * *",
  handler: async (_,context) => {
    const result = await refreshSnapshot(loadStore().sst);
    context.log("SST archive",result);
  },
});

function configureAccess() {
  const { OWNER_TENANT_ID, OWNER_OBJECT_ID } = process.env;
  const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!guid.test(OWNER_TENANT_ID) || !guid.test(OWNER_OBJECT_ID)) throw new Error("Explicit owner tenant/object IDs are required");
  return { store: loadStore(), ownerId: `${OWNER_TENANT_ID.toLowerCase()}:${OWNER_OBJECT_ID.toLowerCase()}` };
}

app.http("diveatlas", {
  authLevel: "anonymous",
  methods: ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  route: "{*path}",
  handler: async (request, context) => {
    const path = new URL(request.url).pathname;
    try {
      if (path === "/api" || path.startsWith("/api/")) {
        auth ??= configureAuth();
        if (path.startsWith("/api/auth/")) return await auth.handle(request);
        api ??= createApi({ auth, origin: process.env.APP_ORIGIN, loadAccess: () => access ??= configureAccess() });
        return await api(request);
      }
      return await serveStatic(request, fileURLToPath(new URL("../public/", import.meta.url)));
    } catch (error) {
      const known = error instanceof HttpError;
      if (!known) context.error("DiveAtlas request failed", { name: error.name, code: error.code });
      return {
        status: known ? error.status : 503,
        headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
        jsonBody: {
          error: {
            code: known ? error.code : "service_unavailable",
            message: known ? error.message : "The service is not configured or is temporarily unavailable",
          },
        },
      };
    }
  },
});
