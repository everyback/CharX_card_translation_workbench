import { reuseDraft } from '../review/segment-state.js';
import { createHash } from 'node:crypto';
import type { AsyncDatabase } from '../../async-db.js';
import { translationContext, textSimilarity, type ContextField } from '../../domain/translation/context.js';
import { missingProtectedFragments, type RisuControlReference } from '../../domain/card/card.js';
import { protectedTranslationFragments } from '../review/review-service.js';
import { protocolFieldReplacementIssue } from '../../domain/protocol/protocol.js';
import { languageBehaviorDirectiveIssue } from '../../domain/translation/language-directives.js';

interface Project {
  id: string;
  name: string;
  family_id: string;
  source_language: string;
  target_language: string;
  language_behavior_mode: string;
  original_json: string;
  original_module_json: string | null;
}
interface Field extends ContextField {
  id: string;
  project_id: string;
  translated_text: string | null;
  final_text: string | null;
  review_status: string;
  path_label: string;
  in_scope: number;
  included: number;
}
export interface LibraryTerm {
  id: string;
  sourceText: string;
  targetText: string;
  notes: string;
  caseSensitive: boolean;
  projectId: string;
}
export class LibraryError extends Error {
  constructor(
    message: string,
    readonly statusCode = 409,
  ) {
    super(message);
  }
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function createTranslationLibraryService(deps: {
  database: AsyncDatabase;
  clock(): string;
  references(projectId: string): Promise<RisuControlReference[]>;
}) {
  const db = deps.database;
  const columns = (content: boolean) =>
    'id,name,family_id,source_language,target_language,language_behavior_mode' +
    (content
      ? ',original_json,original_module_json'
      : ", '{}' AS original_json, NULL AS original_module_json");
  const project = async (id: string, content = true) => {
    const result = await db.prepare<Project>(`SELECT ${columns(content)} FROM projects WHERE id = ?`).get(id);
    if (!result) throw new LibraryError('项目不存在。', 404);
    return result;
  };
  const parsed = new WeakMap<Project, { card: unknown; module: unknown }>();
  const context = (p: Project, s: Field) => {
    let value = parsed.get(p);
    if (!value) {
      value = {
        card: JSON.parse(p.original_json),
        module: p.original_module_json ? JSON.parse(p.original_module_json) : null,
      };
      parsed.set(p, value);
    }
    return translationContext(value.card, value.module, s);
  };
  const compatible = (a: Project, b: Project) =>
    a.source_language === b.source_language &&
    a.target_language === b.target_language &&
    a.language_behavior_mode === b.language_behavior_mode;
  async function sources(id: string, content = false) {
    const current = await project(id, content);
    const rows = await db
      .prepare<Project>(
        `SELECT ${columns(content)} FROM projects p WHERE COALESCE(p.family_id,p.id) = ?
      OR p.id IN (SELECT source_project_id FROM project_library_links WHERE project_id = ?)`,
      )
      .all(current.family_id || id, id);
    return { current, sources: rows.filter((p) => compatible(current, p)) };
  }
  async function glossary(id: string) {
    const data = await sources(id);
    const linked = new Set(
      (
        await db
          .prepare<{ source_project_id: string }>(
            'SELECT source_project_id FROM project_library_links WHERE project_id=?',
          )
          .all(id)
      ).map((r) => r.source_project_id),
    );
    const terms: LibraryTerm[] = [];
    for (const source of data.sources.filter((p) => p.id === id || linked.has(p.id))) {
      terms.push(
        ...(await db
          .prepare<LibraryTerm>(
            `SELECT id, source_text AS sourceText, target_text AS targetText,
        notes, case_sensitive AS caseSensitive, project_id AS projectId FROM glossary_terms WHERE project_id = ? ORDER BY source_text`,
          )
          .all(source.id)),
      );
    }
    const groups = new Map<string, LibraryTerm[]>();
    for (const term of terms) {
      const key = term.sourceText.toLocaleLowerCase();
      groups.set(key, [...(groups.get(key) || []), term]);
    }
    const conflicts = [...groups.values()].filter(
      (group) => new Set(group.map((t) => t.targetText)).size > 1,
    );
    const conflictIds = new Set(conflicts.flatMap((group) => group.map((t) => t.id)));
    const effective = [...groups.values()]
      .filter((group) => !conflictIds.has(group[0].id))
      .map((group) => group.find((t) => t.projectId === id) || group[0]);
    return { terms, effective, conflicts };
  }
  async function setLink(id: string, sourceId: string, enabled: boolean) {
    if (id === sourceId) throw new LibraryError('当前项目无需关联自身。', 400);
    await db.transaction(async () => {
      const a = await project(id),
        b = await project(sourceId);
      if (!compatible(a, b)) throw new LibraryError('只能关联语言方向与语言行为相同的项目。');
      if (enabled)
        await db.prepare('INSERT OR IGNORE INTO project_library_links VALUES (?,?)').run(id, sourceId);
      else
        await db
          .prepare('DELETE FROM project_library_links WHERE project_id = ? AND source_project_id = ?')
          .run(id, sourceId);
    });
  }
  function protectionIssue(p: Project, field: Field, text: string, refs: RisuControlReference[]) {
    if (/namespace$/u.test(field.path_label)) return '命名空间需要单独确认';
    if (
      missingProtectedFragments(
        field.source_text,
        text,
        protectedTranslationFragments(field.source_text, refs, JSON.parse(field.path_json), field.kind),
      ).length
    )
      return '保护内容不匹配';
    if (
      field.kind === 'protocol-field' &&
      protocolFieldReplacementIssue(text, field.protocol_delimiter || '', field.source_text)
    )
      return '协议结构不匹配';
    if (p.language_behavior_mode === 'target' && languageBehaviorDirectiveIssue(text, p.target_language))
      return '语言行为待确认';
    return null;
  }
  async function plan(id: string, segmentId?: string) {
    const { current, sources: available } = await sources(id, true);
    const refs = await deps.references(id);
    const currentFields = await db
      .prepare<Field>('SELECT * FROM segments WHERE project_id = ? ORDER BY sort_order')
      .all(id);
    const fields = segmentId
      ? currentFields.filter((s) => s.id === segmentId)
      : currentFields.filter(
          (s) =>
            s.in_scope &&
            s.included &&
            s.review_status === 'untranslated' &&
            s.translated_text === null &&
            s.final_text === null,
        );
    if (segmentId && !fields.length) throw new LibraryError('段落不存在。', 404);
    const corpus: Array<{ field: Field; project: Project; contextHash: string; translation: string }> = [];
    for (const source of available) {
      const approved = await db
        .prepare<Field>("SELECT * FROM segments WHERE project_id = ? AND review_status = 'approved'")
        .all(source.id);
      for (const field of approved) {
        // Empty manual text is an intentional decision, never fall back to an older machine draft.
        const translation = field.final_text ?? field.translated_text;
        if (translation?.trim())
          corpus.push({ field, project: source, contextHash: context(source, field).hash, translation });
      }
    }
    // For bulk reuse only inspect translations from matching contexts plus two
    // fallback previews. Keep all distinct translations to detect conflicts.
    const index = new Map<
      string,
      { samples: typeof corpus; contexts: Map<string, Map<string, (typeof corpus)[number]>> }
    >();
    for (const item of corpus) {
      const key = hash([item.field.source_text, item.field.kind]);
      const group = index.get(key) ?? { samples: [] as typeof corpus, contexts: new Map() };
      if (group.samples.length < 2) group.samples.push(item);
      const translations = group.contexts.get(item.contextHash) ?? new Map();
      if (!translations.has(item.translation)) translations.set(item.translation, item);
      group.contexts.set(item.contextHash, translations);
      index.set(key, group);
    }
    const matches = fields.map((field) => {
      const ctx = context(current, field);
      const group = index.get(hash([field.source_text, field.kind]));
      const matching = group?.contexts.get(ctx.hash);
      const pool = segmentId
        ? corpus.filter((item) => item.field.kind === field.kind)
        : [...new Set([...(matching?.values() ?? []), ...(group?.samples ?? [])])];
      const candidates = pool
        .filter((item) => item.field.id !== field.id)
        .map((item) => {
          const score = textSimilarity(field.source_text, item.field.source_text);
          const issue = protectionIssue(current, field, item.translation, refs);
          const exact =
            field.source_text === item.field.source_text && ctx.hash === item.contextHash && !issue;
          return {
            sourceProjectId: item.project.id,
            sourceProjectName: item.project.name,
            sourceSegmentId: item.field.id,
            sourceText: item.field.source_text,
            translation: item.translation,
            score,
            exact,
            reason:
              issue ||
              (ctx.hash !== item.contextHash
                ? '上下文不同，仅供参考'
                : score < 1
                  ? '原文有变化，仅供参考'
                  : '原文、上下文与保护检查一致'),
          };
        })
        .filter((c) => c.score >= 0.55)
        .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score);
      const exact = candidates.filter((c) => c.exact);
      const conflict = new Set(exact.map((c) => c.translation)).size > 1;
      return {
        segmentId: field.id,
        context: ctx,
        candidates: candidates.slice(0, segmentId ? 8 : 2),
        conflict,
        reusable:
          !conflict &&
          exact.length > 0 &&
          field.review_status === 'untranslated' &&
          field.translated_text === null &&
          field.final_text === null &&
          Boolean(field.in_scope && field.included),
        chosen: conflict ? null : exact[0] || null,
      };
    });
    const reusable = matches.filter((m) => m.reusable);
    const signature = hash(reusable.map((m) => [m.segmentId, m.context.hash, m.chosen]));
    const origins = segmentId
      ? await db.prepare('SELECT * FROM translation_memory_origins WHERE segment_id = ?').get(segmentId)
      : undefined;
    return {
      signature,
      reusableCount: reusable.length,
      matches: segmentId ? matches : matches.filter((m) => m.candidates.length),
      origins,
      sources: available.map((p) => ({
        id: p.id,
        name: p.name,
        family: (p.family_id || p.id) === (current.family_id || current.id),
      })),
    };
  }
  async function apply(id: string, signature: string) {
    return db.transaction(async () => {
      if (
        await db
          .prepare("SELECT id FROM jobs WHERE project_id = ? AND status IN ('queued','running','paused')")
          .get(id)
      )
        throw new LibraryError('请先结束当前翻译任务。');
      const result = await plan(id);
      if (result.signature !== signature) throw new LibraryError('译文来源或当前内容已变化，请刷新后重试。');
      let count = 0;
      for (const match of result.matches.filter((m) => m.reusable)) {
        const c = match.chosen!;
        const updated = await db
          .prepare(
            reuseDraft,
          )
          .run(c.translation, deps.clock(), match.segmentId);
        if (!updated.changes) continue;
        await db
          .prepare(`INSERT OR REPLACE INTO translation_memory_origins VALUES (?,?,?,?,?,?,?)`)
          .run(
            match.segmentId,
            c.sourceProjectId,
            c.sourceSegmentId,
            c.sourceText,
            c.translation,
            match.context.hash,
            deps.clock(),
          );
        count++;
      }
      if (count)
        await db
          .prepare("UPDATE projects SET status = 'review', updated_at = ? WHERE id = ?")
          .run(deps.clock(), id);
      return { reusedCount: count };
    });
  }
  async function terminology(id: string) {
    const { effective, conflicts } = await glossary(id);
    const fields = await db
      .prepare<Field>('SELECT * FROM segments WHERE project_id = ? ORDER BY sort_order')
      .all(id);
    const issues = fields.flatMap((field) => {
      const translation = field.final_text ?? field.translated_text;
      if (!translation) return [];
      return effective
        .filter(
          (term) =>
            (term.caseSensitive
              ? field.source_text.includes(term.sourceText)
              : field.source_text.toLocaleLowerCase().includes(term.sourceText.toLocaleLowerCase())) &&
            !translation.includes(term.targetText),
        )
        .map((term) => ({
          segmentId: field.id,
          path: field.path_label,
          sourceText: term.sourceText,
          targetText: term.targetText,
          reviewStatus: field.review_status,
        }));
    });
    return { conflicts, issues, checkedSegments: fields.length };
  }
  return { sources, glossary, setLink, plan, apply, terminology };
}
