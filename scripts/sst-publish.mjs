import { readFile } from "node:fs/promises";
import { AzureCliCredential } from "@azure/identity";
import { BlobServiceClient } from "@azure/storage-blob";
import { BlobStore } from "../server/storage.js";
import { containerName, prefix, publish, digest, firstMonday, week, weeksThrough, weekKey,
  dailyName, validateSnapshot } from "../server/sst-snapshot.js";
import { day, isoDate } from "../src/field-sst-calendar.js";

const [endpoint,mode,version] = process.argv.slice(2);
if (!/^https:\/\/[a-z0-9]+\.blob\.core\.windows\.net\/?$/.test(endpoint) ||
    !["stage","publish","rollback","resume"].includes(mode))
  throw Error("Specify an Azure blob endpoint and stage, publish, rollback or resume");
const service = new BlobServiceClient(endpoint,new AzureCliCredential());
const container = service.getContainerClient(containerName);
if ((await container.getProperties()).blobPublicAccess) throw Error("SST container must be private");
const store = new BlobStore(container,service);
const current = await store.read(`${prefix}/current.json`);
if (mode === "rollback" || mode === "resume") {
  if (!current || !/^[0-9a-f]{64}$/.test(version)) throw Error("Specify a published manifest hash");
  const data = await store.readRange(`${prefix}/versions/${version}.json`);
  if (digest(data) !== version) throw Error("Invalid manifest hash");
  await publish(store,{...JSON.parse(data),paused:mode === "rollback"},current.revision);
  console.log(mode,version);
} else {
  const snapshot = validateSnapshot(JSON.parse(await readFile(".sst-cache/snapshot.json","utf8")));
  const hash = digest(Buffer.from(JSON.stringify(snapshot)));
  if (current && digest(Buffer.from(JSON.stringify(current.value))) !== hash)
    throw Error("Baseline already exists; use incremental refresh");
  const files = [];
  const latest = Date.parse(snapshot.latest);
  for (let i=0; i<weeksThrough(latest); i++) {
    const key = `weeks/${weekKey(firstMonday+i*week,snapshot.pending)}.json`;
    files.push([key,key]);
  }
  for (let time=firstMonday+snapshot.base*week; time<=latest; time+=day) {
    const file = dailyName(time,snapshot.pending.includes(isoDate(time)));
    files.push([`raw/${file}`,`daily/${file}`]);
  }
  for (const id of new Set([...snapshot.bands,...snapshot.segments.map(s=>s.hash)]))
    files.push([`points/${id}`,`points/${id}`]);
  const uploaded = new Map();
  for await (const item of container.listBlobsFlat({prefix:`${prefix}/`,includeMetadata:true}))
    uploaded.set(item.name,item.metadata?.hash);
  let transferred = 0, done = 0;
  async function upload() {
    while (files.length) {
      const [local,key] = files.shift(), path = `${prefix}/${key}`;
      const data = await readFile(`.sst-cache/${local}`);
      const checksum = digest(data);
      if (key.startsWith("points/") && !key.endsWith(checksum)) throw Error("Point index changed");
      if (uploaded.get(path) !== checksum) {
        if (mode !== "stage") throw Error(`Unstaged data: ${path}`);
        await store.putImmutable(path,data);
        transferred += data.length;
      }
      if (++done%200 === 0) console.log({done,transferred});
    }
  }
  await Promise.all(Array.from({length:4},upload));
  if (mode === "publish" && !current) await publish(store,snapshot,"0");
  console.log({mode,hash,done,transferred});
}
