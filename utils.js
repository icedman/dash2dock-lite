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
 * Return a path in user runtime directory with a unique name
 * @param {*} path
 * @returns {string}
 */
export const tempPath = (path) => {
  const runtimeDir = GLib.get_user_runtime_dir() || GLib.get_tmp_dir();
  return GLib.build_filenamev([runtimeDir, `d2da-${path}`]);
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

// argv, never a command line: file names must not be parsed for quotes or flags
export const trySpawnArgv = function (argv) {
  return new Promise((resolve, reject) => {
    try {
      GLib.spawn_async(null, argv, null, GLib.SpawnFlags.SEARCH_PATH, null);
      resolve();
    } catch (err) {
      reject(err);
    }
  });
};

export const fileExplorerArgv = function (fileExplorer, path) {
  return [...GLib.shell_parse_argv(fileExplorer)[1], path];
};

export const getDownloadsDir = () => {
  return (
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ||
    GLib.build_filenamev([GLib.get_home_dir(), 'Downloads'])
  );
};

export const getDocumentsDir = () => {
  return (
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOCUMENTS) ||
    GLib.build_filenamev([GLib.get_home_dir(), 'Documents'])
  );
};

export const loadFile = function (fn) {
  return new Promise((resolve, reject) => {
    if (typeof fn == 'string') {
      fn = Gio.File.new_for_path(fn);
    }
    if (fn.query_exists(null)) {
      fn.load_contents_async(null, (f, res) => {
        try {
          let [ok, contents] = f.load_contents_finish(res);
          if (!ok) {
            reject(new Error('unable to load file'));
            return;
          }
          const decoder = new TextDecoder();
          let contentsString = decoder.decode(contents);
          resolve(contentsString);
        } catch (err) {
          reject(err);
        }
      });
    } else {
      reject(new Error('file not found'));
    }
  });
};
