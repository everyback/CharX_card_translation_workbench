import { runCharx } from '../export/charx-operations.js';
import { detectProjectProtocols } from '../protocol/protocol-service.js';
import type { AsyncDatabase } from '../../async-db.js';
import {
  scanCard,
  scanRisuModule,
  scanStPreset,
  risuTranslationControlFragments,
  type ScopePreset,
} from '../../domain/card/card.js';
import { isRisuModuleLorebookMirrorPath } from '../../domain/card/charx.js';
import { detectRisuRuntimeRisks } from '../../domain/lua/risu-qa.js';
import { readStoredFile } from '../../repositories/file-storage.js';
import type { ProtocolSchemaRule } from '../../domain/protocol/protocol.js';
import type { createScanService } from './scan-service.js';
import type { createNamespaceReviewService } from '../export/namespace-review-service.js';
const problem = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });
export function createProjectScanWorkflow(deps: {
  database: AsyncDatabase;
  scanService: ReturnType<typeof createScanService>;
  namespaceReviewService: ReturnType<typeof createNamespaceReviewService>;
  discoverAndStoreProtocols: (
    id: string,
    card: Record<string, unknown>,
    module: Record<string, unknown> | null,
    clusters: ReturnType<typeof detectProjectProtocols>,
  ) => Promise<{ schemaCount: number; pendingCount: number }>;
  approvedProtocolRules: (id: string) => Promise<ProtocolSchemaRule[]>;
}) {
  const {
    database: db,
    scanService,
    namespaceReviewService,
    discoverAndStoreProtocols,
    approvedProtocolRules,
  } = deps;
  return async (
    projectId: string,
    scope: ScopePreset,
    batch?: { sourceLanguage: string; beforeCommit: () => Promise<void> },
  ) => {
    const row = (await db
      .prepare(
        `
    SELECT updated_at, original_hash, original_json, original_module_json, source_format, source_blob, source_language AS sourceLanguage,
      source_storage_path AS sourceStoragePath
    FROM projects WHERE id = ?
  `,
      )
      .get(projectId)) as
      | {
          updated_at: string;
          original_hash: string;
          original_json: string;
          original_module_json: string | null;
          source_format: string;
          source_blob: Uint8Array | null;
          sourceLanguage: string;
          sourceStoragePath: string | null;
        }
      | undefined;
    if (!row) throw problem('项目不存在。', 404);
    async function requireIdle() {
      const active = (await db
        .prepare(
          "SELECT COUNT(*) AS count FROM jobs WHERE project_id = ? AND status IN ('queued', 'running', 'paused')",
        )
        .get(projectId)) as { count: number };
      if (Number(active.count) > 0) throw problem('请先结束当前翻译任务再重新扫描。', 409);
    }
    await requireIdle();
    const card = JSON.parse(row.original_json) as Record<string, unknown>;
    let module = row.original_module_json
      ? (JSON.parse(row.original_module_json) as Record<string, unknown>)
      : null;
    const sourceBlob =
      row.source_format === 'charx'
        ? row.source_blob || (row.sourceStoragePath ? await readStoredFile(row.sourceStoragePath) : null)
        : null;
    if (!module && row.source_format === 'charx' && sourceBlob) {
      module = (await runCharx('parse',sourceBlob)).module;
    }
    const controlLiterals = module ? risuTranslationControlFragments(module) : [];
    const clusters = detectProjectProtocols(card, module);
    let protocolRules = await approvedProtocolRules(projectId);
    const language = batch?.sourceLanguage ?? row.sourceLanguage;
    const resources = sourceBlob ? await runCharx('scan',sourceBlob,true) : [];
    const runtimeRisks = module ? detectRisuRuntimeRisks(module) : [];
    const scanInventory = (scanScope: ScopePreset) => {
      const moduleSegments = module
        ? scanRisuModule(module, scanScope, protocolRules, language).filter(
            (segment) =>
              !(row.source_format === 'charx' && isRisuModuleLorebookMirrorPath(card, segment.path)),
          )
        : [];
      const segments = [
        ...(row.source_format === 'risum'
          ? []
          : row.source_format === 'st-preset'
            ? // The generic walker would also offer `role` / `identifier` / sampler
              // keywords for translation, which corrupts the preset.
              scanStPreset(card, scanScope)
            : scanCard(card, scanScope, controlLiterals, protocolRules, language)),
        ...moduleSegments,
        ...(scanScope === 'all' ? resources : []),
      ];
      return segments;
    };
    let segments = scanInventory(scope);
    let inventory = scope === 'all' ? segments : scanInventory('all');
    return db.unitOfWork(async () => {
      const current = await db
        .prepare('SELECT updated_at, original_hash FROM projects WHERE id=?')
        .get(projectId);
      if (!current || current.updated_at !== row.updated_at || current.original_hash !== row.original_hash)
        throw problem('扫描期间项目已更新，请重新扫描。', 409);
      await requireIdle();
      await batch?.beforeCommit();
      if (module && !row.original_module_json) {
        const serialized = JSON.stringify(module);
        await db
          .prepare('UPDATE projects SET original_module_json = ?, draft_module_json = ? WHERE id = ?')
          .run(serialized, serialized, projectId);
      }

      const protocolDiscovery = await discoverAndStoreProtocols(projectId, card, module, clusters);
      const latestRules = await approvedProtocolRules(projectId);
      // Newly discovered protocols can change the field boundaries on the first scan.
      if (JSON.stringify(latestRules) !== JSON.stringify(protocolRules)) {
        protocolRules = latestRules;
        segments = scanInventory(scope);
        inventory = scope === 'all' ? segments : scanInventory('all');
      }
      const replacement = await scanService.replaceScannedSegments(projectId, scope, segments, inventory);
      await namespaceReviewService.ensureReviewItem(projectId);
      return {
        ok: true,
        scope,
        ...replacement,
        protocolCount: protocolDiscovery.schemaCount,
        pendingProtocolCount: protocolDiscovery.pendingCount,
        runtimeRiskCount: runtimeRisks.length,
        runtimeRiskPaths: runtimeRisks.map((risk) => `${risk.pathLabel}：${risk.message}`),
      };
    });
  };
}
