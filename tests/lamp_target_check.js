// gjs -m tests/lamp_target_check.js — minimize target checks. Exits 1 on failure.
import System from 'system';

import { lampTarget } from '../lampTarget.js';

let failures = 0;
function check(actual, expected, msg) {
  const ok = actual.x === expected.x && actual.y === expected.y;
  print(`${ok ? 'ok  ' : 'FAIL'} ${msg} (${actual.x},${actual.y})`);
  if (!ok) {
    failures++;
  }
}

const monitor = { x: 100, y: 50, width: 1000, height: 800 };
// an icon of base size 48 magnified 2x: position is its scaled top-left
const icon = { x: 400, y: 700, width: 96, height: 96 };

check(lampTarget(icon, 'bottom', monitor), { x: 448, y: 850 }, 'bottom: centered on the magnified icon');
check(lampTarget(icon, 'top', monitor), { x: 448, y: 50 }, 'top: centered on the magnified icon');
check(lampTarget(icon, 'left', monitor), { x: 100, y: 748 }, 'left: centered on the magnified icon');
check(lampTarget(icon, 'right', monitor), { x: 1100, y: 748 }, 'right: centered on the magnified icon');

check(lampTarget(null, 'bottom', monitor), { x: 600, y: 850 }, 'no icon: middle of the bottom edge');
check(lampTarget(null, 'top', monitor), { x: 600, y: 50 }, 'no icon: middle of the top edge');
check(lampTarget(null, 'left', monitor), { x: 100, y: 450 }, 'no icon: middle of the left edge');
check(lampTarget(null, 'right', monitor), { x: 1100, y: 450 }, 'no icon: middle of the right edge');

const target = lampTarget(icon, 'bottom', monitor);
check({ x: target.width, y: target.height }, { x: 0, y: 0 }, 'target is a zero-size point');

System.exit(failures ? 1 : 0);
