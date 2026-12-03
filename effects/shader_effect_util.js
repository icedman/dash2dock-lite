// Shared helpers for Clutter shader effects.
//
// GNOME 51 replaced the old ClutterShaderEffect::set_shader_source() API with
// CoglSnippet based shaders.  Older shells (46-50) still use the legacy API, so
// the helpers below detect the running API and keep both paths working.

'use strict';

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

export const HAS_LEGACY_SHADER_API =
  typeof Clutter.ShaderEffect.prototype.set_shader_source === 'function';

export function loadShaderSource(extensionDir, filename) {
  const path = GLib.build_filenamev([extensionDir, 'effects', filename]);
  try {
    return Shell.get_file_contents_utf8_sync(path);
  } catch (e) {
    log(`[d2dl] error loading shader from ${path}: ${e}`);
    return null;
  }
}

// Splits a full fragment shader into its declarations and the body of main().
// The declarations become the CoglSnippet declarations and the body becomes its
// "post" code, which is inserted where cogl_color_out is available.
export function splitShaderSource(source) {
  const match = /void\s+main\s*\(\s*(?:void\s*)?\)\s*\{/.exec(source);
  if (!match) return null;

  const bodyStart = match.index + match[0].length;
  let depth = 1;
  let index = bodyStart;

  while (index < source.length && depth > 0) {
    const char = source[index];
    if (char === '{') depth++;
    else if (char === '}') depth--;
    index++;
  }

  if (depth !== 0) return null;

  return {
    declarations: source.slice(0, match.index).trim(),
    body: source.slice(bodyStart, index - 1).trim(),
  };
}

// Applies the shader to an effect instance.  On legacy shells this calls
// set_shader_source(); on GNOME 51+ it prepares the snippet that will be
// returned by vfunc_get_static_snippet().
export function applyShaderSource(effect, extensionDir, filename) {
  const source = loadShaderSource(extensionDir, filename);
  if (!source) return;

  effect._shaderSource = source;

  if (HAS_LEGACY_SHADER_API) {
    effect.set_shader_source(source);
  } else {
    const parts = splitShaderSource(source);
    if (!parts) {
      log(`[d2dl] unable to parse shader ${filename}`);
      return;
    }
    effect._shaderSnippet = Cogl.Snippet.new(
      Cogl.SnippetHook.FRAGMENT,
      parts.declarations,
      parts.body
    );
  }
}

export function staticSnippet(effect) {
  if (effect._shaderSnippet) return effect._shaderSnippet;

  return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, '', '');
}

export function setFloatUniform(effect, name, value) {
  const number = parseFloat(value);
  if (HAS_LEGACY_SHADER_API) effect.set_uniform_value(name, number);
  else effect.set_uniform_float(name, 1, [number]);
}
