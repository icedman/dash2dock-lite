#!/usr/bin/env -S gjs -m

import Gtk from 'gi://Gtk?version=4.0';
import Gio from 'gi://Gio';

const limit = 40;
const outputPath = ARGV[0];

if (!outputPath) {
  throw new Error('usage: recents.js <output-path>');
}

const recents = Gtk.RecentManager.get_default();
const items = recents.get_items();
const entries = [];

for (let i = 0; i < limit && i < items.length; i++) {
  const item = items[i];
  if (!item.exists()) {
    continue;
  }

  try {
    const file = Gio.File.new_for_uri(item.get_uri());
    const filePath = file.get_path();
    if (!filePath) {
      continue;
    }
    const fileInfo = file.query_info(
      'standard::icon',
      Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
      null
    );
    const icon = fileInfo.get_icon()?.get_names()?.[0] ?? 'folder';
    entries.push({ path: filePath, icon });
  } catch (err) {
    console.error(err);
  }
}

const fn = Gio.File.new_for_path(outputPath);
const [, etag] = fn.replace_contents(
  JSON.stringify(entries),
  null,
  false,
  Gio.FileCreateFlags.REPLACE_DESTINATION,
  null
);
