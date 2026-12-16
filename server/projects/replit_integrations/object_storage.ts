// The Replit object-storage client, as far as Projects uses it (bucket().upload, file().exists/download/
// createReadStream/delete/save), on ProTech OS private storage (Vercel Blob in production). Every object
// is kept under projects/<name>.
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { getStorage } from "../../platform/files";

const key = (name: string) => `projects/${name.replace(/^\/+/, "")}`;

function file(name: string) {
  return {
    async exists(): Promise<[boolean]> {
      return [(await getStorage().get(key(name))) !== null];
    },
    async download(): Promise<[Buffer]> {
      const data = await getStorage().get(key(name));
      if (!data) throw Object.assign(new Error(`No such object: ${name}`), { code: 404 });
      return [data];
    },
    createReadStream(): Readable {
      return Readable.from(
        (async function* () {
          const data = await getStorage().get(key(name));
          if (!data) throw Object.assign(new Error(`No such object: ${name}`), { code: 404 });
          yield data;
        })(),
      );
    },
    async getMetadata(): Promise<[{ size: number; contentType: string; name: string }]> {
      const data = await getStorage().get(key(name));
      if (!data) throw Object.assign(new Error(`No such object: ${name}`), { code: 404 });
      return [{ size: data.length, contentType: /\.pdf$/i.test(name) ? "application/pdf" : "application/octet-stream", name }];
    },
    async save(data: Buffer | string, opts: { contentType?: string; metadata?: { contentType?: string } } = {}) {
      await getStorage().put(key(name), Buffer.from(data), opts.contentType ?? opts.metadata?.contentType ?? "application/octet-stream");
    },
    async delete() {
      await getStorage().delete(key(name));
    },
  };
}

export const objectStorageClient = {
  bucket(_name: string) {
    return {
      file,
      async upload(localPath: string, opts: { destination: string; metadata?: { contentType?: string } }) {
        await getStorage().put(key(opts.destination), await readFile(localPath), opts.metadata?.contentType ?? "application/octet-stream");
      },
    };
  },
};
