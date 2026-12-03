'use strict';

import { createColorShaderEffect } from './shader_color_effect.js';

export const BlurEffect = createColorShaderEffect({
  GTypeName: 'D2DABlurEffect',
  shaderFile: 'blur_effect.glsl',
});
