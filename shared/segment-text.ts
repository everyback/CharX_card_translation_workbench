export function effectiveTranslation(segment: {
  finalText?: string | null;
  translatedText?: string | null;
}): string {
  return segment.finalText?.trim() ? segment.finalText : (segment.translatedText ?? '');
}
