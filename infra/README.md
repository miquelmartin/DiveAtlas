# Azure Functions operations

DiveAtlas serves its static shell and private API from one Linux Azure Functions
Flex Consumption app (FC1, Node 24, 2048 MiB, zero always-ready instances).
The only persistent service is a Standard LRS StorageV2 account. All containers
are private, shared-key authentication is disabled, and the Function's
user-assigned managed identity has blob data access. No DNS records, hostname
bindings, certificates, app registrations or GitHub permissions are changed by
the template.

## Provision hosting

Sign in to the intended personal Azure account. Never rely on the current CLI
default subscription. Confirm the subscription and region with the owner before
running:

```powershell
az group create --subscription <subscription-id> --name DiveAtlas --location uksouth
az deployment group create --subscription <subscription-id> --resource-group DiveAtlas --template-file infra\main.bicep --name hosting
```

The deployment returns the **actual** `defaultHostName` and
`customDomainVerificationId`. For a subdomain such as `dive.miquelmartin.org`,
the domain owner manually adds a `CNAME` named `dive` targeting that hostname
and a `TXT` named `asuid.dive` containing that verification ID. Do not copy
Elsewhere's values or guess an `azurewebsites.net` hostname. Custom-hostname
binding and the site-scoped managed certificate are a separate operation after
DNS resolves correctly; they are not prerequisites for creating the app.

Reapplying the hosting template manages the base app settings. Configure the
identity secrets **after** infrastructure deployment and before code deployment;
do not rerun it over a configured production app without preserving/reapplying
the additional settings.

`runtime-settings.bicep` reapplies the complete runtime settings after hosting
deployment, using secure parameters for the client credential and session key.
Pass those values from an approved secret store or in-memory shell variables;
never write real parameter files into the repository or paste credentials into
chat, workflow logs, or command output.

### Enable HTTP/2 on an existing app

The hosting template enables HTTP/2 for browser-to-Azure HTTPS connections.
Code deployment does not apply the template. At an approved release, apply
only this setting to an existing app rather than redeploying its base settings:

```powershell
az functionapp config set --subscription <subscription-id> --resource-group DiveAtlas --name <function-app-name> --http20-enabled true --output none
```

Verify the **custom domain** with an HTTP/2-capable client (`curl --version`
must list `HTTP2`). The following should print `2 200`; `1.1 200` means the
request succeeded but HTTP/2 was not negotiated on that path.

```sh
curl --http2 --silent --show-error --output /dev/null --write-out '%{http_version} %{http_code}\n' https://dive.miquelmartin.org/
```

## Identity and required settings

Create a dedicated Microsoft Entra **Web** application registration with
`AzureADandPersonalMicrosoftAccount` supported accounts. Register exactly
`https://dive.miquelmartin.org/api/auth/callback` as its Web redirect URI.
The server uses authorization code + PKCE, `openid profile`, tenant-specific
issuer and ID-token audience verification, and nonce. A 10-minute signed
HttpOnly/Secure/SameSite=Lax cookie binds the OAuth state, PKCE verifier,
nonce and remember choice. The application session is separate from Microsoft
SSO. No Microsoft password, ID token, access token or refresh token is retained.

Add these Function app settings using the Azure portal or another approved
secret-management path:

| Setting | Value |
| --- | --- |
| `APP_ORIGIN` | Exact HTTPS origin, normally `https://dive.miquelmartin.org` |
| `MICROSOFT_CLIENT_ID` | Dedicated app registration's application/client ID |
| `MICROSOFT_CLIENT_SECRET` | Web app credential; use a Key Vault reference if available |
| `SESSION_SECRET` | At least 32 cryptographically random bytes encoded as base64url |
| `OWNER_TENANT_ID` | Owner's explicitly verified Microsoft tenant ID |
| `OWNER_OBJECT_ID` | Owner's explicitly verified object ID in that tenant |

The template supplies `LIBRARY_STORAGE_URL`, `AZURE_CLIENT_ID`, and the
identity-based `AzureWebJobsStorage__*` settings. Never commit credentials or
put real settings in `local.settings.json` under version control. Missing owner
or identity configuration fails closed for access-dependent endpoints. Session discovery reports an absent cookie as anonymous; a verified caller whose access cannot be checked gets `access_unavailable` and can still sign out. Neither state grants library access. First login, email address,
display name, CLI account and token-supplied roles never establish ownership.
Only the configured verified tenant/object pair is the owner.

