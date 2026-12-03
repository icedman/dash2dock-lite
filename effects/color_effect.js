// Adapted from from Blur-My-Shell

'use strict';

import { createColorShaderEffect } from './shader_color_effect.js';

export const ColorEffect = createColorShaderEffect({
  GTypeName: 'D2DAColorShader',
  shaderFile: 'color_effect.glsl',
});
