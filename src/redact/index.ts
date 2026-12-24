// The redaction engine's public names. See README.md here for where the code came from.
export {
  CUSTOM_RULE_ID,
  redact,
  redactTexts,
  summarizeRedactions,
  type RedactionMatch,
  type RedactionRecord,
  type RedactionResult,
  type RedactOptions,
  type TextShape,
} from './redact.ts'
export { BUILT_IN_RULES, type RedactionRule } from './rules.ts'
export { jsonText, type JsonText } from './jsonShape.ts'
