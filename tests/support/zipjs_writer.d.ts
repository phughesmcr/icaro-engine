// Origin: Icaro
// Types for the parts of zip.js (@zip.js/zip.js 2.25.1, zip-core-external) that
// tests build zips with, besides the parts the engine reads them with.

export * from "../../src/platform/zipjs.d.ts";

/** What a zip or an entry is written to; close() resolves to its data */
interface Writer<Data> {
  getData(): Promise<Data>;
}

export class BlobWriter implements Writer<Blob> {
  constructor();
  getData(): Promise<Blob>;
}

export class Uint8ArrayWriter implements Writer<Uint8Array<ArrayBuffer>> {
  constructor();
  getData(): Promise<Uint8Array<ArrayBuffer>>;
}

/** What an entry's data is read from */
interface Reader {
  readonly size: number;
}

export class TextReader implements Reader {
  constructor(text: string);
  readonly size: number;
}

export class Uint8ArrayReader implements Reader {
  constructor(array: Uint8Array);
  readonly size: number;
}

/** Builds a zip */
export class ZipWriter<Data> {
  constructor(writer: Writer<Data>);
  add(
    name: string,
    reader?: Reader,
    options?: { readonly directory?: boolean },
  ): Promise<unknown>;
  close(): Promise<Data>;
}
