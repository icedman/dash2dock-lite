'use strict';

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const pointer_wrapper = {
  get_position: () => {
    let [px, py] = global.get_pointer();
    return [{}, px, py];
  },
  warp: (screen, x, y) => {
    screen.simulated_pointer = [x, y];
  },
};

/**
 * Return a path in the user runtime directory (or a private temporary
 * directory when no runtime directory is available) with a unique name.
 * @param {*} path
 * @returns {string}
 */
let fallbackRuntimeDir = null;

export const tempPath = (path) => {
  let base = GLib.get_user_runtime_dir();
  if (!base) {
    if (!fallbackRuntimeDir) {
      fallbackRuntimeDir = GLib.Dir.make_tmp('dash2dock-lite-XXXXXX');
    }
    base = fallbackRuntimeDir;
  }
  const dir = GLib.build_filenamev([base, 'dash2dock-lite']);
  GLib.mkdir_with_parents(dir, 0o700);
  return GLib.build_filenamev([dir, GLib.path_get_basename(path)]);
};

export const parseCommandLine = function (cmd) {
  try {
    const [ok, argv] = GLib.shell_parse_argv(cmd);
    return ok ? argv : [];
  } catch (err) {
    return [];
  }
};

export const escapeDesktopValue = function (value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
};

export const quoteDesktopExecArg = function (value) {
  const arg = String(value)
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/`/g, '\\`')
    .replace(/\$/g, '\\$')
    .replace(/%/g, '%%');
  // The key file unescapes backslashes before the Exec parser sees them.
  return escapeDesktopValue(`"${arg}"`);
};

export const getPointer = () => {
  return pointer_wrapper;
};

export const warpPointer = (pointer, x, y, extension) => {
  pointer.warp(extension, x, y);
};

export const setTimeout = (func, delay, ...args) => {
  const wrappedFunc = () => {
    func.apply(this, args);
  };
  return GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, wrappedFunc);
};

export const setInterval = (func, delay, ...args) => {
  const wrappedFunc = () => {
    return func.apply(this, args) || true;
  };
  return GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, wrappedFunc);
};

export const clearTimeout = (id) => {
  GLib.source_remove(id);
};

export const clearInterval = (id) => {
  GLib.source_remove(id);
};

export const get_distance_sqr = (pos1, pos2) => {
  let a = pos1[0] - pos2[0];
  let b = pos1[1] - pos2[1];
  return a * a + b * b;
};

export const get_distance = (pos1, pos2) => {
  return Math.sqrt(get_distance_sqr(pos1, pos2));
};

export const isOverlapRect = (r1, r2) => {
  let [r1x, r1y, r1w, r1h] = r1;
  let [r2x, r2y, r2w, r2h] = r2;
  // are the sides of one rectangle touching the other?
  if (
    r1x + r1w >= r2x && // r1 right edge past r2 left
    r1x <= r2x + r2w && // r1 left edge past r2 right
    r1y + r1h >= r2y && // r1 top edge past r2 bottom
    r1y <= r2y + r2h
  ) {
    // r1 bottom edge past r2 top
    return true;
  }
  return false;
};

export const isInRect = (r, p, pad) => {
  let [x1, y1, w, h] = r;
  let x2 = x1 + w;
  let y2 = y1 + h;
  let [px, py] = p;
  return px + pad >= x1 && px - pad < x2 && py + pad >= y1 && py - pad < y2;
};

export const trySpawn = function (argv) {
  return new Promise((resolve, reject) => {
    try {
      const proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
      proc.wait_async(null, (p, res) => {
        try {
          p.wait_finish(res);
        } catch (err) {
          console.log(err);
        }
      });
      resolve();
    } catch (err) {
      reject(err);
    }
  });
};

export const trySpawnAndWait = function (argv) {
  return new Promise((resolve, reject) => {
    try {
      const proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
      proc.wait_async(null, (p, res) => {
        try {
          p.wait_finish(res);
          resolve(p.get_exit_status());
        } catch (err) {
          reject(err);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
};

export const loadFile = function (fn) {
  return new Promise((resolve, reject) => {
    if (typeof fn == 'string') {
      fn = Gio.File.new_for_path(fn);
    }
    if (fn.query_exists(null)) {
      fn.load_contents_async(null, (f, res) => {
        let [ok, contents] = f.load_contents_finish(res);
        if (!ok) {
          reject('unable to load file');
        }
        const decoder = new TextDecoder();
        let contentsString = decoder.decode(contents);
        resolve(contentsString);
      });
    } else {
      reject('file not found');
    }
  });
};
