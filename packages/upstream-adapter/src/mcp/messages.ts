import { UpstreamMcpError } from './errors.js';

export interface McpTool {
  readonly name: string;
  /** The arguments that must be given. */
  readonly required: readonly string[];
}

/**
 * `ok: false` means upstream refused or failed and said why. Both `value` and `reason` can hold
 * personal details, so never log them.
 */
export type ToolResult =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: string };

export type JsonObject = Readonly<Record<string, unknown>>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The answer itself is left out of the error, because it can hold personal details. */
export function notUnderstood(what: string): UpstreamMcpError {
  return new UpstreamMcpError('protocol', `Upstream gave an unexpected answer to ${what}`);
}

export function parseToolList(result: unknown): readonly McpTool[] {
  if (!isObject(result) || !Array.isArray(result['tools']))
    throw notUnderstood('listing its tools');
  return result['tools'].map((tool: unknown) => {
    const schema = isObject(tool) ? tool['inputSchema'] : undefined;
    const required = isObject(schema) ? (schema['required'] ?? []) : undefined;
    if (!isObject(tool) || typeof tool['name'] !== 'string' || !Array.isArray(required)) {
      throw notUnderstood('listing its tools');
    }
    return { name: tool['name'], required: required.map(String) };
  });
}

export function parseToolResult(tool: string, result: unknown): ToolResult {
  const content = isObject(result) ? result['content'] : undefined;
  const first: unknown = Array.isArray(content) ? content[0] : undefined;
  if (
    !isObject(result) ||
    typeof result['isError'] !== 'boolean' ||
    !isObject(first) ||
    typeof first['text'] !== 'string'
  ) {
    throw notUnderstood(tool);
  }
  if (result['isError']) return { ok: false, reason: first['text'] };
  try {
    return { ok: true, value: JSON.parse(first['text']) };
  } catch {
    // The parser's own message quotes the text.
    throw notUnderstood(tool);
  }
}
