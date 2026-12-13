import { Button } from '@/shared/ui/button/Button';
import { scriptEditorSources, regexChanges } from './lib/script-editor';
import { ApiError } from '@/shared/api/http';
import { reconcileTextDraft } from '@/features/review/lib/text-draft';
import { regexSaveState } from './lib/regex-save-state';
import { regexConflictBaseline } from './lib/regex-conflict';
import { ArrowRight, Check, Code2, Play, RotateCcw, RefreshCw, Search, ShieldCheck, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LuaManagementReport, PortraitRouterRepairChange, PortraitRouterRepairPreview, RegexCoveragePreview, RegexCoverageRule, RegexCoverageRuleResult, RegexCoverageRuleStatus, RegexRuleSaveResult, RegexRuleTestResult, ReviewFocus } from '@/shared/types';
import { LuaDetectionGrid } from './components/diagnostics/LuaDetectionGrid';
import { LuaExportIssues } from './components/diagnostics/LuaExportIssues';
import { LuaPortraitCandidates } from './components/portrait/LuaPortraitCandidates';
import { LuaRuntimeRegexList } from './components/regex/LuaRuntimeRegexList';
import { LuaSyntaxDetails } from './components/diagnostics/LuaSyntaxDetails';
import { ScriptChanges } from './components/diagnostics/ScriptChanges';
import { RegexCoverageDialog } from './components/regex/RegexCoverageDialog';
import { RegexEditorDialog, type RegexEditorState } from './components/regex/RegexEditorDialog';
import { NamespaceConfirmationDialog } from './components/namespace/NamespaceConfirmationDialog';
import { RouterPreviewDialog } from './components/router/RouterPreviewDialog';
import { changedSection, replaceChangedSection } from './components/router/RouterCodePanel';

function routerChangeKey(change: PortraitRouterRepairChange, index: number): string {
  return `${change.id}:${change.pathLabel}:${index}`;
}

