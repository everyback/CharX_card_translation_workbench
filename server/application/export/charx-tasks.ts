import {
  findCharxCover,
  inspectCharx,
  packCharxEntries,
  parseCharx,
  readCharxEntry,
  writeCardCharx,
} from '../../domain/card/charx.js';
import { inspectExport } from '../../domain/card/compatibility-report.js';
import {
  inspectCharxResources,
  scanCharxResourceJson,
  readResourceBytes,
  applyApprovedResourceJson,
  replaceResourceBytes,
} from '../../domain/resources/resources.js';
import { previewIdentifierRepair, exportIdentifierRepair } from './identifier-repair-service.js';

export const charxTasks = {
  parse: parseCharx,
  write: writeCardCharx,
  inspect: inspectCharx,
  pack: packCharxEntries,
  entry: readCharxEntry,
  cover: findCharxCover,
  resources: inspectCharxResources,
  scan: scanCharxResourceJson,
  read: (bytes: Uint8Array, path: string) => readResourceBytes('charx', bytes, path),
  preview: previewIdentifierRepair,
  repair: exportIdentifierRepair,
  report: (body: Uint8Array) =>
    inspectExport(
      {
        body: Buffer.from(body.buffer, body.byteOffset, body.byteLength),
        contentType: 'application/zip',
        filename: 'card.charx',
      },
      'charx',
    ),
  applyResources: applyApprovedResourceJson,
  replace: (source: Uint8Array, path: string, bytes: Uint8Array) =>
    replaceResourceBytes('charx', source, path, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)),
};