To establish those IDs independently, deploy the code and configure only
`APP_ORIGIN`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, and `SESSION_SECRET`
alongside the template-provided storage settings and permissions. Leave **both**
owner settings absent. Once custom HTTPS is active,
open `https://dive.miquelmartin.org/api/auth/identity` in a private browser
window and select the intended Microsoft account. Its no-store response shows
the verified `tenantId` and `objectId` for that sign-in. This endpoint neither
consults nor modifies the admission registry, and no library/admin API is
available until both owner settings are explicitly configured. Confirm the
displayed pair with the owner before setting it; never send cookies, codes,
tokens or credentials. A fresh private window avoids reusing a different
account's existing app session.

The `__Host-diveatlas` cookie is an opaque random handle (Secure, HttpOnly,
SameSite=Lax, Path=/). It has a 365-day Max-Age by default; opting out omits
Max-Age/Expires. Only a verified callback creates a private session blob with
the verified account, CSRF token and absolute deadline (365 days or eight
hours). Each use reads that record; no visit extends it, and an unreadable
session store cannot authenticate a caller. The blob name uses HMAC-SHA-256
with `SESSION_SECRET`, not the cookie value. Online logout deletes the record
before expiring the cookie; a new successful sign-in on that browser retires
its previous handle. Other browsers are unaffected. Rotate `SESSION_SECRET`
to invalidate all handles and pending flows. Rotate Microsoft app credentials
before expiry. Do not log tokens, cookies, secrets or dive contents.

**Rollout:** No new secret, service, container, or role is needed. The existing
managed identity must be able to create, read and delete session blobs in
`libraries`, including for owner-ID bootstrap. Existing eight-hour JWTs are
not accepted after deployment: users sign in once and choose their duration.
OAuth flows started before rollout get only a short session. For an existing
storage account, merge the two prefix-scoped lifecycle rules from `main.bicep`
into its lifecycle policy (preserve any other rules). They delete unmodified
block blobs under `libraries/sessions/remembered/` after 365 days and
`libraries/sessions/short/` after one day. Code deployment alone does not
install the rules. Cleanup can lag; authentication stops at the stored deadline
regardless of cleanup. Do not restore deleted session blobs from backups.

## Optional Field Atlas imagery

