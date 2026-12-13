export interface PresetRequestPreviewItem {
  index: number; type: string; role: string; text: string; toggleKey: string | null; unresolved: string[];
}
/** Template order only; runtime chat, scripts, token trimming and macros stay explicit. */
export function presetRequestPreview(preset: Record<string, unknown>): PresetRequestPreviewItem[] {
  if (!Array.isArray(preset.promptTemplate)) return [];
  return preset.promptTemplate.map((value, index) => {
    const item = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const text = typeof item.text === 'string' ? item.text : '';
    const toggleKey = text.match(/^\{\{#when::\{\{getglobalvar::(toggle_[^}]+)\}\}\}\}/u)?.[1] ?? null;
    const visible = toggleKey ? text.replace(/^\{\{#when::\{\{getglobalvar::toggle_[^}]+\}\}\}\}/u, '').replace(/\{\{\/when\}\}$/u, '') : text;
    return { index, type: String(item.type || 'unknown'), role: String(item.role || 'runtime'), text: visible, toggleKey,
      unresolved: [...new Set(visible.match(/\{\{[^{}]+\}\}/gu) || [])] };
  });
}
