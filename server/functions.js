import { app } from "@azure/functions";
import { DefaultAzureCredential, ManagedIdentityCredential } from "@azure/identity";
import { BlobServiceClient } from "@azure/storage-blob";
import { fileURLToPath } from "node:url";
import { createApi } from "./api.js";
import { MicrosoftAuth } from "./auth.js";
import { HttpError } from "./library.js";
import { BlobStore } from "./storage.js";
import { serveStatic } from "./static.js";

let services;

function configure(log) {
  const { APP_ORIGIN, MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, SESSION_SECRET,
    OWNER_TENANT_ID, OWNER_OBJECT_ID, LIBRARY_STORAGE_URL } = process.env;
  const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!guid.test(OWNER_TENANT_ID) || !guid.test(OWNER_OBJECT_ID) || !LIBRARY_STORAGE_URL ||
      !/^https:\/\/[a-z0-9]+\.blob\.core\.windows\.net\/?$/.test(LIBRARY_STORAGE_URL)) {
    throw new Error("Explicit owner tenant/object IDs and library storage account URL are required");
  }
  const auth = new MicrosoftAuth({
    origin: APP_ORIGIN, clientId: MICROSOFT_CLIENT_ID, clientSecret: MICROSOFT_CLIENT_SECRET, sessionSecret: SESSION_SECRET,
  });
  const credential = process.env.WEBSITE_INSTANCE_ID
    ? new ManagedIdentityCredential({ clientId: process.env.AZURE_CLIENT_ID })
    : new DefaultAzureCredential();
  const store = new BlobStore(new BlobServiceClient(LIBRARY_STORAGE_URL, credential).getContainerClient("libraries"));
  const api = createApi({
    store, auth, origin: APP_ORIGIN,
    ownerId: `${OWNER_TENANT_ID.toLowerCase()}:${OWNER_OBJECT_ID.toLowerCase()}`, log,
  });
  return { auth, api };
}

app.http("diveatlas", {
  authLevel: "anonymous",
  methods: ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  route: "{*path}",
  handler: async (request, context) => {
    const path = new URL(request.url).pathname;
    try {
      if (path === "/api" || path.startsWith("/api/")) {
        services ??= configure((...args) => context.error(...args));
        if (path.startsWith("/api/auth/")) return await services.auth.handle(request);
        return await services.api(request);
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
