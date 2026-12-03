// Adapted from from Blur-My-Shell
// Adapted from https://gist.github.com/yiwenl/1c2ce935e66b82c7df5f

'use strict';

import { createColorShaderEffect } from './shader_color_effect.js';

export const MonochromeEffect = createColorShaderEffect({
  GTypeName: 'D2DAMonochromeEffect',
  shaderFile: 'monochrome_effect.glsl',
});
