// Factory for the small colour/blur shader effects used by the dock.
//
// The effects share the same implementation: a colour plus a blend amount
// written into uniforms.  The shader source is loaded from a .glsl file.

'use strict';

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

import {
  HAS_LEGACY_SHADER_API,
  applyShaderSource,
  staticSnippet,
  setFloatUniform,
} from './shader_effect_util.js';

export function createColorShaderEffect({ GTypeName, shaderFile }) {
  const EffectClass = class extends Clutter.ShaderEffect {
    _init(params = {}) {
      this._red = null;
      this._green = null;
      this._blue = null;
      this._blend = null;

      this._static = true;

      // initialize without color as a parameter
      const color = params.color;
      const path = params.path;
      delete params.color;
      delete params.path;

      super._init(params);

      this._shaderPath = path;

      // set shader color
      if (color) this.color = color;

      // load the shader as early as possible, but after super._init()
      if (path) this.preload(path);
    }

    preload(path) {
      if (this._shaderSource) return;

      applyShaderSource(this, path, shaderFile);
      this.update_enabled();
    }

    get red() {
      return this._red;
    }

    set red(value) {
      if (this._red !== value) {
        this._red = value;
        setFloatUniform(this, 'red', this._red - 1e-6);
      }
    }

    get green() {
      return this._green;
    }

    set green(value) {
      if (this._green !== value) {
        this._green = value;
        setFloatUniform(this, 'green', this._green - 1e-6);
      }
    }

    get blue() {
      return this._blue;
    }

    set blue(value) {
      if (this._blue !== value) {
        this._blue = value;
        setFloatUniform(this, 'blue', this._blue - 1e-6);
      }
    }

    get blend() {
      return this._blend;
    }

    set blend(value) {
      if (value > 0.5) {
        value *= 0.75;
        if (value < 0.5) {
          value = 0.5;
        }
      }
      if (this._blend !== value) {
        this._blend = value;
        setFloatUniform(this, 'blend', this._blend - 1e-6);
      }
      this.update_enabled();
    }

    set color(rgba) {
      const [r, g, b, a] = rgba;
      this.red = r;
      this.green = g;
      this.blue = b;
      this.blend = a;
    }

    get color() {
      return [this.red, this.green, this.blue, this.blend];
    }

    /// False set function, only cares about the color. Too hard to change.
    set(params) {
      this.color = params.color;
    }

    update_enabled() {
      this.set_enabled(this.blend > 0 && this._static);
    }

    vfunc_paint_target(paintNode = null, paintContext = null) {
      // On legacy Clutter the sampler must be pointed at texture unit 0
      // explicitly.  GNOME 51+ uses CoglSnippet shaders where the sampler
      // defaults to unit 0.
      if (HAS_LEGACY_SHADER_API)
        this.set_uniform_value('tex', 0);

      if (paintNode && paintContext)
        super.vfunc_paint_target(paintNode, paintContext);
      else if (paintNode) super.vfunc_paint_target(paintNode);
      else super.vfunc_paint_target();
    }

    vfunc_get_static_snippet() {
      return staticSnippet(this);
    }
  };

  // GJS rejects classes that declare a virtual function the parent class does
  // not define, so drop the vfunc before registering on legacy Clutter.
  if (HAS_LEGACY_SHADER_API)
    delete EffectClass.prototype.vfunc_get_static_snippet;

  return GObject.registerClass({ GTypeName }, EffectClass);
}
