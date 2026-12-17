// Origin: Icaro
// Types for the parts of zip.js (@zip.js/zip.js 2.25.1, zip-core-external)
// that librequake_release.ts and browser/mod_install.ts call. The module comes
// from a CDN build with no declarations; zip.js's own index.d.ts has the full
// API.

/** A file or folder in the zip */
export interface Entry {
  readonly filename: string;
  readonly directory: boolean;
  readonly encrypted: boolean;
  readonly uncompressedSize: number;
  getData(
    writer: BlobWriter,
    options?: {
      readonly signal?: AbortSignal | undefined;
      /** check the entry's CRC-32 */
      readonly checkSignature?: boolean;
    },
  ): Promise<Blob>;
}

/** Sets zip.js's options for the readers made after it */
export function configure(config: { useWebWorkers?: boolean }): void;

/** Reads a zip held in a Blob */
export class BlobReader {
  constructor(blob: Blob);
}

/** Writes an entry's data to one Blob */
export class BlobWriter {
  constructor();
}

/** Lists a zip's entries and reads them */
export class ZipReader {
  constructor(reader: BlobReader);
  getEntries(): Promise<Entry[]>;
  close(): Promise<void>;
}