export function LuaPage({
  report,
  loading,
  onRefresh,
  onScan,
  onPreviewRouterRepair,
  onApplyRouterRepair,
  onResetLuaDraft,
  onPreviewError,
  onSaveLuaSyntaxLine,
  onOpenExport,
  onConfirmNamespace,
  onSaveAliases,
  onPreviewRegexCoverage,
  onAnalyzeRegexRule,
  onTestRegexRule,
  onSaveRegexRule,
  regexConcurrency,
  reviewFocus,
  onClearReviewFocus,
}: {
  report: LuaManagementReport | null;
  loading: boolean;
  onRefresh: () => void;
  onScan: () => void;
  onPreviewRouterRepair: () => Promise<PortraitRouterRepairPreview>;
  onApplyRouterRepair: (changes?: PortraitRouterRepairChange[]) => Promise<boolean | void> | void;
  onResetLuaDraft: () => Promise<void> | void;
  onPreviewError: (error: unknown) => void;
  onSaveLuaSyntaxLine: (pathJson: string, line: number, replacement: string, expectedLine?: string) => Promise<{ syntaxOk: boolean; remainingSyntaxIssues?: unknown[] }>;
  onOpenExport: () => void;
  onConfirmNamespace: (targetNamespace: string) => Promise<void>;
  onSaveAliases: (ownerId: string, aliases: string[]) => Promise<void>;
  onPreviewRegexCoverage: () => Promise<RegexCoveragePreview>;
  onAnalyzeRegexRule: (pathLabel: string, signal?: AbortSignal, pattern?: string) => Promise<RegexCoverageRuleResult>;
  onTestRegexRule: (pathLabel: string, pattern: string) => Promise<RegexRuleTestResult>;
  onSaveRegexRule: (pathLabel: string, pattern: string, expectedPattern: string, forcePass: boolean, output?: string, expectedOutput?: string) => Promise<RegexRuleSaveResult>;
  regexConcurrency: number;
  reviewFocus: ReviewFocus | null;
  onClearReviewFocus: () => void;
}) {
  const [panel, setPanel] = useState<'changes' | 'overview' | 'regex' | 'aliases'>('overview');
  const [editingChange, setEditingChange] = useState(false);
  const luaSources = useMemo(() => report ? scriptEditorSources(report) : [], [report]);
  const regexComparisons = useMemo(() => report ? regexChanges(report) : [], [report]);
  const regexSessionRef = useRef(0);
  const syntaxBases = useRef<Record<string, string>>({});
  const [regexEditorError, setRegexEditorError] = useState('');
  const [query, setQuery] = useState('');
  const [selectedOwnerId, setSelectedOwnerId] = useState<string | null>(null);
  const [routerPreview, setRouterPreview] = useState<PortraitRouterRepairPreview | null>(null);
  const [routerPreviewLoading, setRouterPreviewLoading] = useState(false);
  const [routerApplying, setRouterApplying] = useState(false);
  const [routerDrafts, setRouterDrafts] = useState<Record<string, string>>({});
  const [editingRouterChange, setEditingRouterChange] = useState<number | null>(null);
  const [routerEditValue, setRouterEditValue] = useState('');
  const [regexPreview, setRegexPreview] = useState<RegexCoveragePreview | null>(null);
  const [regexPreviewLoading, setRegexPreviewLoading] = useState(false);
  const [regexCurrentPaths, setRegexCurrentPaths] = useState<string[]>([]);
  const [regexQueuedPaths, setRegexQueuedPaths] = useState<string[]>([]);
  const [regexCoverageDrafts, setRegexCoverageDrafts] = useState<Record<string, string>>({});
  const [regexCoverageTests, setRegexCoverageTests] = useState<Record<string, RegexRuleTestResult>>({});
  const [regexCoverageTestingPath, setRegexCoverageTestingPath] = useState<string | null>(null);
  const [regexCoverageSavingPath, setRegexCoverageSavingPath] = useState<string | null>(null);
  const regexCoverageQueueRef = useRef<Array<{ pathLabel: string; pattern: string }>>([]);
  const regexCoverageControllersRef = useRef(new Map<string, AbortController>());
  const regexCoverageInFlightRef = useRef(0);
  const [syntaxLineDrafts, setSyntaxLineDrafts] = useState<Record<string, string>>({});
  const [savingSyntaxKey, setSavingSyntaxKey] = useState<string | null>(null);
  const [syntaxSaveMessage, setSyntaxSaveMessage] = useState<string | null>(null);
  const [syntaxSavePath, setSyntaxSavePath] = useState<string | null>(null);
  const [syntaxContextExpanded, setSyntaxContextExpanded] = useState<Record<string, boolean>>({});
  const [namespaceDialogOpen, setNamespaceDialogOpen] = useState(false);
  const [namespaceDraft, setNamespaceDraft] = useState('');
  const [namespaceSaving, setNamespaceSaving] = useState(false);
  const [regexEditor, setRegexEditor] = useState<RegexEditorState | null>(null);
  const [regexEditorPattern, setRegexEditorPattern] = useState('');
  const [regexEditorOutput, setRegexEditorOutput] = useState('');
  const [regexEditorForcePass, setRegexEditorForcePass] = useState(false);
  const [regexEditorTest, setRegexEditorTest] = useState<RegexRuleTestResult | null>(null);
  const [regexEditorCandidateNotice, setRegexEditorCandidateNotice] = useState<string | null>(null);
  const [regexEditorTesting, setRegexEditorTesting] = useState(false);
  const [regexEditorSaving, setRegexEditorSaving] = useState(false);
  const [regexEditorAnalyzing, setRegexEditorAnalyzing] = useState(false);
  const regexEditorAbortRef = useRef<AbortController | null>(null);
  const regexConcurrencyLimit = Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(regexConcurrency) || 1)));
  const regexRunning = regexCurrentPaths.length > 0 || regexQueuedPaths.length > 0;
  const regexReferenceCount = report?.regexCount ?? 0;

  const namespaceSegment = useMemo(
    () => report?.segments.find((segment) => segment.pathLabel === '$module.namespace') ?? null,
    [report],
  );
  const postprocessReferences = useMemo(
    () => report?.regexRules.filter((reference) => reference.runtimePostprocess === true) ?? [],
    [report],
  );
  const runtimeDisplayReferences = useMemo(
    () => report?.regexRules.filter((reference) => reference.dynamicDisplay === true && reference.runtimePostprocess !== true) ?? [],
    [report],
  );
  const staticRegexReferences = useMemo(
    () => report?.regexRules.filter((reference) => !reference.dynamicDisplay && reference.runtimePostprocess !== true) ?? [],
    [report],
  );
  const staticRegexProblemCount = useMemo(() => staticRegexReferences.filter((reference) => (
    !reference.dynamicDisplay && reference.originalMatches !== reference.draftMatches && reference.forcePassed !== true
  )).length, [staticRegexReferences]);

  const filteredCandidates = useMemo(() => {
    if (!report) return [];
    const normalized = query.trim().toLocaleLowerCase();
    return report.portraitCandidates.filter((candidate) => (
      !normalized || [candidate.ownerId, ...candidate.names, ...candidate.missingAliases]
        .some((value) => value.toLocaleLowerCase().includes(normalized))
    ));
  }, [query, report]);

  const syntaxIssues = useMemo(() => report?.issues.filter((issue) => issue.kind === 'syntax') ?? [], [report]);
  const namespaceIssues = useMemo(() => report?.issues.filter((issue) => issue.kind === 'namespace') ?? [], [report]);
  const namespaceBlocked = namespaceIssues.some((issue) => issue.blocking);
  const namespaceTarget = (namespaceSegment?.finalText || namespaceSegment?.translatedText || '').trim();
  const namespaceConfirmed = namespaceSegment?.reviewStatus === 'approved' && Boolean(namespaceTarget);

  function openNamespaceConfirmation(): void {
    setNamespaceDraft(namespaceTarget || namespaceSegment?.sourceText || '');
    setNamespaceDialogOpen(true);
  }

  async function confirmNamespace(): Promise<void> {
    const target = namespaceDraft.trim();
    if (!target) {
      onPreviewError(new Error('请填写确认后的模块命名空间。'));
      return;
    }
    setNamespaceSaving(true);
    try {
      await onConfirmNamespace(target);
      setNamespaceDialogOpen(false);
    } catch (error) {
      onPreviewError(error);
    } finally {
      setNamespaceSaving(false);
    }
  }
  const luaControlReferences = useMemo(
    () => report?.controlReferences.filter((reference) => reference.kind === 'lua') ?? [],
    [report],
  );
  useEffect(() => {
    if (!report) return;
    const drafts: Record<string, string> = {};
    report.issues.forEach((issue) => {
      if (issue.kind === 'syntax') drafts[`${issue.kind}:${issue.pathLabel}:${issue.line ?? 0}`] = issue.draftLine ?? '';
    });
    const previous = syntaxBases.current;
    syntaxBases.current = drafts;
    setSyntaxLineDrafts((current) => Object.fromEntries(Object.entries(drafts).map(([key, value]) => [key, reconcileTextDraft(current[key], previous[key], value)])));
  }, [report?.generatedAt]);
  function focusSyntaxEditor(): void {
    setPanel('overview');
    if (!report) return;
    const focusPath = reviewFocus?.pathLabel;
    const focusLine = reviewFocus?.line;
    if (!focusPath) return;
    const syntaxIndex = syntaxIssues.findIndex((issue) => issue.kind === 'syntax'
      && issue.pathLabel === focusPath
      && (!focusLine || issue.line === focusLine));
    if (syntaxIndex < 0) {
      return;
    }
    window.setTimeout(() => {
      const element = document.getElementById(`lua-syntax-snippet-${syntaxIndex}`);
      if (element instanceof HTMLDetailsElement) element.open = true;
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      element?.querySelector('textarea')?.focus();
    }, 0);
  }

  useEffect(() => {
    if (!reviewFocus || !report) return;
    setPanel('overview');
    const syntaxIndex = syntaxIssues.findIndex((issue) => issue.kind === 'syntax'
      && issue.pathLabel === reviewFocus.pathLabel
      && (!reviewFocus.line || issue.line === reviewFocus.line));
    if (syntaxIndex < 0) return;
    window.setTimeout(() => {
      const element = document.getElementById(`lua-syntax-snippet-${syntaxIndex}`);
      if (element instanceof HTMLDetailsElement) element.open = true;
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 0);
  }, [reviewFocus, report?.generatedAt, syntaxIssues]);

  async function saveSyntaxLine(issue: LuaManagementReport['issues'][number], issueKey: string, editedLine?: string): Promise<boolean> {
    if (savingSyntaxKey) return false;
    const line = issue.line;
    const pathJson = issue.pathJson;
    if (!pathJson || !line) {
      onPreviewError(new Error('该语法错误缺少可定位的 Lua 路径或行号，请刷新诊断。'));
      return false;
    }
    const replacement = editedLine ?? syntaxLineDrafts[issueKey] ?? issue.draftLine ?? '';
    setSavingSyntaxKey(issueKey);
    setSyntaxSaveMessage(null);
    setSyntaxSavePath(issue.pathLabel);
    try {
      const result = await onSaveLuaSyntaxLine(pathJson, line, replacement, issue.draftLine);
      const nextIssue = result.remainingSyntaxIssues?.[0] as { line?: number } | undefined;
      setSyntaxSaveMessage(result.syntaxOk
        ? `第 ${line} 行已保存，当前脚本语法校验通过。正在刷新其他诊断。`
        : `第 ${line} 行已保存；${nextIssue?.line === line ? "该行仍有语法问题" : `下一处语法错误在第 ${nextIssue?.line ?? "?"} 行`}。正在刷新诊断，这不代表保存失败。`);
      return true;
    } catch (error) {
      setSyntaxSaveMessage(`保存失败：${error instanceof Error ? error.message : String(error)}`);
      onPreviewError(error);
      return false;
    } finally {
      setSavingSyntaxKey(null);
    }
  }

  async function openRouterPreview() {
    setRouterPreviewLoading(true);
    try {
      const preview = await onPreviewRouterRepair();
      setRouterPreview(preview);
      setRouterDrafts(Object.fromEntries(preview.changes.map((change, index) => [routerChangeKey(change, index), change.after])));
      setEditingRouterChange(null);
    } catch (error) {
      onPreviewError(error);
    } finally {
      setRouterPreviewLoading(false);
    }
  }

  async function applyRouterPreview() {
    if (!routerPreview || editingRouterChange !== null) return;
    setRouterApplying(true);
    try {
      const changes = routerPreview.changes.map((change, index) => ({
        ...change,
        after: routerDrafts[routerChangeKey(change, index)] ?? change.after,
      }));
      const saved = await onApplyRouterRepair(changes);
      if (saved === false) return;
      setRouterPreview(null);
      setRouterDrafts({});
    } finally {
      setRouterApplying(false);
    }
  }

  function beginRouterEdit(index: number, value: string, peer: string) {
    setEditingRouterChange(index);
    setRouterEditValue(changedSection(value, peer));
  }

  function cancelRouterEdit() {
    setEditingRouterChange(null);
    setRouterEditValue('');
  }

  function saveRouterEdit(change: PortraitRouterRepairChange, index: number) {
    const current = routerDrafts[routerChangeKey(change, index)] ?? change.after;
    setRouterDrafts((drafts) => ({ ...drafts, [routerChangeKey(change, index)]: replaceChangedSection(current, change.before, routerEditValue) }));
    cancelRouterEdit();
  }

  function updateRegexRule(pathLabel: string, patch: Partial<RegexCoverageRule>) {
    setRegexPreview((current) => current ? {
      ...current,
      rules: current.rules.map((rule) => rule.pathLabel === pathLabel ? { ...rule, ...patch } : rule),
    } : current);
  }

  useEffect(() => () => {
    regexSessionRef.current += 1;
    regexCoverageQueueRef.current = [];
    regexCoverageControllersRef.current.forEach((controller) => controller.abort());
    regexEditorAbortRef.current?.abort();
  }, []);

  async function openRegexPreview() {
    if (regexPreviewLoading) return;
    const session = ++regexSessionRef.current;
    regexCoverageControllersRef.current.forEach((controller) => controller.abort());
    setRegexPreviewLoading(true);
    try {
      const preview = await onPreviewRegexCoverage();
      if (session !== regexSessionRef.current) return;
      setRegexPreview({
        ...preview,
        rules: preview.rules.map((rule) => ({ ...rule, status: 'pending' as RegexCoverageRuleStatus })),
      });
      setRegexCurrentPaths([]);
      setRegexQueuedPaths([]);
      regexCoverageQueueRef.current = [];
      regexCoverageControllersRef.current.clear();
      regexCoverageInFlightRef.current = 0;
      setRegexCoverageDrafts(Object.fromEntries(preview.rules.map((rule) => [rule.pathLabel, rule.pattern])));
      setRegexCoverageTests({});
    } catch (error) {
      onPreviewError(error);
    } finally {
      setRegexPreviewLoading(false);
    }
  }

  function syncRegexCoverageActivity() {
    setRegexCurrentPaths([...regexCoverageControllersRef.current.keys()]);
    setRegexQueuedPaths(regexCoverageQueueRef.current.map((entry) => entry.pathLabel));
  }

  function drainRegexCoverageQueue() {
    while (regexCoverageInFlightRef.current < regexConcurrencyLimit && regexCoverageQueueRef.current.length) {
      const next = regexCoverageQueueRef.current.shift();
      if (!next) break;
      const controller = new AbortController();
      const session = regexSessionRef.current;
      regexCoverageInFlightRef.current += 1;
      regexCoverageControllersRef.current.set(next.pathLabel, controller);
      updateRegexRule(next.pathLabel, { status: 'processing', error: undefined });
      syncRegexCoverageActivity();
      void (async () => {
        try {
          const result = await onAnalyzeRegexRule(next.pathLabel, controller.signal, next.pattern);
          if (session !== regexSessionRef.current) return;
          if (controller.signal.aborted) {
            updateRegexRule(next.pathLabel, { status: 'cancelled' });
            return;
          }
          updateRegexRule(next.pathLabel, {
            status: result.status,
            proposals: result.proposals,
            changes: result.changes,
            validation: result.validation,
            candidatePattern: result.candidatePattern,
            modelContext: result.modelContext,
            error: result.message,
          });
          if (result.candidatePattern) {
            setRegexCoverageDrafts((drafts) => ({ ...drafts, [next.pathLabel]: result.candidatePattern! }));
          }
        } catch (error) {
          if (session !== regexSessionRef.current) return;
          updateRegexRule(next.pathLabel, {
            status: controller.signal.aborted ? 'cancelled' : 'failed',
            error: controller.signal.aborted ? undefined : error instanceof Error ? error.message : String(error),
          });
        } finally {
          if (session === regexSessionRef.current) {
            regexCoverageControllersRef.current.delete(next.pathLabel);
            regexCoverageInFlightRef.current = Math.max(0, regexCoverageInFlightRef.current - 1);
            syncRegexCoverageActivity();
            drainRegexCoverageQueue();
          }
        }
      })();
    }
    syncRegexCoverageActivity();
  }

  function queueRegexCoverageAnalysis(rule: RegexCoverageRule) {
    const pattern = (regexCoverageDrafts[rule.pathLabel] ?? rule.candidatePattern ?? rule.pattern);
    if (!pattern || regexCoverageControllersRef.current.has(rule.pathLabel) || regexCoverageQueueRef.current.some((entry) => entry.pathLabel === rule.pathLabel)) return;
    regexCoverageQueueRef.current.push({ pathLabel: rule.pathLabel, pattern });
    updateRegexRule(rule.pathLabel, { status: 'queued', error: undefined, validation: undefined });
    syncRegexCoverageActivity();
    drainRegexCoverageQueue();
  }

  function cancelRegexCoverageAnalysis(rule: RegexCoverageRule) {
    const queued = regexCoverageQueueRef.current.some((entry) => entry.pathLabel === rule.pathLabel);
    if (queued) {
      regexCoverageQueueRef.current = regexCoverageQueueRef.current.filter((entry) => entry.pathLabel !== rule.pathLabel);
      updateRegexRule(rule.pathLabel, { status: 'cancelled', error: undefined });
      syncRegexCoverageActivity();
      return;
    }
    regexCoverageControllersRef.current.get(rule.pathLabel)?.abort();
  }

  function cancelAllRegexCoverageAnalysis() {
    regexCoverageControllersRef.current.forEach((controller) => controller.abort());
    const queuedPaths = new Set(regexCoverageQueueRef.current.map((entry) => entry.pathLabel));
    regexCoverageQueueRef.current = [];
    setRegexPreview((current) => current ? {
      ...current,
      rules: current.rules.map((rule) => (
        rule.status === 'processing' || rule.status === 'queued' || queuedPaths.has(rule.pathLabel)
          ? { ...rule, status: 'cancelled', error: undefined }
          : rule
      )),
    } : current);
    syncRegexCoverageActivity();
  }

  function openRegexEditor(reference: {
    pathLabel: string;
    fullPattern?: string;
    originalPattern?: string;
    originalMatches?: number;
    draftMatches?: number;
    originalSamples?: string[];
    draftSamples?: string[];
    forcePassed?: boolean;
    runtimePostprocess?: boolean;
    out?: string;
  }) {
    setRegexEditorError('');
    const currentPattern = reference.fullPattern || '';
    if (!currentPattern) {
      onPreviewError(new Error('该规则缺少完整正则内容，请刷新诊断后重试。'));
      return;
    }
    setRegexEditor({
      pathLabel: reference.pathLabel,
      originalPattern: reference.originalPattern || currentPattern,
      currentPattern,
      sourceMatchCount: reference.originalMatches ?? 0,
      draftMatchCount: reference.draftMatches ?? 0,
      sourceSamples: reference.originalSamples ?? [],
      draftSamples: reference.draftSamples ?? [],
      forcePassed: reference.forcePassed === true,
      runtimePostprocess: reference.runtimePostprocess === true,
      currentOutput: reference.out ?? '',
    });
    setRegexEditorPattern(currentPattern);
    setRegexEditorOutput(reference.out ?? '');
    setRegexEditorForcePass(reference.forcePassed === true);
    setRegexEditorTest(null);
    setRegexEditorCandidateNotice(null);
  }

  async function testManualRegex() {
    if (!regexEditor || regexEditorTesting || regexEditorSaving || regexEditorAnalyzing) return;
    setRegexEditorTesting(true);
    setRegexEditorError('');
    try {
      setRegexEditorTest(await onTestRegexRule(regexEditor.pathLabel, regexEditorPattern));
    } catch (error) {
      setRegexEditorError(error instanceof Error ? error.message : String(error));
      onPreviewError(error);
    } finally {
      setRegexEditorTesting(false);
    }
  }

  async function saveManualRegex() {
    if (!regexEditor || regexEditorSaving || regexEditorTesting || regexEditorAnalyzing) return;
    setRegexEditorSaving(true);
    setRegexEditorError('');
    try {
      const output = regexEditor.runtimePostprocess ? regexEditorOutput : undefined;
      const result = await onSaveRegexRule(
        regexEditor.pathLabel,
        regexEditorPattern,
        regexEditor.currentPattern,
        regexEditor.runtimePostprocess ? false : regexEditorForcePass,
        output,
        regexEditor.runtimePostprocess ? regexEditor.currentOutput : undefined,
      );
      setRegexEditor((current) => current ? {
        ...current,
        currentPattern: result.pattern,
        sourceMatchCount: result.validationSourceMatchCount ?? result.sourceMatchCount,
        draftMatchCount: result.validationDraftMatchCount ?? result.draftMatchCount,
        sourceSamples: current.sourceSamples,
        draftSamples: result.draftSamples,
        forcePassed: result.forcePassed,
        currentOutput: result.out ?? current.currentOutput,
      } : current);
      setRegexEditorPattern(result.pattern);
      if (result.out !== undefined) setRegexEditorOutput(result.out);
      setRegexEditorForcePass(result.forcePassed);
      setRegexEditorTest(null);
      setRegexEditorCandidateNotice(regexSaveState(result).message);
    } catch (error) {
      setRegexEditorError(error instanceof Error ? error.message : String(error));
      if (error instanceof ApiError && error.status === 409) {
        setRegexEditor((current) => current ? regexConflictBaseline(current, error.payload) : current);
        setRegexEditorError('规则或替换输出已被其他操作更新。最新已保存内容已显示在上方；你的编辑已保留，请对照、测试后再保存。');
      }
      onPreviewError(error);
    } finally {
      setRegexEditorSaving(false);
    }
  }

  async function analyzeManualRegex() {
    if (!regexEditor || regexEditorAnalyzing || regexEditorSaving || regexEditorTesting) return;
    const controller = new AbortController();
    regexEditorAbortRef.current = controller;
    setRegexEditorAnalyzing(true);
    setRegexEditorError('');
    try {
      const result = await onAnalyzeRegexRule(regexEditor.pathLabel, controller.signal, regexEditorPattern);
      if (controller.signal.aborted) return;
      const candidatePattern = result.candidatePattern;
      if (!candidatePattern) {
        setRegexEditorTest(null);
        return;
      }
      setRegexEditorPattern(candidatePattern);
      setRegexEditorForcePass(false);
      setRegexEditorTest(null);
      setRegexEditorCandidateNotice('模型已返回候选规则并填入输入框；请人工修改后测试匹配，再保存到草稿。');
    } catch (error) {
      if (!controller.signal.aborted) {
        setRegexEditorError(error instanceof Error ? error.message : String(error));
        onPreviewError(error);
      }
    } finally {
      if (regexEditorAbortRef.current === controller) regexEditorAbortRef.current = null;
      setRegexEditorAnalyzing(false);
    }
  }

  function cancelManualRegexAnalysis() {
    regexEditorAbortRef.current?.abort();
  }

  async function testRegexCoverageRule(rule: RegexCoverageRule) {
    const pattern = regexCoverageDrafts[rule.pathLabel] ?? rule.candidatePattern ?? rule.pattern;
    if (!pattern || rule.status === 'queued' || rule.status === 'processing' || regexCoverageTestingPath !== null || regexCoverageSavingPath !== null) return;
    setRegexCoverageTestingPath(rule.pathLabel);
    updateRegexRule(rule.pathLabel, { error: undefined });
    try {
      const result = await onTestRegexRule(rule.pathLabel, pattern);
      setRegexCoverageTests((tests) => ({ ...tests, [rule.pathLabel]: result }));
    } catch (error) {
      updateRegexRule(rule.pathLabel, { error: error instanceof Error ? error.message : String(error) });
      onPreviewError(error);
    } finally {
      setRegexCoverageTestingPath(null);
    }
  }

  async function saveRegexCoverageRule(rule: RegexCoverageRule) {
    const pattern = regexCoverageDrafts[rule.pathLabel] ?? rule.candidatePattern ?? rule.pattern;
    if (!pattern || rule.status === 'queued' || rule.status === 'processing' || regexCoverageTestingPath !== null || regexCoverageSavingPath !== null) return;
    setRegexCoverageSavingPath(rule.pathLabel);
    updateRegexRule(rule.pathLabel, { error: undefined });
    try {
      const result = await onSaveRegexRule(rule.pathLabel, pattern, rule.pattern, false);
      const savedState = regexSaveState(result);
      const { passed } = savedState;
      updateRegexRule(rule.pathLabel, {
        pattern: result.pattern,
        candidatePattern: result.pattern,
        sourceMatchCount: savedState.source,
        draftMatchCount: savedState.draft,
        sourceSamples: result.sourceSamples,
        draftSamples: result.draftSamples,
        status: savedState.status,
        validation: {
          passed,
          sourceMatchCount: savedState.source,
          draftMatchCount: savedState.draft,
          dynamicDisplay: result.dynamicDisplay,
          runtimePostprocess: result.runtimePostprocess,
          message: savedState.message,
        },
      });
      setRegexCoverageDrafts((drafts) => ({ ...drafts, [rule.pathLabel]: result.pattern }));
      setRegexCoverageTests((tests) => {
        const next = { ...tests };
        delete next[rule.pathLabel];
        return next;
      });
    } catch (error) {
      updateRegexRule(rule.pathLabel, { error: error instanceof Error ? error.message : String(error) });
      if (error instanceof ApiError && error.status === 409 && typeof error.payload.currentPattern === 'string') {
        updateRegexRule(rule.pathLabel, { pattern: error.payload.currentPattern, error: '规则已更新，当前编辑已保留。请核对最新基线后再保存。' });
      }
      onPreviewError(error);
    } finally {
      setRegexCoverageSavingPath(null);
    }
  }

  if (!report && loading) {
    return <section className="lua-management-section"><div className="table-empty">正在读取脚本诊断信息…</div></section>;
  }
  if (!report) {
    return <section className="lua-management-section"><div className="table-empty">暂时无法读取脚本诊断信息。<Button variant="outline" onClick={onRefresh}>重新读取诊断</Button></div></section>;
  }

  return (
    <section className="lua-management-section">
      <header className="lua-management-header">
        <div>
          <span className="section-kicker">RisuAI / Lua</span>
          <h1>脚本与聊天后处理</h1>
          <p>选择工作区处理脚本；路径列表与代码各自滚动。</p>
        </div>
        <div className="lua-management-actions">
          <Button variant="outline" onClick={onRefresh} disabled={loading || editingChange}>
            <RefreshCw className={loading ? 'spin' : ''} size={16} />刷新诊断
          </Button>
          <Button variant="outline" disabled={editingChange} onClick={() => setPanel('changes')}><Code2 size={16} />脚本编辑</Button>
        </div>
      </header>

      <div className="lua-work-summary" aria-label="脚本处理概览">
        <div className={report.blockerCount ? 'blocking' : ''}><span>导出阻断</span><strong>{report.blockerCount}</strong><small>{report.warningCount} 条提醒</small></div>
        <div className={namespaceBlocked ? 'blocking' : namespaceIssues.length ? 'attention' : namespaceSegment ? 'ready' : ''}><span>命名空间</span><strong>{namespaceSegment ? 1 : 0}</strong><small>{namespaceConfirmed ? (report?.namespaceHandling === 'preserved' ? '已确认保留原文' : '已人工修改并同步') : namespaceBlocked ? '待人工检查' : namespaceIssues.length ? '待回验' : namespaceSegment ? '已同步' : '未检测到'}</small></div>
        <div className={postprocessReferences.length ? 'attention' : ''}><span>聊天后处理</span><strong>{postprocessReferences.length}</strong><small>生成回复后执行</small></div>
        <div className={staticRegexProblemCount ? 'blocking' : ''}><span>静态正则</span><strong>{staticRegexReferences.length}</strong><small>{staticRegexProblemCount ? `${staticRegexProblemCount} 条待处理` : '命中已校验'}</small></div>
      </div>

      <div className="lua-workspace-tabs" role="tablist" aria-label="脚本管理工作区">
        {([
          ['overview', '诊断与修复', report.blockerCount],
          ['changes', '脚本编辑', luaSources.length],
          ['regex', '正则规则', report.regexRules.length],
          ['aliases', '名称与别名', report.portraitCandidateCount],
        ] as const).map(([id, label, count]) => <button type="button" role="tab" id={`lua-tab-${id}`} aria-controls={`lua-pane-${id}`} aria-selected={panel === id}
          key={id} disabled={editingChange} onClick={() => setPanel(id)}>{label}<span>{count}</span></button>)}
      </div>
      {editingChange && <p className="lua-inline-save-message">正在编辑代码行，保存或取消后可切换路径与工作区。</p>}

      {reviewFocus && <div className="lua-focus-alert" role="status">
        <div><strong>已过滤保存校验错误行</strong><span>{reviewFocus.pathLabel}{reviewFocus.originalMatches != null && reviewFocus.draftMatches != null ? ` · 匹配数 ${reviewFocus.originalMatches} → ${reviewFocus.draftMatches}` : ''}{reviewFocus.line ? ` · 第 ${reviewFocus.line} 行，第 ${reviewFocus.column ?? '?'} 列` : ''}</span><p>{reviewFocus.problem}</p>{reviewFocus.sourceLine && <code className="lua-focus-code-line">原始代码：{reviewFocus.sourceLine}</code>}{reviewFocus.draftLine && <code className="lua-focus-code-line current">当前稿：{reviewFocus.draftLine}</code>}<p><b>修正方案：</b>{reviewFocus.fixSuggestion}</p>{reviewFocus.line && <Button type="button" variant="outline" className="lua-locate-button" onClick={() => focusSyntaxEditor()}><Code2 size={14} />定位到 Lua 编辑器</Button>}</div>
        <Button variant="outline" size="icon" title="关闭错误提示" aria-label="关闭错误提示" onClick={onClearReviewFocus}><X size={15} /></Button>
      </div>}

      {regexEditor && <RegexEditorDialog
        editor={regexEditor}
        pattern={regexEditorPattern}
        output={regexEditorOutput}
        forcePass={regexEditorForcePass}
        test={regexEditorTest}
        candidateNotice={regexEditorCandidateNotice}
        error={regexEditorError}
        analyzing={regexEditorAnalyzing}
        testing={regexEditorTesting}
        saving={regexEditorSaving}
        onClose={() => setRegexEditor(null)}
        onCancelAnalysis={cancelManualRegexAnalysis}
        onPatternChange={(value) => { setRegexEditorPattern(value); setRegexEditorTest(null); setRegexEditorCandidateNotice(null); setRegexEditorError(''); }}
        onOutputChange={(value) => { setRegexEditorOutput(value); setRegexEditorTest(null); setRegexEditorCandidateNotice(null); setRegexEditorError(''); }}
        onForcePassChange={(value) => { setRegexEditorForcePass(value); setRegexEditorCandidateNotice(null); }}
        onAnalyze={() => void analyzeManualRegex()}
        onTest={() => void testManualRegex()}
        onSave={() => void saveManualRegex()}
      />}

      {regexPreview && <RegexCoverageDialog
        preview={regexPreview}
        currentPaths={regexCurrentPaths}
        queuedPaths={regexQueuedPaths}
        concurrencyLimit={regexConcurrencyLimit}
        running={regexRunning}
        drafts={regexCoverageDrafts}
        tests={regexCoverageTests}
        testingPath={regexCoverageTestingPath}
        savingPath={regexCoverageSavingPath}
        onClose={() => setRegexPreview(null)}
        onCancelAll={cancelAllRegexCoverageAnalysis}
        onDraftChange={(rule, value) => {
          setRegexCoverageDrafts((drafts) => ({ ...drafts, [rule.pathLabel]: value }));
          setRegexCoverageTests((tests) => { const next = { ...tests }; delete next[rule.pathLabel]; return next; });
          updateRegexRule(rule.pathLabel, { candidatePattern: value, status: rule.status === 'pending' ? 'pending' : 'returned', validation: undefined, error: undefined });
        }}
        onQueueAnalysis={queueRegexCoverageAnalysis}
        onCancelAnalysis={cancelRegexCoverageAnalysis}
        onTestRule={(rule) => void testRegexCoverageRule(rule)}
        onSaveRule={(rule) => void saveRegexCoverageRule(rule)}
      />}

      {namespaceDialogOpen && namespaceSegment && <NamespaceConfirmationDialog
        segment={namespaceSegment}
        currentValue={namespaceTarget}
        draft={namespaceDraft}
        saving={namespaceSaving}
        onDraftChange={setNamespaceDraft}
        onClose={() => setNamespaceDialogOpen(false)}
        onConfirm={() => void confirmNamespace()}
      />}

      {routerPreview && <RouterPreviewDialog
        preview={routerPreview}
        drafts={routerDrafts}
        applying={routerApplying}
        editingIndex={editingRouterChange}
        editValue={routerEditValue}
        onClose={() => setRouterPreview(null)}
        onBeginEdit={beginRouterEdit}
        onCancelEdit={cancelRouterEdit}
        onEditValueChange={setRouterEditValue}
        onSaveEdit={saveRouterEdit}
        onApply={() => void applyRouterPreview()}
      />}

      <div className="lua-primary-grid" hidden={panel !== 'overview' && panel !== 'regex'}>
        <section hidden={panel !== 'overview'} className="lua-panel lua-namespace-panel" id="lua-namespace-detection-detail">
          <div className="lua-panel-header">
            <div><h2>模块命名空间检查</h2><span>由你直接核对和修改；系统不会推断用途或自动生成译名</span></div>
            <ShieldCheck size={17} />
          </div>
          {namespaceSegment ? (
            <div className="lua-namespace-body">
              <div><span>原始名称</span><code>{namespaceSegment.sourceText}</code></div>
              <div><span>处理方式</span><strong>{namespaceConfirmed ? '人工确认' : '尚未人工检查'}</strong></div>
              <div><span>当前值</span><strong>{namespaceTarget || namespaceSegment.sourceText}</strong></div>
              <div><span>确认状态</span><em className={`lua-namespace-status ${namespaceSegment.reviewStatus}`}>{namespaceConfirmed ? (report?.namespaceHandling === 'preserved' ? '已确认保留' : '已确认修改') : '待检查'}</em></div>
              <div><span>检测结果</span><strong className={namespaceBlocked ? 'lua-namespace-problem' : namespaceIssues.length ? 'lua-namespace-warning' : 'lua-namespace-ok'}>{namespaceIssues[0]?.message || '当前名称与已识别的模块内部引用均已同步。'}</strong></div>
              <div className="lua-namespace-actions">
                <span>{namespaceConfirmed
                  ? '已由人工确认。需要改回原文或改成其他名称时，重新打开核对窗口即可。'
                  : '打开人工核对窗口后，保留原文或手动修改确认值。系统不判断这个字段是否可见，也不会跳转审核页。'}</span>
                <div className="lua-namespace-decision-buttons">
                  <Button type="button" variant="default" disabled={loading || namespaceSaving} onClick={openNamespaceConfirmation}><Check size={14} />{namespaceConfirmed ? '重新人工核对' : '人工核对并确认'}</Button>
                </div>
              </div>
            </div>
          ) : <div className="lua-simple-empty">当前模块未定义命名空间。</div>}
        </section>

        <section hidden={panel !== 'regex'} className="lua-panel lua-postprocess-panel">
          <div className="lua-panel-header">
            <div><h2>聊天后处理</h2><span>{postprocessReferences.length} 条 editoutput 规则</span></div>
            <Code2 size={17} />
          </div>
          <div className="lua-postprocess-list">
            {postprocessReferences.map((reference) => (
              <button type="button" className="lua-postprocess-row" key={reference.pathLabel} onClick={() => openRegexEditor(reference)}>
                <div className="lua-postprocess-rule"><code>{reference.pathLabel}</code><span>in</span><strong>{reference.fullPattern || reference.pattern}</strong></div>
                <div className="lua-postprocess-output"><span>out</span><code>{reference.out === '' ? '（空字符串：删除匹配内容）' : reference.out || '（未设置）'}</code></div>
                <Code2 size={15} />
              </button>
            ))}
            {!postprocessReferences.length && <div className="lua-simple-empty">没有聊天后处理规则。</div>}
          </div>
        </section>
      </div>

      <div role="tabpanel" id="lua-pane-regex" aria-labelledby="lua-tab-regex" hidden={panel !== 'regex'}>
      <section className="lua-panel lua-static-regex-panel">
        <div className="lua-panel-header">
          <div><h2>静态正则校验</h2><span>仅显示可以在卡片文本中验证命中数的规则</span></div>
          <div className="lua-panel-header-actions">
            <Button variant="outline" onClick={() => void openRegexPreview()} disabled={loading || regexPreviewLoading || regexRunning || !regexReferenceCount}>
              {regexPreviewLoading ? <RefreshCw className="spin" size={14} /> : <ShieldCheck size={14} />}逐条分析
            </Button>
          </div>
        </div>
        <div className="lua-static-regex-list">
          {staticRegexReferences.map((reference) => {
            const mismatch = !reference.dynamicDisplay && reference.originalMatches !== reference.draftMatches && reference.forcePassed !== true;
            return <button type="button" className={`lua-static-regex-row${mismatch ? ' problem' : ''}`} key={reference.pathLabel} onClick={() => openRegexEditor(reference)}>
              <code>{reference.pathLabel}</code><span>{reference.fullPattern || reference.pattern}</span><em>{mismatch ? `命中异常：${reference.originalMatches} → ${reference.draftMatches}` : reference.forcePassed ? `已豁免：${reference.originalMatches} → ${reference.draftMatches}` : reference.dynamicDisplay ? '动态展示规则' : '命中已保持'}</em><ArrowRight size={14} />
            </button>;
          })}
          {!staticRegexReferences.length && <div className="lua-simple-empty">本模块的正则均在回复生成后执行，因此不显示静态命中校验。</div>}
        </div>
      </section>

      <LuaRuntimeRegexList references={runtimeDisplayReferences} onOpen={openRegexEditor} />
      <ScriptChanges mode="regex" changes={regexComparisons} regexRules={report.regexRules} onOpenRegex={openRegexEditor} loading={loading} />
      </div>

      <div role="tabpanel" id="lua-pane-overview" aria-labelledby="lua-tab-overview" hidden={panel !== 'overview'}>
      <LuaDetectionGrid
        report={report}
        syntaxIssues={syntaxIssues}
        luaControlReferences={luaControlReferences}
        runtimeDisplayReferences={runtimeDisplayReferences}
        loading={loading}
        routerPreviewLoading={routerPreviewLoading}
        onScan={onScan}
        onOpenRouterPreview={() => void openRouterPreview()}
        onOpenExport={onOpenExport}
        onNavigate={(id) => {
          setPanel(id === 'lua-runtime-regex-detection-detail' ? 'regex' : id === 'lua-portrait-detection-detail' ? 'aliases' : 'overview');
          window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
        }}
      />

      <LuaExportIssues report={report} onOpenRegex={openRegexEditor} />
      </div>
      <div role="tabpanel" id="lua-pane-aliases" aria-labelledby="lua-tab-aliases" hidden={panel !== 'aliases'}>
        <LuaPortraitCandidates
          report={report}
          filteredCandidates={filteredCandidates}
          query={query}
          selectedOwnerId={selectedOwnerId}
          onQueryChange={setQuery}
          onSelectOwner={setSelectedOwnerId}
          onSaveAliases={onSaveAliases}
        />

      </div>

      <div hidden={panel !== 'overview'}>
      <LuaSyntaxDetails
        report={report}
        syntaxIssues={syntaxIssues}
        syntaxContextExpanded={syntaxContextExpanded}
        syntaxLineDrafts={syntaxLineDrafts}
        loading={loading}
        savingSyntaxKey={savingSyntaxKey}
        syntaxSaveMessage={syntaxSaveMessage}
        onSetDraft={(issueKey, value) => setSyntaxLineDrafts((drafts) => ({ ...drafts, [issueKey]: value }))}
        onToggleContext={(issueKey, expanded) => setSyntaxContextExpanded((current) => ({ ...current, [issueKey]: expanded }))}
        onSaveSyntaxLine={saveSyntaxLine}
      />

      </div>
      <div role="tabpanel" id="lua-pane-changes" aria-labelledby="lua-tab-changes" hidden={panel !== 'changes'}>
      {!report.scriptSources && !luaSources.length && report.sourceCount > 0 && <p className="lua-inline-save-message">当前服务尚未返回完整 Lua 代码，请更新后端后刷新诊断。</p>}
      <ScriptChanges mode="lua" changes={luaSources} loading={loading} savingKey={savingSyntaxKey} message={syntaxSaveMessage} messagePath={syntaxSavePath}
        onEditingChange={setEditingChange}
        onSaveLine={(change, line, replacement, expectedLine) => saveSyntaxLine({
          kind: 'syntax', pathLabel: change.pathLabel, pathJson: change.luaPathJson, line, draftLine: expectedLine,
          message: '', blocking: false, segmentIds: [],
        }, `${change.pathLabel}:line:${line}`, replacement)} />
      </div>

      <div className="lua-maintenance-row" hidden={panel !== 'overview'}>
        <Button variant="destructive" onClick={() => void onResetLuaDraft()} disabled={loading || !report.hasModule} title="仅恢复 Lua 模块草稿，不影响卡片正文和翻译结果"><RotateCcw size={16} />恢复原始 Lua 草稿</Button>
      </div>

      <div className="lua-footnote"><Code2 size={15} /><span>脚本管理页只处理脚本、正则和别名；可翻译文本统一在审核页修改，Lua 可在修改对比和语法问题中按真实代码行修改，保存后重新校验。</span></div>
    </section>
  );
}
