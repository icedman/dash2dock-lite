// Adapted from from Blur-My-Shell

'use strict';

import { createColorShaderEffect } from './shader_color_effect.js';

export const TintEffect = createColorShaderEffect({
  GTypeName: 'D2DATintEffect',
  shaderFile: 'tint_effect.glsl',
});
