/**
 * Inspired by Aura's HU03 in-editor error hint concept:
 * Turns common UE Python / MCP errors into concise, actionable redirects
 * so LLM agents don't waste turns hallucinating non-existent UE Python APIs.
 */

interface HintRule {
  pattern: RegExp;
  build: (match: RegExpMatchArray, text: string) => string;
}

const RULES: HintRule[] = [
  {
    pattern: /(WidgetBlueprint|WidgetTree|UserWidget).*?(widget_tree|root_widget|design_size_mode)/i,
    build: () =>
      'Widget trees are not reliably editable via raw Python. Use UE 5.9 native CommonUIToolset / MVVMToolset / WidgetStaticAnalysisToolset via call_tool.',
  },
  {
    pattern: /(EdGraph|K2Node|BlueprintGraph)|Blueprint graphs? are not/i,
    build: () =>
      'Blueprint node graphs should not be mutated with raw Python. Use UE 5.9 native BlueprintToolsets via list_toolsets -> describe_toolsets -> call_tool.',
  },
  {
    pattern: /Material.*has no attribute ['"]expressions['"]/i,
    build: () =>
      'Material.expressions is not exposed directly in UE Python. Use unreal.MaterialEditingLibrary (create_material_expression, connect_material_property) or TextureGraphToolset.',
  },
  {
    pattern: /module ['"]unreal['"] has no attribute ['"](\w+)['"]/i,
    build: (m) =>
      `unreal.${m[1]} does not exist in UE 5.9 Python. Check Subsystem APIs (get_editor_subsystem) or inspect with dir(unreal) filtered by keyword instead of guessing class names.`,
  },
  {
    pattern: /Failed to find property ['"](\w+)['"](?: for attribute ['"]\w+['"] on ['"](\w+)['"])?/i,
    build: (m) =>
      `Property '${m[1]}'${m[2] ? ` on '${m[2]}'` : ''} was not found. Call obj.get_class().get_properties() or use get_editor_property() with the exact snake_case UE Python name.`,
  },
  {
    pattern: /Property ['"](\w+)['"].*is (protected|read-only)/i,
    build: (m) =>
      `Property '${m[1]}' is ${m[2]} in UE Python. Look for a dedicated EditorSubsystem/Library setter or mutate it via the corresponding UE 5.9 native Toolset.`,
  },
  {
    pattern: /is_dirty/i,
    build: () =>
      'To find unsaved UE assets use unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages() and get_dirty_map_packages().',
  },
  {
    pattern: /LiveCoding|Unable to start Live Coding|HotReload/i,
    build: () =>
      'Live Coding failed or is busy. Always run studio_request_compile first to confirm no bot is editing/in PIE, and check IsLiveCodingReady via LiveCodingToolset.',
  },
  {
    pattern: /ECONNREFUSED.*8000|fetch failed.*8000/i,
    build: () =>
      'UE 5.9 native MCP server is not listening on http://127.0.0.1:8000/mcp. Open Unreal Editor 5.9, verify ModelContextProtocol + AllToolsets plugins are enabled, and enable bAutoStartServer (or start it in Project Settings -> Model Context Protocol).',
  },
  {
    pattern: /modal|slow task|retryable/i,
    build: () =>
      'UE 5.9 MCP deferred the call because the editor is in a modal dialog or slow task (asset load/compile/import). Wait briefly and retry — do not kill the editor.',
  },
  {
    pattern: /Failed to convert parameter ['"](\w+)['"] when calling function ['"]([\w.]+)['"]/i,
    build: (m) =>
      `Parameter '${m[1]}' in ${m[2]} received the wrong type. Print help(unreal.${m[2]}) or check whether UE expects FVector/FRotator/FTransform/FName/SoftObjectPath.`,
  },
];

export function generateUeErrorHint(errorText: string): string | null {
  if (!errorText || typeof errorText !== 'string') return null;
  const hints: string[] = [];
  for (const rule of RULES) {
    const match = errorText.match(rule.pattern);
    if (match) {
      hints.push(rule.build(match, errorText));
    }
  }
  if (hints.length === 0) return null;
  const joined = hints.join(' | ');
  return joined.length > 600 ? `${joined.slice(0, 597)}...` : joined;
}