Field Atlas uses the public [World Imagery service](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9) directly, without a key or deployment setting. **Keyless access does not grant a licence.** Before rollout, confirm the applicable entitlement: [Esri's terms summary](https://www.esri.com/content/dam/arcgisonline/docs/tou_summary.pdf) requires use with Esri software or an ArcGIS Online subscription and attribution to Esri and its data providers. Do not assume personal use is exempt.

After opt-in, the browser reads MapServer `copyrightText` for [interactive attribution](https://developers.arcgis.com/documentation/esri-and-data-attribution/interactive-maps/) before requesting visible tiles. **Settings → About → Map data** shows this notice while imagery is active. Opening About does not request imagery or metadata. No proxy, bulk download, offline storage or alternate endpoint. If attribution or imagery is unavailable, the chart remains usable.

Camera zoom 22 corresponds to Esri level 23 (256 px tiles). Above level 12 the browser checks MapServer `tilemap` coverage in shared blocks, then requests the finest available tile for each visible area. Neighbouring tiles reuse the same parent image when magnified. Coverage and images are held in memory only while Satellite is active. The scale reports the served tile spacing at the centre, not the resolution of the original acquisition.

## Weekly surface temperature

No registration, extra resource, scheduled job or backfill is required. Package the app normally (including `jsfive` and the checked-in NOAA normals). Functions need outbound HTTPS to `www.ncei.noaa.gov`, `noaa-cdr-sea-surface-temp-optimum-interpolation-pds.s3.amazonaws.com` and `upwell.pfeg.noaa.gov`, plus the existing conditional reads/writes to `libraries`. The decoder and its notices are installed by `npm ci --omit=dev`.

On a miss `server/sst-worker.js` builds exactly the requested week. It reads packaged daily normals or downloads seven OISST files (~11 MB, three at a time), validates the date and grid, then emits 85 gzip tiles in one shared JSON blob (~0.45 MB Typical, ~0.69 MB analysis). No source NetCDF is retained. An ordinary cold build costs one cache read and two writes, plus NOAA traffic and Functions execution; 100 distinct analysis weeks use roughly 69 MB of stored results. Actual charges depend on the account's rates and traffic. Two concurrent builds and two separate annual cell queries per Node process are allowed. Conditional blob claims coalesce concurrent misses across instances. A point miss fetches ~16 KB from NOAA, not 52 world grids. Cold point requests may take minutes (165 s upstream timeout, below Azure's 230 s HTTP limit).

History restores cached annual series first, then requests all remaining years at that single cell two at a time. For 46 cold years allow roughly 0.75 MB upstream and 17 KB of JSON payloads to the browser, plus headers; the first load may take several minutes. Closed years use NOAA epoch coordinates. A failed range may split once into two sequential halves under the same 165 s deadline. Permission denials, rate limits and explicit backoff responses are not retried. HTTP status, timeout, network, invalid data and cooldown errors have distinct codes without exposing upstream response text.

Entries under `libraries/public-chart/sst/v2/` refresh on demand: six hours for preliminary weeks, one day for recent point series, one year for older or final results. Failed loads back off for 15 seconds. For a targeted prewarm or rebuild request the affected Monday's z0 tile through the authenticated API; invalidate the affected cached blob and restart warm workers first if forcing a rebuild. Change the API/cache version on incompatible format or algorithm changes and bump the service worker. To reclaim disused blobs, optionally merge a block-blob lifecycle rule for **only** `libraries/public-chart/sst/v2/` (e.g. 365 days after modification); expiry is enforced independently of cleanup. Never apply chart retention to library snapshots or originals.

## Frontend API contract

All API responses are `Cache-Control: no-store`; no CORS origins are enabled.
Every cookie-authenticated mutation requires an exact matching `Origin` and
`X-CSRF-Token` obtained from the session endpoint.

| Endpoint | Contract |
| --- | --- |
| `GET /api/auth/login` | Display the remember/shared-device choice (also used by direct links and map sign-in) |
| `POST /api/auth/login` or `POST /api/auth/identity` | Same-origin HTML form; checked `remember=1` or unchecked/empty. Redirect to Microsoft's account picker; fixed callback, no arbitrary return URL |
| `GET /api/auth/identity` | Show only the verified caller's tenant/object IDs after Microsoft sign-in; assigns no role |
| `POST /api/auth/logout` | Revoke this browser's session and clear its cookie; `{status:"unauthenticated"}` |
| `GET /api/session` | `{status,user,csrfToken}`; status is `unauthenticated`, `access_unavailable`, `uninvited`, `approved`, `owner` or `denied`; user is `null` or `{id,name}` |
| `POST /api/access/redeem` | `{token}`; consume one owner-issued, seven-day invitation and return `{status:"approved"}` |
| `GET /api/admin/access` | Owner only: `{users,invitations}`; invitation secrets are never returned |
| `POST /api/admin/invitations` | Owner only, `{}`; return `{token,expiresAt}` once |
| `POST /api/admin/access` | Owner only, `{userId,status:"denied"}`; revoke an admitted user |
| `GET /api/library` | Approved/owner only: `{backup,revision}` and `ETag` |
| `GET /api/sst/v2/{mode}/{YYYY-MM-DD}/{z}/{x}/{y}` | Approved/owner only. `typical` or `year`, Monday UTC. Equal-angle 180×90 gzip int16 LE, tenths °C, −9999 missing. 2^z tiles per side, 0–3; origin 0° E, 90° S. `X-SST-Status` and `X-SST-Expires` (Unix ms). |
| `GET /api/sst/v2/history/{year}/{column}/{row}` | Approved/owner only. Native zero-based cell (1440×720); `{firstMonday,temperatures}` with one °C value or null per calendar week. `X-SST-Expires` (Unix ms) bounds local reuse. |
| `PUT /api/library` | Approved/owner only: `{backup}`, exact prior `If-Match`; return `{revision}` and `ETag` |
| `PATCH /api/library/mappings` | Approved/owner only: `{upsert,remove}` (mapping rows and keys), exact prior `If-Match` and `X-DiveAtlas-Account`; return `{revision}` and `ETag`. The server still reads and conditionally replaces the snapshot blob. |
| `POST /api/sources/begin` | Approved/owner only, `If-Match`; ensure a private original-file container and return the revision to use for this batch |
| `PUT /api/sources` | Approved/owner only, `If-Match`, percent-encoded `X-Source-Name`, `application/octet-stream`; retain bytes and return their server-computed SHA-256 |
| `POST /api/sources/result` | Approved/owner only, `If-Match`, `{sourceHash,filename,status,importVersion}`; update processing metadata on an existing original |
| `POST /api/sources/stops` | Read-only recovery for approved/owner accounts. Requires CSRF, `X-DiveAtlas-Account`, `If-Match` and `{hashes}` (up to eight SHA-256 source hashes). Returns only profile fingerprints and sparse mandatory stop depths from that account's active archive. |

There is **no** self-service signup, request-access endpoint or approval queue.
Microsoft sign-in alone never writes an admission record. An owner-issued
invitation is the approval. Send its token in a URL fragment, not a query string,
and remove that fragment before analytics run. Tokens are random 32-byte values,
only SHA-256 hashes are stored, and concurrent acceptance can admit exactly one
verified identity. The registry caps unexpired invitations at 100 and accounts
at 1,000 to bound storage and abuse. Revocation is checked on every subsequent
protected request, even with an otherwise valid remembered session. Re-admission
requires another invitation; neither user nor owner can change the configured
owner through the API.

Libraries are addressed exclusively by a hash of the verified session
tenant/object identity, never a request-supplied account selector. A complete
v1 backup contains `dives`, `profiles`, `mappings`, `imports`, and `settings`.
The server shares existing backup validation and identity canonicalization,
checks dependent profiles/import references, source uniqueness and mapping
keys, then writes one blob atomically. Browser code stages dive changes and
restores in an isolated database. For location edits it resolves CSV conflicts
in memory, sends just the changed rows or removed keys, and caches the resulting
mappings separately against the base snapshot revision.

New libraries have revision `"0"`. Subsequent revisions are opaque Azure ETags
(including their quotes): echo them **exactly**, without adding/removing quotes.
Missing `If-Match` is 428; stale/concurrent writes are 412 and must prompt a
reload/reconciliation, never blind retry. Limits are 64 MiB per library write.
401 means sign in, 403 means invitation/revocation/CSRF failure, 400 means invalid
input, 413 means too large, and 503 means unavailable/unconfirmed. Errors are
`{error:{code,message}}`; failed writes must not replace the account cache.

## Code deployment

The GitHub Pages publishing workflow is replaced by verification and a manual,
main-only Azure deployment workflow. Configure a protected `production`
environment with required reviewers and these variables:

`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`,
`AZURE_RESOURCE_GROUP`, `AZURE_FUNCTION_APP_NAME`, `APP_ORIGIN`.

Here `AZURE_CLIENT_ID` is the **GitHub deployment principal**, not the runtime's
managed identity or the Microsoft sign-in registration. Establish its GitHub
OIDC federated credential for `repo:miquelmartin/DiveAtlas:environment:production`
and grant only the target app/resource-group deployment permissions needed by
`Azure/functions-action`. The workflow never provisions infrastructure,
changes DNS, creates identities, or silently selects another subscription.

On a push to `main`, **Verify DiveAtlas** checks the exact release commit. It
can reuse a successful check of that same commit on `main`. For a normal PR
merge it can also reuse the ready-PR checks if the previous main tip was
verified, the merged PR belongs to this repository, and GitHub's recorded
synthetic merge has the same tree as the release and the expected base and
PR head as its parents. This also handles a squash with identical contents.
The verifier checks the workflow file, GitHub's resolved local reusable
workflow ref and SHA, and the successful test job in that run attempt. A green
status name, a PR head SHA, or a PR artifact is not a verification receipt.

A new direct push, changed merge result, unverified base, fork, verification
policy change, missing history or inconclusive API response takes the full
test path on `main`. The first rollout bootstraps this way. An explicit
**Verify DiveAtlas** dispatch always runs the full suite. No rule requiring PR
checks or preventing direct pushes is assumed.

**A known failed verification is not missing evidence.** A failed or timed-out
check for the release commit or its matching PR merge tree blocks reuse and
deployment. Neither an older green run nor retrying the deploy workflow clears
it. Investigate the failure; fix the code if needed. To deliberately re-verify
the same contents, dispatch **Verify DiveAtlas** on `main`. A full check that
starts after the failure and passes clears it. The gate considers prior job
attempts as well as separate runs; a deployment or smoke-test failure alone
is not a failed test of the source tree.

To release, manually run **Deploy Azure Functions** from `main`. Its read-only
verification job targets the dispatch SHA, not a moving branch. It reuses a
successful verification job for that exact SHA from a `main` push, full
verification dispatch or earlier deployment; absent proof, it runs the full
suite before production approval. A main check and deployment check for the
same commit serialize. Evidence lookups are bounded: an old or inaccessible
run may cost another full check, but cannot authorize a skip.

Only the separate `production` job has the Azure OIDC permission. After approval,
it packages the same commit using the explicit public asset allowlist, installs
production dependencies, verifies the configured Azure target, deploys to Flex,
and checks anonymous `/api/session` on the live origin. Immediately before
upload it rechecks the main verification history, without running tests: a
new failure during approval or inability to read that history stops the upload.
It neither downloads a
PR build nor installs Chromium or development dependencies.
No development tests, samples containing private data, source checkouts,
`.env`, local settings, or deployment credentials are included by the packager;
the repository's synthetic public sample dives remain in the public shell.

The initial provisioned resources are in resource group `DiveAtlas`, UK South:
Function `diveatlas-gnm6ukl4xmvkk`, storage `divegnm6ukl4xmvkk`, with public
hostname `diveatlas-gnm6ukl4xmvkk.azurewebsites.net`. These are resource
identifiers, not credentials. The app code must still be deployed and identity
configured; a responding Azure welcome page is not a working application.

To prepare the same package locally:

```powershell
npm ci --prefer-offline
npm run test:server
npm run package:functions
Push-Location dist-functions
npm ci --omit=dev --prefer-offline
Pop-Location
```

The packager refuses to overwrite an existing `dist-functions` directory.
Remove that exact generated directory before rebuilding. For local authenticated
development, install Azure Functions Core Tools v4, put an ignored
`local.settings.json` in `dist-functions`, set `APP_ORIGIN` to the exact local
HTTPS origin and register its callback, sign in to the correct Azure tenant,
then run `func start --script-root dist-functions --useHttps`. Browser trust of
the local HTTPS certificate is required for Secure cookies.

## Data lifecycle

The latest complete library snapshot and admission registry are private blobs.
Each library that receives UDDF uploads also has a private, randomly named
container in the same storage account. Its server-only pointer is stored in
blob metadata on the user's library, not inside the backup. Each original is
write-once at `<sha256-of-bytes>/<sha256-of-filename>.uddf`; uploading the same
bytes under a different name preserves that name separately. Metadata includes
the UTF-8 filename encoded as base64url, source hash, last parser outcome and
import version. `source:<hash>` identifies any currently committed normalized
import record and its dive IDs; **parsed** alone does not mean the client
successfully committed the normalized snapshot. An interrupted attempt can
remain `not_processed`. No originals or fabricated receipts are added on restore.

On explicit clear, `PUT /api/library` sends an empty backup and `clearSources:
true`. A revision-checked write retires the source container before deletion;
stale requests cannot recreate it. A purge marker lets a subsequent library read or mutation
retry an interrupted deletion. Other snapshot writes preserve the archive.
No application blob versioning or soft-delete retention is enabled by this
template: a successful library clear replaces its snapshot with empty arrays.
Keep user-downloaded backups for recovery; this initial backend is not an
independent disaster-recovery backup service. Azure's normal service-side
storage encryption still applies; the browser cache has no application-level
encryption requirement.
