import { BlobStore } from "../../server/storage.js";

// Keep the real storage adapter, replacing only the blob SDK clients.
export function memoryBlobStore() {
  const blobs = new Map(), archives = new Map(), names = [];
  let sequence = 0;
  const missing = () => Object.assign(new Error("Missing"), { statusCode: 404 });
  const store = new BlobStore({
    getBlobClient: (name) => ({
      deleteIfExists: async () => ({ succeeded: blobs.delete(name) }),
      getProperties: async () => {
        const blob = blobs.get(name);
        if (!blob) throw missing();
        return { etag: blob.etag, metadata: blob.metadata };
      },
      setMetadata: async (metadata, { conditions }) => {
        const blob = blobs.get(name);
        if (blob?.etag !== conditions.ifMatch) throw Object.assign(new Error("stale"), { statusCode: 412 });
        blob.metadata = metadata;
        blob.etag = `"revision-${++sequence}"`;
        return { etag: blob.etag };
      },
      download: async () => {
        names.push(name);
        const blob = blobs.get(name);
        if (!blob) throw missing();
        return {
          etag: blob.etag,
          metadata: blob.metadata,
          readableStreamBody: (async function* () { yield Buffer.from(blob.text); })(),
        };
      },
    }),
    getBlockBlobClient: (name) => ({
      uploadData: async (bytes, { conditions, metadata }) => {
        names.push(name);
        const previous = blobs.get(name);
        if ((conditions.ifNoneMatch === "*" && previous) ||
            (conditions.ifMatch && conditions.ifMatch !== previous?.etag)) {
          throw Object.assign(new Error("Precondition"), { statusCode: 412 });
        }
        const etag = `"revision-${++sequence}"`;
        blobs.set(name, { etag, text: bytes.toString("utf8"), metadata });
        return { etag };
      },
    }),
  }, {
    getContainerClient: (name) => ({
      create: async () => archives.set(name, new Map()),
      deleteIfExists: async () => archives.delete(name),
      async *listBlobsFlat({ prefix }) {
        for (const key of archives.get(name).keys()) if (key.startsWith(prefix)) yield { name: key };
      },
      getBlockBlobClient: (key) => ({
        downloadToBuffer: async () => archives.get(name).get(key).bytes,
        uploadData: async (data, options) => {
          const archive = archives.get(name);
          if (!archive) throw missing();
          if (archive.has(key) && options.conditions.ifNoneMatch === "*") {
            throw Object.assign(new Error("Exists"), { code: "BlobAlreadyExists" });
          }
          archive.set(key, { bytes: Buffer.from(data), metadata: options.metadata });
        },
        setMetadata: async (metadata) => {
          const blob = archives.get(name)?.get(key);
          if (!blob) throw missing();
          blob.metadata = metadata;
        },
      }),
    }),
  });
  return { store, archives, names };
}
