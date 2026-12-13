import type { AsyncDatabase } from '../../async-db.js';
import { missingProtectedFragments, type RisuControlReference } from '../../domain/card/card.js';
import { protocolFieldReplacementIssue } from '../../domain/protocol/protocol.js';
import { languageBehaviorDirectiveIssue } from '../../domain/translation/language-directives.js';
import type { TranslationJobService } from '../translation/translation-job-service.js';
import {
  describeMissingProtectedFragments,
  protectedTranslationFragments,
  type createReviewService,
} from './review-service.js';
import { effectiveTranslation } from '../../../shared/segment-text.js';
import { editConflict, manualReviewStatus } from './segment-state.js';
import {
  hasLanguageBehaviorConfirmation,
  hasProtectionConfirmation,
  isReviewProblemQaFlag,
  LANGUAGE_BEHAVIOR_CONFIRMATION_FLAG,
  parsePathJson,
  protectionConfirmationFlag,
  PROTECTION_CONFIRMATION_FLAG_PREFIX,
  safeArray,
} from './review-metadata.js';

function failure(status: number, body: Record<string, unknown>) {
  return { status, body };
}

export function createSegmentReviewService({
  db,
  now,
  translationJobs,
  reviewService,
  controlReferencesForProject,
}: {
  db: AsyncDatabase;
  now: () => string;
  translationJobs: TranslationJobService;
  reviewService: ReturnType<typeof createReviewService>;
  controlReferencesForProject: (id: string) => Promise<RisuControlReference[]>;
}) {
  return (segmentId: string, body: Record<string, unknown>) =>
    db.transaction(async () => {
      const current = (await db.prepare('SELECT * FROM segments WHERE id = ?').get(segmentId)) as
        Record<string, unknown> | undefined;
      if (!current) return failure(404, { error: '段落不存在。' });
      if (body.expectedRevision !== undefined && body.expectedRevision !== current.edit_revision) {
        return failure(409, {
          code: 'EDIT_CONFLICT',
          error: editConflict,
          revision: current.edit_revision,
          text: effectiveTranslation({
            finalText: current.final_text as string | null,
            translatedText: current.translated_text as string | null,
          }),
        });
      }
      const finalText =
        typeof body.finalText === 'string'
          ? body.finalText
          : typeof current.final_text === 'string'
            ? current.final_text
            : null;
      const reviewStatusValue = String(body.reviewStatus ?? '');
      const reviewStatusProvided = ['untranslated', 'pending', 'approved', 'rejected'].includes(
        reviewStatusValue,
      );
      const reviewStatus = manualReviewStatus(
        String(current.review_status),
        reviewStatusValue,
        body.finalText,
      );
      const included = typeof body.included === 'boolean' ? Number(body.included) : Number(current.included);
      if (typeof body.finalText !== 'string' && !reviewStatusProvided) {
        await db
          .prepare('UPDATE segments SET included = ?, updated_at = ? WHERE id = ?')
          .run(included, now(), segmentId);
        return { projectId: String(current.project_id) };
      }
      const effectiveText = effectiveTranslation({
        finalText,
        translatedText: current.translated_text as string | null,
      }).trim();
      const currentEffectiveText = String(current.final_text || current.translated_text || '').trim();
      const confirmLanguageIssue = body.confirmLanguageIssue === true;
      const confirmProtectionIssue = body.confirmProtectionIssue === true;
      let languageBehaviorConfirmed = false;
      let protectionIssueConfirmed = false;
      if (reviewStatus === 'approved' && !effectiveText) {
        return failure(400, { error: '通过前请填写人工定稿或机器译文。' });
      }
      if (reviewStatus === 'approved' && String(current.kind) === 'protocol-field') {
        const issue = protocolFieldReplacementIssue(
          effectiveText,
          String(current.protocol_delimiter || ''),
          String(current.source_text),
        );
        if (issue) return failure(400, { error: issue });
      }
      if (reviewStatus === 'approved') {
        const project = (await db
          .prepare(
            'SELECT target_language AS targetLanguage, language_behavior_mode AS mode FROM projects WHERE id = ?',
          )
          .get(String(current.project_id))) as { targetLanguage?: string; mode?: string } | undefined;
        if (project?.mode !== 'preserve') {
          const issue = languageBehaviorDirectiveIssue(
            effectiveText,
            String(project?.targetLanguage || 'zh-CN'),
          );
          if (issue) {
            const sameText = effectiveText === currentEffectiveText;
            const alreadyConfirmed =
              String(current.review_status) === 'approved' &&
              sameText &&
              hasLanguageBehaviorConfirmation(current.qa_flags);
            if (!confirmLanguageIssue && !alreadyConfirmed) {
              const qaFlag = `卡片语言设定待确认：${issue}`;
              await reviewService.appendSegmentQaFlag(segmentId, qaFlag);
              return failure(409, {
                code: 'LANGUAGE_BEHAVIOR_CONFIRM_REQUIRED',
                error: `${issue}。这条内容可能是卡片明确指定的专用语言，或属于语言选择项目；确认后可保留原设定并通过。`,
                issue,
                qaFlag,
              });
            }
            languageBehaviorConfirmed = true;
          }
        }
      }
      if (reviewStatus === 'approved') {
        const references = await controlReferencesForProject(String(current.project_id));
        const segmentPath = parsePathJson(String(current.path_json));
        const protectedLiterals = protectedTranslationFragments(
          String(current.source_text),
          references,
          segmentPath,
          String(current.kind),
        );
        const missingFragments = missingProtectedFragments(
          String(current.source_text),
          effectiveText,
          protectedLiterals,
        );
        if (missingFragments.length > 0) {
          const missingDetails = describeMissingProtectedFragments(missingFragments, references);
          const shownDetails = missingDetails
            .slice(0, 8)
            .map(
              (item) =>
                `- ${item.kind}：${item.value}${item.count > 1 ? ` ×${item.count}` : ''}${item.referencePaths.length ? `（引用：${item.referencePaths.join('、')}）` : ''}`,
            )
            .join('\n');
          const omitted = missingDetails.length - Math.min(missingDetails.length, 8);
          const qaFlag = `保护结构缺失（${missingFragments.length} 项）：${missingDetails
            .slice(0, 3)
            .map((item) => item.value)
            .join('、')}`;
          const alreadyConfirmed =
            String(current.review_status) === 'approved' &&
            effectiveText === currentEffectiveText &&
            hasProtectionConfirmation(current.qa_flags, effectiveText);
          if (!confirmProtectionIssue && !alreadyConfirmed) {
            await reviewService.appendSegmentQaFlag(segmentId, qaFlag);
            return failure(409, {
              code: 'PROTECTED_FRAGMENTS_CONFIRM_REQUIRED',
              error: `人工定稿与原文的受保护内容不一致：${current.path_label} 缺少 ${missingFragments.length} 个受保护结构或脚本引用。\n缺少内容：\n${shownDetails}${omitted > 0 ? `\n- 另有 ${omitted} 项未展开` : ''}\n建议先载入原文并只修改可见文字；如果这些内容确实需要翻译或删除，可以确认本次变更后通过。`,
              pathLabel: String(current.path_label),
              missingFragments: missingDetails,
              qaFlag,
            });
          }
          protectionIssueConfirmed = true;
        }
      }
      const qaFlags = safeArray(current.qa_flags)
        .map(String)
        .filter((flag) => flag !== LANGUAGE_BEHAVIOR_CONFIRMATION_FLAG)
        .filter((flag) => !flag.startsWith(PROTECTION_CONFIRMATION_FLAG_PREFIX))
        .filter((flag) => reviewStatus !== 'approved' || !isReviewProblemQaFlag(flag));
      if (reviewStatus === 'approved' && languageBehaviorConfirmed)
        qaFlags.push(LANGUAGE_BEHAVIOR_CONFIRMATION_FLAG);
      if (reviewStatus === 'approved' && protectionIssueConfirmed)
        qaFlags.push(protectionConfirmationFlag(effectiveText));
      await translationJobs.cancelActiveJobItemsForManualReview(segmentId, String(current.path_label));
      await db
        .prepare(
          'UPDATE segments SET edit_revision = edit_revision + 1, final_text = ?, review_status = ?, included = ?, qa_flags = ?, updated_at = ? WHERE id = ?',
        )
        .run(
          finalText?.trim() ? finalText : null,
          reviewStatus,
          included,
          JSON.stringify(qaFlags),
          now(),
          segmentId,
        );
      if (reviewStatus === 'approved')
        await translationJobs.resolveFailedJobItems(segmentId, String(current.path_label));
      return { projectId: String(current.project_id) };
    });
}
