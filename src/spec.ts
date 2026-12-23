export interface ParsedSpec {
  readonly spec: string;
  readonly scope: readonly string[];
  readonly acceptanceCriteria: readonly string[];
  readonly dependsOn: readonly number[];
}

export type SpecValidationResult =
  | { readonly ok: true; readonly parsed: ParsedSpec }
  | { readonly ok: false; readonly errors: readonly string[] };

export interface SpecLimits {
  readonly minSpecChars: number;
  readonly minAcceptanceCriteria: number;
}

const HEADING_RE = /^##\s+(.+?)\s*$/;
const CHECKBOX_RE = /^\s*[-*]\s+\[[ xX]\]\s+(.+?)\s*$/;
const BULLET_PREFIX_RE = /^\s*[-*]\s+/;
const ISSUE_REF_RE = /#(\d+)/g;

function extractSections(body: string): Map<string, string> {
  const sections = new Map<string, string>();
  let currentKey: string | null = null;
  let buffer: string[] = [];
  let inFence = false;

  const flush = () => {
    if (currentKey !== null) {
      sections.set(currentKey, buffer.join('\n').trim());
    }
  };

  for (const rawLine of body.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*```/.test(rawLine)) {
      inFence = !inFence;
    }
    if (!inFence) {
      const match = HEADING_RE.exec(rawLine);
      if (match) {
        flush();
        currentKey = match[1]!.trim().toLowerCase();
        buffer = [];
        continue;
      }
    }
    if (currentKey !== null) {
      buffer.push(rawLine);
    }
  }
  flush();
  return sections;
}

function normalizeScopeEntry(raw: string): { value?: string; error?: string } {
  const cleaned = raw
    .replace(BULLET_PREFIX_RE, '')
    .trim()
    .replace(/^`+|`+$/g, '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');

  if (cleaned.length === 0) return {};
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned)) {
    return { error: `Scope path must be repo-relative, got "${cleaned}"` };
  }
  const parts = cleaned.split('/');
  if (parts.some((p) => p === '..')) {
    return { error: `Scope path must not contain "..", got "${cleaned}"` };
  }
  if (cleaned.endsWith('/')) {
    const dir = cleaned.replace(/\/+$/, '');
    return { value: dir.length > 0 ? `${dir}/**` : '**' };
  }
  return { value: cleaned || '.' };
}

export function parseAndValidateSpec(body: string, limits: SpecLimits): SpecValidationResult {
  const errors: string[] = [];
  const sections = extractSections(body);

  const specText = sections.get('spec') ?? '';
  const nonWsChars = specText.replace(/\s+/g, '').length;
  if (specText.length === 0) {
    errors.push('Missing required "## Spec" section.');
  } else if (nonWsChars < limits.minSpecChars) {
    errors.push(
      `"## Spec" is too brief (${nonWsChars} non-whitespace chars; minimum ${limits.minSpecChars}). Combine small tasks into a full vertical-slice spec.`,
    );
  }

  const scopeRaw = sections.get('scope') ?? '';
  const scope: string[] = [];
  if (scopeRaw.length === 0) {
    errors.push('Missing required "## Scope" section with repo-relative paths/globs.');
  } else {
    for (const line of scopeRaw.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.length === 0 || trimmed.startsWith('<!--')) continue;
      const normalized = normalizeScopeEntry(trimmed);
      if (normalized.error) {
        errors.push(normalized.error);
      } else if (normalized.value && !scope.includes(normalized.value)) {
        scope.push(normalized.value);
      }
    }
    if (scope.length === 0) {
      errors.push('"## Scope" must declare at least one repo-relative file or glob.');
    }
  }

  const acRaw = sections.get('acceptance criteria') ?? '';
  const acceptanceCriteria: string[] = [];
  if (acRaw.length === 0) {
    errors.push('Missing required "## Acceptance Criteria" section.');
  } else {
    for (const line of acRaw.split('\n')) {
      const m = CHECKBOX_RE.exec(line);
      if (m && m[1]!.trim().length > 0) {
        acceptanceCriteria.push(m[1]!.trim());
      }
    }
    if (acceptanceCriteria.length < limits.minAcceptanceCriteria) {
      errors.push(
        `"## Acceptance Criteria" requires at least ${limits.minAcceptanceCriteria} checklist items ("- [ ] ..."), found ${acceptanceCriteria.length}.`,
      );
    }
  }

  const dependsRaw = sections.get('depends on') ?? '';
  const depSet = new Set<number>();
  for (const m of dependsRaw.matchAll(ISSUE_REF_RE)) {
    const num = Number.parseInt(m[1]!, 10);
    if (Number.isInteger(num) && num > 0) depSet.add(num);
  }
  const dependsOn = [...depSet].sort((a, b) => a - b);

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    parsed: { spec: specText, scope, acceptanceCriteria, dependsOn },
  };
}
