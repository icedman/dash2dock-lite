'use strict';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { getDownloadsDir, getDocumentsDir } from './utils.js';

import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';

import { Clock } from './apps/clock.js';
import { Calendar } from './apps/calendar.js';

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');

// sync with animator
const CANVAS_SIZE = 120;
const DEBOUNCE_CHECK_TIMEOUT = 750;

class ServiceCounter {
  constructor(name, interval, callback, advance) {
    advance = advance || 0;
    this.name = name;
    this._interval = interval;
    this._ticks = advance == -1 ? interval : advance;
    this._callback = callback;
  }

  update(elapsed) {
    this._ticks += elapsed;
    if (this._ticks >= this._interval) {
      this._ticks -= this._interval;
      if (this._callback) {
        try {
          this._callback();
        } catch (e) {
          console.error(`d2da: service ${this.name} update`, e);
        }
      }
      return true;
    }
    return false;
  }
}

export const Services = class {
  enable() {
    this._cancellable = new Gio.Cancellable();
    this._mounts = {};
    this.trashApp = null;
    this.folderApps = {};
    this.mountApps = {};
    this._services = [
      new ServiceCounter('trash', 1000 * 15, this.checkTrash.bind(this)),
      new ServiceCounter(
        'clock',
        1000 * 60, // every minute
        // 1000 * 1, // every second
        () => {
          this.extension.docks.forEach((d) => {
            d._onClock();
          });
        },
        -1
      ),
      new ServiceCounter(
        'calendar',
        1000 * 60 * 15,
        () => {
          this.extension.docks.forEach((d) => {
            d._onCalendar();
          });
        },
        -1
      ),
      new ServiceCounter(
        'ping',
        1000 * 5,
        () => {
          // deferred stuff is required when .desktop entry if first created
          // check for deferred mounts
          this._commitMounts();

          // notifications
          this.checkNotifications();
        },
        0
      ),
    ];

    this._disableNotifications = 0;

    this._deferredMounts = [];
    this._volumeMonitor = Gio.VolumeMonitor.get();
    this._volumeMonitor.connectObject(
      'mount-added',
      this._onMountAdded.bind(this),
      'mount-removed',
      this._onMountRemoved.bind(this),
      this
    );

    this._trashDir = Gio.File.new_for_uri('trash:///');
    this._trashMonitor = this._trashDir.monitor(
      Gio.FileMonitorFlags.WATCH_MOVES,
      null
    );
    this._trashMonitor.connectObject(
      'changed',
      (fileMonitor, file, otherFile, eventType) => {
        switch (eventType) {
          case Gio.FileMonitorEvent.CHANGED:
          case Gio.FileMonitorEvent.CREATED:
          case Gio.FileMonitorEvent.MOVED_IN:
            return;
        }
        this.checkTrash();
      },
      this
    );

    this.setupDownloads();

    this._debounceCheckRecents();

    this.checkTrash();

    this.checkNotifications();

    this.checkMounts();
    this._commitMounts();
  }

  disable() {
    this._cancellable?.cancel();
    this._cancellable = null;
    this._downloadsMonitor?.cancel();
    this._downloadsMonitor?.disconnectObject(this);
    this._downloadsMonitor = null;
    this._services = [];
    this._volumeMonitor?.disconnectObject(this);
    this._volumeMonitor = null;
    this._trashMonitor?.cancel();
    this._trashMonitor?.disconnectObject(this);
    this._trashMonitor = null;
    this._trashDir = null;
    this.extension._loTimer?.cancel(this._debounceRecentsSeq);
    this.extension._loTimer?.cancel(this._debounceDownloadsSeq);
    this._debounceRecentsSeq = null;
    this._debounceDownloadsSeq = null;
    this._mounts = {};
    this.trashApp = null;
    this.folderApps = {};
    this.mountApps = {};
  }

  setupDownloads() {
    if (this._downloadsMonitor) {
      this._downloadsMonitor.cancel();
      this._downloadsMonitor.disconnectObject(this);
      this._downloadsMonitor = null;
    }
    if (!this.extension.downloads_icon) {
      this._downloadFiles = null;
      this._downloadFilesLength = 0;
      return;
    }
    this._downloadsUserDir = this.extension.downloads_path;
    let fn = this._downloadsUserDir
      ? Gio.File.new_for_path(this._downloadsUserDir)
      : null;
    if (!fn || !fn.query_exists(null)) {
      this._downloadsUserDir = null;
    }
    if (this._downloadsUserDir) {
      this._downloadsDir = Gio.File.new_for_path(this._downloadsUserDir);
    } else {
      // fallback
      this._downloadsDir = Gio.File.new_for_path(getDownloadsDir());
    }

    this._downloadsMonitor = this._downloadsDir.monitor(
      Gio.FileMonitorFlags.WATCH_MOVES,
      null
    );
    this._downloadsMonitor.connectObject(
      'changed',
      (fileMonitor, file, otherFile, eventType) => {
        switch (eventType) {
          case Gio.FileMonitorEvent.CHANGED:
          case Gio.FileMonitorEvent.CREATED:
            return;
        }
        this._debounceCheckDownloads();
      },
      this
    );

    this._debounceCheckDownloads();
  }

  _commitMounts() {
    if (this._deferredMounts && this._deferredMounts.length) {
      let mounts = [...this._deferredMounts];
      this._deferredMounts = [];
      mounts.forEach((m) => {
        this._onMountAdded(null, m);
      });
    }
  }

  _onMountAdded(monitor, mount) {
    if (!this.extension.mounted_icon) {
      return false;
    }

    this.last_mounted = mount;
    this.setupMountIcon(mount);
    this.extension.animate({ refresh: true });
    return true;
  }

  _onMountRemoved(monitor, mount) {
    let appname = this._getMountAppName(mount);
    delete this._mounts[appname];
    if (this.mountApps) {
      delete this.mountApps[appname];
    }
    this.extension.animate({ refresh: true });
  }

  update(elapsed) {
    this._services.forEach((s) => {
      try {
        s.update(elapsed);
      } catch (e) {
        console.error(`d2da: service ${s.name} update`, e);
      }
    });
  }

  _createAppInfoFromData(desktopContent) {
    const kf = new GLib.KeyFile();
    const length = new TextEncoder().encode(desktopContent).length;
    kf.load_from_data(desktopContent, length, GLib.KeyFileFlags.NONE);
    return (GioUnix?.DesktopAppInfo ?? Gio.DesktopAppInfo).new_from_keyfile(kf);
  }

  // Exec value for a desktop entry. Arguments may hold anything a volume label
  // or file name can (quotes, newlines, %), none of which may reach the parser.
  _desktopExec(argv) {
    return this._escapeDesktopValue(
      argv.map((a) => GLib.shell_quote(a).replace(/%/g, '%%')).join(' ')
    );
  }

  setupTrashIcon() {
    let open_app = 'nautilus --select';
    let content = `[Desktop Entry]\nVersion=1.0\nTerminal=false\nType=Application\nName=Trash\nExec=${open_app} trash:///\nIcon=user-trash\nStartupWMClass=trash-dash2dock-lite\nActions=trash;\n\n[Desktop Action trash]\nName=Empty Trash\nExec=gio trash --empty\nTerminal=false\n`;
    this.trashApp = this._createAppInfoFromData(content);
    return this.trashApp;
  }

  setupFolderIcon(name, title, icon, path) {
    let full_path = Gio.File.new_for_path(path).get_path();
    let open_exec = this._desktopExec(['nautilus', '--select', full_path]);

    let content = `[Desktop Entry]\nVersion=1.0\nTerminal=false\nType=Application\nName=${title}\nExec=${open_exec}\nIcon=${icon}\nStartupWMClass=${name}-dash2dock-lite\n`;
    let appInfo = this._createAppInfoFromData(content);
    if (!this.folderApps) {
      this.folderApps = {};
    }
    this.folderApps[name] = appInfo;
    return appInfo;
  }

  setupFolderIcons() {
    this.setupTrashIcon();
    this.setupFolderIcon(
      'downloads',
      'Downloads',
      'folder-downloads',
      getDownloadsDir()
    );
    this.setupFolderIcon(
      'documents',
      'Documents',
      'folder-documents',
      getDocumentsDir()
    );
  }

  _toSafeFileName(name) {
    return name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '_') // replace anything not allowed
      .replace(/_+/g, '_') // collapse multiple underscores
      .replace(/^_+|_+$/g, ''); // trim leading/trailing underscores
  }

  setupMountIcon(mount) {
    let label = this._escapeDesktopValue(this._getMountName(mount));
    let appname = this._getMountAppName(mount);
    let location = mount.get_default_location();
    let fullpath = location?.get_path() || location?.get_uri() || '';
    let icon = 'drive-harddisk-solidstate';
    if (mount.get_icon() && mount.get_icon().names) {
      icon =
        this.extension.lookup_icon_from_names(mount.get_icon().names) ?? icon;
    }
    let open_exec = this._desktopExec(['xdg-open', fullpath]);
    let unmount_exec = this._desktopExec([
      'gio',
      'mount',
      '-u',
      location?.get_uri() || fullpath,
    ]);

    // always rewrite: same root URI may come back with a new label/path
    let content = `[Desktop Entry]\nVersion=1.0\nTerminal=false\nType=Application\nName=${label}\nExec=${open_exec}\nIcon=${this._escapeDesktopValue(icon)}\nStartupWMClass=${appname.replace(
      /\.desktop$/,
      ''
    )}\nActions=unmount;\n\n[Desktop Action unmount]\nName=Unmount\nExec=${unmount_exec}\n`;

    let appInfo = this._createAppInfoFromData(content);
    if (!this.mountApps) {
      this.mountApps = {};
    }
    this.mountApps[appname] = appInfo;
    this._mounts[appname] = mount;
    return appInfo;
  }

  checkNotifications() {
    if (this._disableNotifications > 4) return;

    let sources = Main.messageTray.getSources();
    this._appNotices = this._appNotices || {};

    Object.keys(this._appNotices).forEach((k) => {
      this._appNotices[k].previous = this._appNotices[k].count;
      this._appNotices[k].count = 0;
    });

    let app_map = {
      'org.gnome.Evolution-alarm-notify.desktop': 'org.gnome.Calendar.desktop',
    };

    sources.forEach((source) => {
      let appId = null;
      if (source.app) {
        appId = source.app.get_id();
      }
      if (!appId && source._app) {
        appId = source._app.get_id();
      }
      if (!appId) {
        appId = source._appId;
      }
      if (!appId) {
        appId = '?';
      }

      // remap
      appId = app_map[appId] || appId;

      if (!this._appNotices[appId]) {
        this._appNotices[appId] = {
          count: 0,
          previous: 0,
          urgency: 0,
          source: source,
        };
      }
      this._appNotices[appId].count = source.count;
      this._appNotices[`${appId}`] = this._appNotices[appId];
      if (!appId.endsWith('desktop')) {
        this._appNotices[`${appId}.desktop`] = this._appNotices[appId];
      }
    });

    let hasUpdates = false;
    Object.keys(this._appNotices).forEach((k) => {
      if (this._appNotices[k].previous != this._appNotices[k].count) {
        hasUpdates = true;
      }
    });

    let update = {};
    Object.keys(this._appNotices).forEach((k) => {
      if (this._appNotices[k].count > 0) {
        update[k] = this._appNotices[k];
      }
    });
    this._appNotices = update;

    if (hasUpdates) {
      this.extension.animate({ refresh: true });
    }
  }

  _isCancelled(e) {
    return e?.matches && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
  }

  // A full Trash can take minutes; never delete from the compositor thread.
  emptyTrash() {
    const cancellable = this._cancellable;
    try {
      const proc = Gio.Subprocess.new(
        ['gio', 'trash', '--empty'],
        Gio.SubprocessFlags.NONE
      );
      proc.wait_async(cancellable ?? null, (p, res) => {
        try {
          p.wait_finish(res);
        } catch (e) {
          if (this._isCancelled(e)) return;
          console.error('d2da: services emptyTrash', e);
        }
        if (cancellable?.is_cancelled()) return;
        this.checkTrash();
        this.extension?.animate?.({ refresh: true });
      });
    } catch (e) {
      console.error('d2da: services emptyTrash', e);
    }
  }

  async checkTrash() {
    if (!this.extension.trash_icon || !this._trashDir) return;
    if (this._checkingTrash) return;

    this._checkingTrash = true;
    const cancellable = this._cancellable ?? null;
    let iter = null;
    try {
      iter = await this._trashDir.enumerate_children_async(
        Gio.FILE_ATTRIBUTE_STANDARD_NAME,
        Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_LOW,
        cancellable
      );
      const files = await iter.next_files_async(
        1,
        GLib.PRIORITY_LOW,
        cancellable
      );
      let prev = this.trashFull;
      this.trashFull = files.length > 0;
      if (prev != this.trashFull) {
        this.extension.animate({ refresh: true });
      }
    } catch (e) {
      if (!this._isCancelled(e)) {
        console.error('d2da: services checkTrash', e);
      }
    } finally {
      this._checkingTrash = false;
      iter?.close_async(GLib.PRIORITY_LOW, null).catch(() => {});
    }
  }

  async checkRecentFilesInFolder(path) {
    let maxs = [5, 8, 10, 12, 15, 20, 25];
    let max_recent_items = maxs[this.extension.max_recent_items || 0];
    let downloadFiles = [];
    let downloadFilesLength = 0;

    const cancellable = this._cancellable ?? null;
    let directory = Gio.File.new_for_path(path);
    let enumerator = null;
    try {
      enumerator = await directory.enumerate_children_async(
        [
          Gio.FILE_ATTRIBUTE_STANDARD_CONTENT_TYPE,
          Gio.FILE_ATTRIBUTE_STANDARD_NAME,
          Gio.FILE_ATTRIBUTE_STANDARD_ICON,
          Gio.FILE_ATTRIBUTE_TIME_MODIFIED,
        ].join(','),
        Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_LOW,
        cancellable
      );

      for (;;) {
        const infos = await enumerator.next_files_async(
          100,
          GLib.PRIORITY_LOW,
          cancellable
        );
        if (!infos.length) break;

        infos.forEach((fileInfo) => {
          let fileName = fileInfo.get_name();

          let icon = 'file';
          if (fileInfo.get_icon() && fileInfo.get_icon().names) {
            icon =
              this.extension.lookup_icon_from_names(
                fileInfo.get_icon().names
              ) ?? icon;
          }

          downloadFiles.push({
            index: 0,
            name: fileName,
            display: fileName,
            icon: icon,
            type: fileInfo.get_content_type() ?? '',
            path: GLib.build_filenamev([path, fileName]),
            date: fileInfo.get_attribute_uint64(
              Gio.FILE_ATTRIBUTE_TIME_MODIFIED
            ),
            fileInfo: fileInfo,
          });
        });
      }

      downloadFilesLength = downloadFiles.length;
      downloadFiles.sort((a, b) => b.date - a.date);

      downloadFiles.forEach((f, index) => {
        f.index = index;
      });

      downloadFiles.splice(max_recent_items);
      return [downloadFiles, downloadFilesLength];
    } catch (e) {
      if (!this._isCancelled(e)) {
        console.error('d2da: services checkRecentFilesInFolder', e);
      }
      return [[], 0];
    } finally {
      enumerator?.close_async(GLib.PRIORITY_LOW, null).catch(() => {});
    }
  }

  async checkRecents() {
    // NOT YET READY
  }

  _debounceCheckRecents() {
    if (this.extension._loTimer) {
      if (!this._debounceRecentsSeq) {
        this._debounceRecentsSeq = this.extension._loTimer.runDebounced(
          () => {
            this.checkRecents();
          },
          DEBOUNCE_CHECK_TIMEOUT,
          'debounceCheckRecents'
        );
      } else {
        this.extension._loTimer.runDebounced(this._debounceRecentsSeq);
      }
    }
  }

  async checkDownloads() {
    try {
      let path = this._downloadsDir?.get_path();
      if (!path) return;
      [this._downloadFiles, this._downloadFilesLength] =
        await this.checkRecentFilesInFolder(path);
    } catch (err) {
      if (
        this._cancellable?.is_cancelled() ||
        (err?.matches &&
          err.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
      ) {
        return;
      }
      console.error('d2da: services checkDownloads', err);
    }
  }

  _debounceCheckDownloads() {
    if (this.extension._loTimer) {
      if (!this._debounceDownloadsSeq) {
        this._debounceDownloadsSeq = this.extension._loTimer.runDebounced(
          () => {
            this.checkDownloads();
          },
          DEBOUNCE_CHECK_TIMEOUT,
          'debounceCheckDownloads'
        );
      } else {
        this.extension._loTimer.runDebounced(this._debounceDownloadsSeq);
      }
    }
  }

  // keyed by root URI so two volumes with the same name get separate items;
  // checksum keeps the file name / desktop id stable and filesystem-safe
  _getMountAppName(mount) {
    let uri = mount.get_root()?.get_uri() ?? this._getMountName(mount);
    let key = GLib.compute_checksum_for_string(
      GLib.ChecksumType.SHA1,
      uri,
      -1
    );
    return `mount-${key}-dash2dock-lite.desktop`;
  }

  _escapeDesktopValue(value) {
    return value
      .replace(/\\/g, '\\\\')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  }

  _getMountName(mount) {
    let name = mount.get_name();
    if (!name && mount.get_drive()) {
      name = mount.get_drive().get_name();
    }

    if (!name) {
      if (mount.get_volume()) {
        name = mount.get_volume().get_name();
      }
    }

    if (!name) {
      if (mount.get_default_location()) {
        name = mount.get_default_location().get_basename();
      }
    }

    return name || 'Volume';
  }

  checkMounts() {
    if (!this.extension.mounted_icon) {
      this._mounts = {};
      this.mountApps = {};
      return;
    }

    let mounts = this._volumeMonitor.get_mounts() || [];
    this.mounts = mounts;
    mounts.forEach((mount) => {
      this._deferredMounts.push(mount);
    });

    // added devices will subsequently be on mounted events
  }

  //! this is out of place - services should only do background process - no rendering
  updateIcon(item, settings) {
    if (!item) {
      return;
    }
    let icon = item._icon;
    if (!icon || !icon.icon_name) {
      return;
    }

    let { scaleFactor, iconSize, dock } = settings;

    // todo move dots and badges here?

    // the trash
    if (this.extension.trash_icon && icon.icon_name.startsWith('user-trash')) {
      let new_icon = this.trashFull ? 'user-trash-full' : 'user-trash';
      if (new_icon != icon.icon_name) {
        icon.icon_name = new_icon;
      }
    }

    // clock
    if (icon.icon_name == 'org.gnome.clocks') {
      if (this.extension.clock_icon) {
        let clock = item._clock;
        if (!clock) {
          clock = new Clock(CANVAS_SIZE, dock.extension._widgetStyle);
          dock._clock = clock;
          item._clock = clock;
          item._image = clock;
          // renderArea may be destroyed first (shell shutdown); drop the refs
          // so dock._cleanupIcon never touches a disposed clock
          clock.connect('destroy', () => {
            if (item._image === clock) item._image = null;
            if (item._clock === clock) item._clock = null;
            if (dock._clock === clock) dock._clock = null;
          });
          // item._appwell.first_child.add_child(clock);
          dock.renderArea.add_child(clock);
        }
        if (clock) {
          clock._icon = icon;
          clock.width = item._renderer.width * item._renderer.scaleX;
          clock.height = clock.width;
          // let toScale = item._scale;
          // clock.set_scale(toScale, toScale);
          let canvasScale = clock.width / (clock._canvas.width + 2);
          clock._canvas.set_scale(canvasScale, canvasScale);
          clock.x = item._renderer.x;
          clock.y = item._renderer.y;
          clock.opacity = item._renderer.opacity;
          clock.show();
          item._renderer.opacity = clock.shouldHideIcon() ? 0 : 255;
        }
      } else {
        let clock = item._clock;
        item._icon.visible = true;
        clock?.hide();
      }
    }

    // calender
    if (icon.icon_name == 'org.gnome.Calendar') {
      if (this.extension.calendar_icon) {
        let calendar = item._calendar;
        if (!calendar) {
          calendar = new Calendar(CANVAS_SIZE, dock.extension._widgetStyle);
          dock._calendar = calendar;
          item._calendar = calendar;
          item._image = calendar;
          calendar.connect('destroy', () => {
            if (item._image === calendar) item._image = null;
            if (item._calendar === calendar) item._calendar = null;
            if (dock._calendar === calendar) dock._calendar = null;
          });
          dock.renderArea.add_child(calendar);
        }
        if (calendar) {
          calendar._icon = icon;
          calendar.width = item._renderer.width * item._renderer.scaleX;
          calendar.height = calendar.width;
          // let toScale = item._scale;
          // calendar.set_scale(toScale, toScale);
          let canvasScale = calendar.width / (calendar._canvas.width + 2);
          calendar._canvas.set_scale(canvasScale, canvasScale);
          calendar.x = item._renderer.x;
          calendar.y = item._renderer.y;
          calendar.opacity = item._renderer.opacity;
          calendar.show();
          item._renderer.opacity = calendar.shouldHideIcon() ? 0 : 255;
        }
      } else {
        let calendar = item._calendar;
        item._icon.visible = true;
        calendar?.hide();
      }
    }
  }
};
