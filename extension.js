/* extension.js
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: GPL-_queryDisplay2.0-or-later
 *
 */

('use strict');

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Fav from 'resource:///org/gnome/shell/ui/appFavorites.js';

import St from 'gi://St';
import Shell from 'gi://Shell';
import Graphene from 'gi://Graphene';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { loadFile } from './utils.js';

import { Timer } from './timer.js';
import { Style } from './style.js';
import { Dock } from './dock.js';
import { Services } from './services.js';
import { Integrations } from './integrations.js';
import { WindowTracker } from './windowTracker.js';
import { runTests } from './diagnostics.js';
import { probe, applySmokeSettings } from './probe.js';
import * as Compat from './compat.js';

import {
  Extension,
  gettext as _,
} from 'resource:///org/gnome/shell/extensions/extension.js';

import { schemaId, SettingsKeys } from './preferences/keys.js';

const SERVICES_UPDATE_INTERVAL = 2500;
const EMPTY_DASH_RECOVERY_COOLDOWN_USEC = 10_000_000;

const ANIM_ICON_QUALITY = 2.0;
const ANIM_INTERVAL = 15;
const ANIM_INTERVAL_PAD = 15;

const ACTION_ORDER = [
  'compiz',
  'bms',
  'blurred_bg',
  'downloads_setup',
  'mounts',
  'recents_debounce',
  'animation_fps',
  'autohide',
  'multi_monitor',
  'recreate_docks',
  'shrink',
  'icon_resolution',
  'icon_spacing',
  'widget_style',
  'debounced_style',
  'style',
  'icon_effect',
  'icon_effect_color',
  'layout',
  'animate_refresh',
  'animate_preview',
  'animate',
];

const REACTIONS = Object.freeze({
  'lamp-app-animation': ['compiz'],
  'animation-fps': ['animation_fps'],
  'debug-visual': ['animate'],
  'mounted-icon': ['mounts', 'animate_refresh'],
  'peek-hidden-icons': ['animate'],
  'animation-magnify': ['layout', 'animate_preview'],
  'animation-spread': ['layout', 'animate_preview'],
  'animation-rise': ['animate_preview'],
  'animation-rise-curve': ['animate_preview'],
  'animation-bounce-height': ['animate_preview'],
  'notification-badge-size': ['animate'],
  'notification-badge-color': ['animate'],
  'notification-badge-style': ['animate'],
  'running-indicator-size': ['animate'],
  'running-indicator-color': ['animate'],
  'running-indicator-style': ['animate'],
  'clock-style': ['widget_style'],
  'calendar-style': ['widget_style'],
  'max-recent-items': ['recents_debounce'],
  'apps-icon': ['layout', 'animate_refresh'],
  'apps-icon-front': ['layout', 'animate_refresh'],
  'calendar-icon': ['layout', 'animate_refresh'],
  'clock-icon': ['layout', 'animate_refresh'],
  'favorites-only': ['layout', 'animate_refresh'],
  'downloads-path': ['downloads_setup'],
  'dock-location': ['layout', 'recreate_docks', 'animate_preview'],
  'icon-resolution': [
    'icon_resolution',
    'style',
    'layout',
    'icon_spacing',
    'animate',
  ],
  'icon-effect': ['icon_effect'],
  'icon-effect-color': ['icon_effect_color', 'animate'],
  'icon-spacing': ['icon_spacing', 'layout'],
  'multi-monitor-preference': ['multi_monitor'],
  'icon-size': ['shrink', 'layout', 'animate_refresh'],
  'preferred-monitor': ['layout', 'animate_refresh'],
  'autohide-dodge': ['autohide'],
  'autohide-dash': ['autohide'],
  'dock-padding': ['layout', 'animate'],
  'edge-distance': ['layout', 'animate'],
  'shrink-icons': ['shrink', 'layout', 'animate'],
  'border-radius': ['debounced_style', 'animate'],
  'separator-thickness': ['style', 'recreate_docks', 'animate_preview'],
  'icon-border-color': ['style', 'layout', 'animate'],
  'icon-border-thickness': ['style', 'layout', 'animate'],
  'icon-border-radius': ['style', 'layout', 'animate'],
  'icon-background-color': ['style', 'layout', 'animate'],
  'separator-color': ['style', 'layout', 'animate'],
  'border-color': ['style', 'layout', 'animate'],
  'border-thickness': ['style', 'layout', 'animate'],
  'customize-topbar': ['style', 'layout', 'animate'],
  'icon-shadow': ['style', 'layout', 'animate'],
  'topbar-border-color': ['style', 'layout', 'animate'],
  'topbar-border-thickness': ['style', 'layout', 'animate'],
  'topbar-background-color': ['style', 'layout', 'animate'],
  'topbar-foreground-color': ['style', 'layout', 'animate'],
  'customize-label': ['style', 'layout', 'animate'],
  'label-border-radius': ['style', 'layout', 'animate'],
  'label-border-color': ['style', 'layout', 'animate'],
  'label-border-thickness': ['style', 'layout', 'animate'],
  'label-background-color': ['style', 'layout', 'animate'],
  'label-foreground-color': ['style', 'layout', 'animate'],
  'panel-mode': ['style', 'layout', 'animate'],
  'background-color': ['bms', 'blurred_bg', 'style', 'layout', 'animate'],
  'blur-resolution': ['bms', 'blurred_bg', 'style', 'layout', 'animate'],
  'blur-background': ['bms', 'blurred_bg', 'style', 'layout', 'animate'],
  'pressure-sense': [],
  'downloads-icon': ['layout', 'animate_refresh'],
  'documents-icon': ['layout', 'animate_refresh'],
  'trash-icon': ['layout', 'animate_refresh'],
});

export default class Dash2DockLiteExt extends Extension {
  createDock() {
    let d = new Dock({ extension: this });
    d.extension = this;
    d.opacity = 0; // animate
    d.dock();
    this.dock = d;
    this.docks.push(this.dock);
    this.listeners = [this.services, ...this.docks];
    this._monitorIndex = 0;
    return d;
  }

  createTheDocks() {
    this.docks = this.docks ?? [];

    if (this._config.docks) {
      let count = this._config['docks'].length;
      if (count != this.docks.length) {
        this.destroyDocks();
      }
      this._config.docks.forEach((dc) => {
        let index = -1;
        let dc_monitor = dc['monitor'] ?? {};
        for (let i = 0; i < Main.layoutManager.monitors.length; i++) {
          let m = Main.layoutManager.monitors[i];
          if (m.x == dc_monitor['x'] && m.y == dc_monitor['y']) {
            index = m.index;
            break;
          }
        }
        if (index != -1) {
          let d = this.createDock();
          d._monitorIndex = index;
          d._config = dc;
        }
      });
      return;
    }

    // only one dock
    if (
      Main.layoutManager.monitors.length == 1 ||
      this.multi_monitor_preference == 0
    ) {
      if (this.docks.length > 1) {
        this.destroyDocks();
      }
      if (this.docks.length == 0) {
        this.createDock();
      }
      return;
    }

    if (
      Main.layoutManager.monitors.length > 0 &&
      this.multi_monitor_preference == 1
    ) {
      let count = Main.layoutManager.monitors.length;
      if (this.docks.length == count) {
        return;
      }
      this.destroyDocks();

      for (let i = 0; i < count; i++) {
        let d = this.createDock();
        d._monitorIndex = i;
      }
    }
  }

  destroyDocks() {
    // Dock.destroy() undocks, cancels its animations and destroys the dash
    (this.docks || []).forEach((dock) => {
      dock.destroy();
    });
    this.dock = null;
    this.docks = [];
    // services has no listener hooks; createDock() rebuilds the list
    this.listeners = [];
  }

  recreateAllDocks(delay = 750) {
    // console.log('recreate all docks');

    // recreate only the dash
    this.docks.forEach((d) => {
      d.recreateDash();
      d._beginAnimation();
      d._debounceEndAnimation();
    });
  }

  _showMainOverviewDash(show) {
    if (!this._overviewDashState) {
      this._overviewDashState = { hiddenChild: null };
    }
    Compat.setOverviewDashVisibility(
      Main.overview.dash,
      show,
      this._overviewDashState
    );
  }

  enable() {
    // Use UUID to avoid conflicting with other instances of this extensions (multi user setup)
    if (!this.uuid) {
      this.uuid = GLib.get_user_name();
    }

    // three available timers
    // for persistent runs
    this._timer = new Timer('loop timer');
    this._timer.initialize(3500);

    // for animation runs
    // resolution (15) will be modified by animation-fps
    this._hiTimer = new Timer('hi-res timer');
    this._hiTimer.initialize(15);

    // for deferred or debounced runs
    this._loTimer = new Timer('lo-res timer');
    this._loTimer.initialize(750);

    this.listeners = [];
    this.windowTracker = new WindowTracker(() => this.checkHide());
    this.scale = 1.0;
    this.icon_size = 0;
    this.icon_quality = ANIM_ICON_QUALITY;

    this._style = new Style();

    this._enableSettings();
    this._loadConfig().catch((err) => {
      console.error('d2da: loadConfig', err);
    });

    // no longer needed
    // this._disable_borders = this.border_radius > 0;

    // animations are always on - but may be muted
    if (!this._settingsKeys.getValue('animate-icons')) {
      this._settingsKeys.setValue('animate-icons', true);
    }

    this._showMainOverviewDash(false);
    this.docks = [];

    this.icon_theme = St.IconTheme.new();

    // integrations
    this.integrations = new Integrations();
    this.integrations.extension = this;
    this.integrations.enable();

    // service
    this.services = new Services();
    this.services.extension = this;
    this.services.setupFolderIcons();

    // todo follow animator and autohider protocol
    this.services.enable();
    this._lastServicesUpdate = 0;
    this._onCheckServices();

    // after integrations/services exist: the settings switch uses them
    applySmokeSettings(this._settings);

    this._updateAnimationFPS();
    this._updateShrink();
    this._updateIconResolution();
    this._updateStyle();
    this._updateBlurredBackground();

    this._addEvents();
    this._queryDisplay();
    // this.startUp();

    console.log('dash2dock-lite enabled');

    // to allow dynamic imports
    this._loTimer.runOnce(() => {
      this.startUp();
    }, 250);
  }

  disable() {
    const probeTimers = {
      loop: this._timer,
      hi: this._hiTimer,
      lo: this._loTimer,
    };

    this._timer?.shutdown();
    this._hiTimer?.shutdown();
    this._loTimer?.shutdown();
    this._diagnosticTimer?.shutdown();
    // null later

    this._removeEvents();
    this._disableSettings();

    this._updateShrink(true);
    this._updateLayout(true);
    this._updateAutohide(true);
    this._unloadConfig();

    this._showMainOverviewDash(true);

    this.destroyDocks();
    this.docks = [];

    this.windowTracker?.destroy();
    this.windowTracker = null;

    this.integrations.disable();
    this.integrations = null;

    this.services.disable();
    this.services = null;
    this._lastServicesUpdate = 0;

    this._hiTimer?.cancel(this._debounceStyleSeq);
    this._loTimer?.cancel(this._iconSpacingDebounceSeq);
    this._debounceStyleSeq = null;
    this._iconSpacingDebounceSeq = null;

    this._timer = null;
    this._hiTimer = null;
    this._loTimer = null;
    this._diagnosticTimer = null;

    this._style.unloadAll();
    this._style = null;

    delete this.icon_theme;
    this.icon_theme = null;

    console.log('dash2dock-lite disabled');

    probe(this, 'after-disable', probeTimers);
  }

  animate(settings = {}) {
    this.docks.forEach((dock) => {
      if (settings && settings.preview) {
        dock.preview();
      }
      if (settings.refresh) {
        dock._icons = null;
        dock._needsLayout = true;
        dock.relayout(true);
      }
      dock._beginAnimation();
    });
  }

  // This is needed. Each dock has a autohider class.
  // This informs everyone to re-check overlaps
  // TODO use signals
  checkHide() {
    this.docks.forEach((dock) => {
      if (dock.autohider) {
        dock.autohider._debounceCheckHide();
      }
    });
  }

  startUp() {
    this.createTheDocks();
    this._loTimer.runOnce(() => {
      this._updateWidgetStyle();
      this.animate({ refresh: true });
      this.docks.forEach((dock) => {
        dock._beginAnimation();
        dock._debounceEndAnimation();
      });
    }, 10);

    probe(this, 'after-enable');
  }

  _autohiders() {
    return this.docks.map((d) => {
      return d.autohider;
    });
  }

  // to be called by docks
  _queryDisplay(currentMonitorIndex) {
    if (
      Main.layoutManager.monitors.length > 0 &&
      this.multi_monitor_preference > 0
    ) {
      // if multi-monitor ... let _updateLayout take care of updating the docks
      return currentMonitorIndex;
    }

    let idx = this.preferred_monitor || 0;
    if (idx == 0) {
      idx = Main.layoutManager.primaryIndex;
    } else if (idx == Main.layoutManager.primaryIndex) {
      idx = 0;
    }

    if (!Main.layoutManager.monitors[idx]) {
      idx = Main.layoutManager.primaryIndex;
    }

    return idx;
  }

  async _loadConfig() {
    this._config = {};
    const configDir = GLib.build_filenamev([
      GLib.get_user_config_dir(),
      'd2da',
    ]);
    let fn_config = Gio.File.new_for_path(
      GLib.build_filenamev([configDir, 'config.json'])
    );
    if (fn_config.query_exists(null)) {
      try {
        const contents = await loadFile(fn_config);
        this._config = JSON.parse(contents);
      } catch (err) {
        console.error('d2da: loadConfig', err);
      }

      // precompute
      {
        let icon_size = this._config['icon-size'] ?? 0;
        if (typeof icon_size == 'string') {
          icon_size = parseInt(icon_size);
        }
        this._config.icon_size = icon_size > 0 ? icon_size : null;
      }

      {
        let speed_up = this._config['speed-up'] ?? 1;
        if (typeof speed_up == 'string') {
          speed_up = parseFloat(speed_up);
        }
        if (speed_up > 4) {
          speed_up = 4;
        }
        if (speed_up < 0.5) {
          speed_up = 0.5;
        }
        this._config.speed_up = speed_up;
      }
    }

    let fn_icons = Gio.File.new_for_path(
      GLib.build_filenamev([configDir, 'icons.json'])
    );
    if (fn_icons.query_exists(null)) {
      try {
        const contents = await loadFile(fn_icons);
        let json = JSON.parse(contents);
        if (json['icons']) {
          this.icon_map = json['icons'];
          this.icon_map_cache = {};
          Object.keys(this.icon_map).forEach((k) => {
            let path = this.icon_map[k];
            if (path.toLowerCase().endsWith('.svg')) {
              let file = Gio.File.new_for_path(
                GLib.build_filenamev([configDir, path])
              );
              if (file.query_exists(null)) {
                console.log(`loading icon ${file.get_path()}`);
                this.icon_map_cache[k] = new Gio.FileIcon({ file: file });
              }
            }
          });
        }
        if (json['apps']) {
          this.app_map = json['apps'];
          this.app_map_cache = {};
          Object.keys(this.app_map).forEach((k) => {
            let path = this.app_map[k];
            if (path.toLowerCase().endsWith('.svg')) {
              let file = Gio.File.new_for_path(
                GLib.build_filenamev([configDir, path])
              );
              if (file.query_exists(null)) {
                console.log(`loading icon ${file.get_path()}`);
                this.app_map_cache[k] = new Gio.FileIcon({ file: file });
              }
            }
          });
        }
      } catch (err) {
        console.error('d2da: loadConfig', err);
      }
    }

    let fn_style = Gio.File.new_for_path(
      GLib.build_filenamev([configDir, 'style.css'])
    );
    if (fn_style.query_exists(null)) {
      let ctx = St.ThemeContext.get_for_stage(global.stage);
      let theme = ctx.get_theme();
      theme.load_stylesheet(fn_style);
    }
  }

  _unloadConfig() {
    this.icon_map = {};
    this.icon_map_cache = {};
    this.app_map_cache = {};

    const configDir = GLib.build_filenamev([
      GLib.get_user_config_dir(),
      'd2da',
    ]);
    let fn_style = Gio.File.new_for_path(
      GLib.build_filenamev([configDir, 'style.css'])
    );
    if (fn_style.query_exists(null)) {
      let ctx = St.ThemeContext.get_for_stage(global.stage);
      let theme = ctx.get_theme();
      theme.unload_stylesheet(fn_style);
    }
  }

  _enableSettings() {
    this._reactionIdleId = 0;
    this._pendingReactions = new Set();

    try {
      this._interfaceSettings = new Gio.Settings({
        schema_id: 'org.gnome.desktop.interface',
      });
      this._interfaceSettings.connectObject(
        'changed::color-scheme',
        () => {
          // apply light/dark themeing
        },
        this
      );
    } catch (err) {
      console.log(err);
      this._interfaceSettings = null;
    }

    this._settings = this.getSettings(schemaId);
    this._settingsKeys = SettingsKeys();

    this._settingsKeys.connectSettings(this._settings, (name, value) => {
      let n = name.replace(/-/g, '_');
      this[n] = value;

      if (name === 'msg-to-ext') {
        if (value.length) {
          const commands = {
            'run-diagnostics': () => this.runDiagnostics(),
            'dump-timers': () => this.dumpTimers(),
          };
          const command = commands[value];
          if (command) {
            try {
              command();
            } catch (err) {
              console.error(`d2da: msg-to-ext ${value}`, err);
            }
          } else {
            console.warn('d2da: unknown command', value);
          }
          this._settings.set_string('msg-to-ext', '');
        }
        return;
      }

      const actions = REACTIONS[name];
      if (actions && actions.length > 0) {
        this._queueReactions(actions);
      }
    });

    Object.keys(this._settingsKeys._keys).forEach((k) => {
      let key = this._settingsKeys.getKey(k);
      let name = k.replace(/-/g, '_');
      this[name] = key.value;
      // console.log(`${name} = ${key.value}`);
      if (key.options) {
        this[`${name}_options`] = key.options;
      }
    });
  }

  _queueReactions(actions) {
    if (!actions || actions.length === 0) return;
    if (!this._pendingReactions) {
      this._pendingReactions = new Set();
    }
    for (const action of actions) {
      this._pendingReactions.add(action);
    }
    if (!this._reactionIdleId) {
      this._reactionIdleId = GLib.idle_add(
        GLib.PRIORITY_DEFAULT_IDLE,
        () => {
          this._flushReactions();
          return GLib.SOURCE_REMOVE;
        }
      );
    }
  }

  _flushReactions() {
    this._reactionIdleId = 0;
    if (
      !this._pendingReactions ||
      this._pendingReactions.size === 0 ||
      !this._settings
    ) {
      return;
    }

    const pending = this._pendingReactions;
    this._pendingReactions = new Set();

    const handlers = {
      compiz: () => this.integrations?.hookCompiz(),
      bms: () => this.integrations?.hookBms(),
      blurred_bg: () => this._updateBlurredBackground(),
      downloads_setup: () => this.services?.setupDownloads(),
      mounts: () => {
        this.services?.checkMounts();
        this.services?._commitMounts();
      },
      recents_debounce: () => {
        this.services?._debounceCheckDownloads();
        this.services?._debounceCheckRecents();
      },
      animation_fps: () => this._updateAnimationFPS(),
      autohide: () => this._updateAutohide(),
      multi_monitor: () => this._updateMultiMonitorPreference(),
      recreate_docks: () => this.recreateAllDocks(),
      shrink: () => this._updateShrink(),
      icon_resolution: () => this._updateIconResolution(),
      icon_spacing: () => this._updateIconSpacing(),
      widget_style: () => this._updateWidgetStyle(),
      debounced_style: () => this._debouncedUpdateStyle(),
      style: () => this._updateStyle(),
      icon_effect: () => {
        this.docks?.forEach((dock) => {
          dock._updateIconEffect();
        });
      },
      icon_effect_color: () => {
        this.docks?.forEach((dock) => {
          dock._updateIconEffectColor(this.icon_effect_color);
        });
      },
      layout: () => this._updateLayout(),
      animate_refresh: () => this.animate({ refresh: true }),
      animate_preview: () => {
        if (this.animate_icons) this.animate({ preview: true });
      },
      animate: () => this.animate(),
    };

    for (const action of ACTION_ORDER) {
      if (pending.has(action)) {
        try {
          handlers[action]?.();
        } catch (err) {
          console.error(`d2da: reaction ${action}`, err);
        }
      }
    }
  }

  _disableSettings() {
    if (this._reactionIdleId) {
      GLib.source_remove(this._reactionIdleId);
      this._reactionIdleId = 0;
    }
    this._pendingReactions?.clear();
    this._pendingReactions = null;

    this._settingsKeys.disconnectSettings();
    this._settingsKeys = null;
    this._settings = null;

    if (this._interfaceSettings) {
      this._interfaceSettings.disconnectObject(this);
      this._interfaceSettings = null;
    }
  }

  _addEvents() {
    this._appSystem = Shell.AppSystem.get_default();

    this._appSystem.connectObject(
      'installed-changed',
      () => {
        this._onAppsChanged();
      },
      'app-state-changed',
      () => {
        this._onAppsChanged();
      },
      this
    );

    this._appFavorites = Fav.getAppFavorites();
    this._appFavorites.connectObject(
      'changed',
      () => {
        this._onAppsChanged();
      },
      this
    );

    Main.sessionMode.connectObject(
      'updated',
      this._onSessionUpdated.bind(this),
      this
    );

    Main.extensionManager.connectObject(
      'extensions-loaded',
      (manager) => {
        this.integrations.hookCompiz(true);
        this.integrations.hookBms(true);
      },
      'extension-state-changed',
      (manager, extension) => {
        switch (extension.uuid) {
          case 'compiz-alike-magic-lamp-effect@hermes83.github.com':
            this.integrations.hookCompiz(extension.state == 1);
            break;
          case 'blur-my-shell@aunetx':
            this.integrations.hookBms(extension.state == 1);
            if (extension.state == 1) {
              this.animate();
            }
            break;
        }
      },
      this
    );

    Main.layoutManager.connectObject(
      'startup-complete',
      () => {
        // remember exactly what was hidden so disable() can restore it
        let child = Compat.getDashContainer(Main.overview.dash);
        if (child?.visible) {
          child.visible = false;
          if (!this._overviewDashState) {
            this._overviewDashState = { hiddenChild: null };
          }
          this._overviewDashState.hiddenChild = child;
        }
        if (Main.overview.dash) {
          Main.overview.dash.opacity = 0;
        }
        // fix for topbar not blurring
        this._updateBlurredBackground();
      },
      // this.startUp.bind(this),
      'monitors-changed',
      () => {
        this._onMonitorsChanged();
        this._updateMultiMonitorPreference();
      },
      this
    );

    Main.messageTray.connectObject(
      'queue-changed',
      (count) => {
        this.services.checkNotifications();
        this.animate();
      },
      this
    );

    global.display.connectObject(
      'notify::focus-window',
      this._onFocusWindow.bind(this),
      'in-fullscreen-changed',
      this._onFullScreen.bind(this),
      'restacked',
      this._onRestacked.bind(this),
      this
    );

    // global.stage.connectObject(
    //   'key-press-event',
    //   this._onKeyPressed.bind(this),
    //   this
    // );

    Main.overview.connectObject(
      'showing',
      this._onOverviewShowing.bind(this),
      'hidden',
      this._onOverviewHidden.bind(this),
      this
    );

    St.TextureCache.get_default().connectObject(
      'icon-theme-changed',
      this._onIconThemeChanged.bind(this),
      this
    );

    St.ThemeContext.get_for_stage(global.stage).connectObject(
      'notify::scale-factor',
      this.recreateAllDocks.bind(this),
      this
    );

    // move to services.js
    this._timer.runLoop(
      () => {
        this._onCheckServices();
      },
      SERVICES_UPDATE_INTERVAL,
      'services'
    );
  }

  _removeEvents() {
    this._appSystem.disconnectObject(this);
    this._appSystem = null;
    this._appFavorites.disconnectObject(this);
    this._appFavorites = null;
    Main.extensionManager.disconnectObject(this);
    Main.messageTray.disconnectObject(this);
    Main.overview.disconnectObject(this);
    Main.layoutManager.disconnectObject(this);
    Main.sessionMode.disconnectObject(this);
    global.display.disconnectObject(this);
    global.stage.disconnectObject(this);
    St.TextureCache.get_default().disconnectObject(this);
    St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
  }

  _onKeyPressed(evt) {
    this.docks.forEach((d) => {
      if (d._list && d._list.visible) {
        d._list.slideOut();
      }
    });
    return Clutter.EVENT_PROPAGATE;
  }

  _onIconThemeChanged() {
    if (this.animate_icons) {
      this.services.disable();
      this.services.enable();
      this._lastServicesUpdate = 0;
    }
    this.icon_theme = St.IconTheme.new();
    this._updateStyle();
    this.recreateAllDocks();
  }

  _onFocusWindow() {
    let listeners = [...this.listeners];
    listeners.forEach((l) => {
      if (l._onFocusWindow) l._onFocusWindow();
    });
  }

  _onFullScreen(display) {
    let listeners = [...this.listeners];
    listeners.forEach((l) => {
      if (l._onFullScreen) l._onFullScreen();
    });
    // console.log(`_onFullScreen ${f}`);
  }

  _onRestacked() {
    let listeners = [...this.listeners];
    listeners.forEach((l) => {
      if (l._onRestacked) l._onRestacked();
    });
  }

  _onAppsChanged() {
    let listeners = [...this.listeners];
    listeners.forEach((l) => {
      if (l._onAppsChanged) l._onAppsChanged();
    });
  }

  _onMonitorsChanged() {
    let listeners = [...this.listeners];
    listeners.forEach((l) => {
      if (l._onMonitorsChanged) l._onMonitorsChanged();
    });
  }

  _onOverviewShowing() {
    this._showMainOverviewDash(false);
    //this._loTimer.runOnce(() => { Main.overview.dash.set_height(1); }, 50);
    this._inOverview = true;
    this._autohiders().forEach((autohider) => {
      autohider._debounceCheckHide();
    });
    this.animate();
    this.docks.forEach((dock) => {
      dock._updateTransparenies();
    });
  }

  _onOverviewHidden() {
    //Main.overview.dash.set_height(1);
    this._inOverview = false;
    this._autohiders().forEach((autohider) => {
      autohider._debounceCheckHide();
    });
    this.docks.forEach((dock) => {
      dock._updateTransparenies();
    });
  }

  _onSessionUpdated() {
    this.animate();
  }

  _recoverEmptyDashes() {
    const favorites = this._appFavorites?.getFavoriteMap?.() ?? {};
    const runningApps = this._appSystem?.get_running?.() ?? [];
    const hasExpectedApps =
      Object.keys(favorites).length > 0 ||
      (!this.favorites_only && runningApps.length > 0);
    if (!hasExpectedApps) return;

    const now = GLib.get_monotonic_time();

    this.docks?.forEach((dock) => {
      const dash = dock?.dash;
      if (!dash || typeof dash._redisplay !== 'function') return;

      try {
        const dashBox = Compat.getDashBox(dash);
        if (!dashBox) return;

        const hasAppIcons = () =>
          dashBox.get_children().some((item) => item?.child?.app);
        if (hasAppIcons()) {
          dock._emptyDashRecoveryAt = 0;
          return;
        }

        if (
          dock._emptyDashRecoveryAt &&
          now - dock._emptyDashRecoveryAt < EMPTY_DASH_RECOVERY_COOLDOWN_USEC
        ) {
          return;
        }

        dock._emptyDashRecoveryAt = now;
        dash._redisplay();
        if (!hasAppIcons()) {
          console.warn('d2da: application dash remained empty after redisplay');
          return;
        }

        dock._icons = null;
        dock._needsLayout = true;
        dock._findIcons();
        dock._beginAnimation('recover-empty-dash');
        console.warn('d2da: recovered an empty application dash');
      } catch (err) {
        console.error('d2da: failed to recover an empty application dash', err);
      }
    });
  }

  _onCheckServices() {
    if (!this.services) return; // todo why does this happen?
    let now = GLib.get_monotonic_time();
    let elapsed = SERVICES_UPDATE_INTERVAL;
    if (this._lastServicesUpdate) {
      elapsed = Math.max(
        0,
        Math.round((now - this._lastServicesUpdate) / 1000)
      );
    }
    this._lastServicesUpdate = now;
    this.services.update(elapsed);
    this._recoverEmptyDashes();
  }

  _updateWidgetStyle() {
    this._widgetStyle = {
      dark_color: this.drawing_dark_color,
      light_color: this.drawing_light_color,
      accent_color: this.drawing_accent_color,
      dark_foreground: this.drawing_dark_foreground,
      light_foreground: this.drawing_light_foreground,
      secondary_color: this.drawing_secondary_color,
      clock_style: this.clock_style,
    };
    this.docks.forEach((dock) => {
      let widgets = [dock._clock, dock._calendar];
      widgets.forEach((w) => {
        if (w) {
          w.settings = this._widgetStyle;
          w.redraw();
        }
      });
    });
    this.animate();
  }

  _updateBlurredBackground() {}

  _getPreferredColorScheme() {
    let scheme = 'light';

    if (this._interfaceSettings) {
      try {
        scheme = this._interfaceSettings.get_string('color-scheme') || 'light';
      } catch (err) {
        console.log(err);
      }
    } else if (Main.panel?.has_style_pseudo_class?.('dark')) {
      return 'dark';
    }

    if (scheme === 'prefer-dark') {
      return 'dark';
    }

    if (scheme === 'default' && Main.panel?.has_style_pseudo_class?.('dark')) {
      return 'dark';
    }

    return 'light';
  }

  _updateAnimationFPS() {
    this.docks.forEach((dock) => {
      dock.cancelAnimations();
    });
    this.animationInterval =
      ANIM_INTERVAL + (this.animation_fps || 0) * ANIM_INTERVAL_PAD;
    this._hiTimer.shutdown();
    this._hiTimer.initialize(this.animationInterval);
  }

  _updateShrink(disable) {
    if (this.shrink_icons && !disable) {
      this.scale = 0.8; // * rescale_modifier;
    } else {
      this.scale = 1.0; // * rescale_modifier;
    }
    if (this.animate_icons) {
      // this._animators().forEach((animator) => {
      //   animator.relayout();
      // });
    }
  }

  _updateMultiMonitorPreference() {
    // console.log('update monitors');
    this.destroyDocks();
    this._loTimer.runOnce(() => {
      this.startUp();
    }, 500);
  }

  _updateIconResolution(disable) {
    this.icon_quality = 1 + [2, 0, 1, 2, 3][this.icon_resolution || 0];
  }

  _debouncedUpdateStyle(disable) {
    if (disable) return;
    if (!this._debounceStyleSeq) {
      this._debounceStyleSeq = this._hiTimer.runDebounced(
        () => {
          this._updateStyle();
        },
        500,
        'debounceStyle'
      );
    } else {
      this._hiTimer.runDebounced(this._debounceStyleSeq);
    }
  }

  _updateStyle(disable) {
    let styles = [];

    let rads = [0, 8, 16, 20, 24, 28, 32, 36, 40, 42];

    // icons-shadow
    if (this.icon_shadow) {
      styles.push(
        '#d2daIcon, #DockItemList StIcon {icon-shadow: rgba(0, 0, 0, 0.32) 0 2px 6px;}'
      );
      // styles.push(
      //   '#dash StIcon:hover, #DockItemList StIcon:hover {icon-shadow: rgba(0, 0, 0, 0.24) 0 2px 8px;}'
      // );
    }

    // dash
    {
      let r = rads[Math.floor(this.border_radius)];
      let ss = [];
      if (this.panel_mode) {
        r = 0;
      }
      ss.push(`border-radius: ${r}px;`);
      this.computed_border_radius = r;
      let rgba = this._style.rgba(this.background_color);
      ss.push(`background: rgba(${rgba});`);
      styles.push(`#d2daBackground { ${ss.join(' ')}}`);
    }

    // icon backgrounds
    {
      let ss = [];
      ss.push(`margin: 2px;`);

      let r = rads[Math.floor(this.icon_border_radius)];
      ss.push(`border-radius: ${r}px;`);

      {
        let rgba = this._style.rgba(this.icon_background_color);
        ss.push(`background: rgba(${rgba});`);
      }

      // {
      //   let rgba = this._style.rgba(this.icon_border_color);
      //   let t = this.icon_border_thickness;
      //   ss.push(`border: ${t}px rgba(${rgba});`);
      // }

      // styles.push(`.icon-focused { ${ss.join(' ')}}`);
    }

    // dash label
    if (this.customize_label) {
      let rads = [0, 2, 6, 10, 12, 16, 20];
      let r = rads[Math.floor(this.label_border_radius)];
      let ss = [];
      ss.push(`border-radius: ${r}px;`);

      {
        let rgba = this._style.rgba(this.label_background_color);
        ss.push(`background: rgba(${rgba});`);
      }

      {
        let rgba = this._style.rgba(this.label_border_color);
        let t = this.label_border_thickness;
        ss.push(`border: ${t}px rgba(${rgba});`);
      }

      {
        let rgba = this._style.rgba(this.label_foreground_color);
        ss.push(`color: rgba(${rgba});`);
      }

      // ss.push(`padding: 8px;`);
      styles.push(`.dash-label { ${ss.join(' ')}}`);
    }

    // topbar
    if (this.customize_topbar) {
      let ss = [];
      // border
      if (this.topbar_border_thickness) {
        let rgba = this._style.rgba(this.topbar_border_color);
        ss.push(
          `border: ${this.topbar_border_thickness}px solid rgba(${rgba}); border-top: 0px; border-left: 0px; border-right: 0px;`
        );
      }

      // background
      // ss.push('background: transparent;');
      {
        let rgba = this._style.rgba(this.topbar_background_color);
        ss.push(`background: rgba(${rgba});`);
      }
      styles.push(`#panelBox #panel {${ss.join(' ')}}`);
      ss = [];

      // foreground
      if (this.topbar_foreground_color && this.topbar_foreground_color[3] > 0) {
        let rgba = this._style.rgba(this.topbar_foreground_color);
        styles.push(
          `.panel-status-indicator-icon, #panelBox #panel * { color: rgba(${rgba}) }`
        );
      } else {
        let rgba = this._style.rgba([0, 0, 0, 1]);
        let bg = this.topbar_background_color;
        if (0.3 * bg[0] + 0.59 * bg[1] + 0.11 * bg[2] < 0.5) {
          rgba = this._style.rgba([1, 1, 1, 1]);
        }
        styles.push(
          `.panel-status-indicator-icon, #panelBox #panel * { color: rgba(${rgba}) }`
        );
      }
    }

    if (this.separator_thickness) {
      let rgba = this._style.rgba(this.separator_color);
      styles.push(`.dash-separator { background-color: rgba(${rgba}); }`);
    }

    this._style.build('custom-d2dl', styles);

    this._updateBorderStyle();
  }

  _updateBorderStyle() {
    this._backgroundStyle = '';

    // apply border as inline style... otherwise buggy and won't show at startup
    // also add deferred bordering... otherwise rounder borders show with artifacts
    // no longer necessary<<<?

    let border_style = '';
    if (this.border_thickness /* && !this._disable_borders */) {
      let rgba = this._style.rgba(this.border_color);
      border_style = `border: ${this.border_thickness}px solid rgba(${rgba}) !important;`;
    }

    let panel_borders = '';
    if (this.panel_mode) {
      panel_borders =
        'border-left: 0px; border-right: 0px; border-bottom: 0px;';
      // vertical border-left/right doesn;t seem to work
      if (this._position == 'left') {
        panel_borders =
          'border-left: 0px; border-top: 0px; border-bottom: 0px;';
      }
      if (this._position == 'right') {
        panel_borders =
          'border-top: 0px; border-right: 0px; border-bottom: 0px;';
      }
    }

    this._backgroundStyle = `${border_style} ${panel_borders}`;
  }

  _updateLayout(disable) {
    if (disable) return;
    this.docks.forEach((dock) => {
      dock._needsLayout = true;
      dock.relayout(true);
    });
  }

  _updateIconSpacing(disable) {
    if (!this._iconSpacingDebounceSeq) {
      this._iconSpacingDebounceSeq = this._loTimer.runDebounced(() => {
        this.animate({ refresh: true });
      }, 750);
    } else {
      this._loTimer.runDebounced(this._iconSpacingDebounceSeq);
    }
  }

  _updateAutohide(disable) {
    if (this.autohide_dash && !disable) {
      this._autohiders().forEach((autohider) => {
        autohider.enable();
      });
    } else {
      this._autohiders().forEach((autohider) => {
        autohider.disable();
      });
      this.windowTracker?.clear();
    }

    if (!disable) {
      this.docks.forEach((dock) => {
        dock.removeFromChrome();
        dock.addToChrome();
      });
    }

    if (this.animate_icons && !disable) {
      this.animate();
    }
  }

  runDiagnostics() {
    if (!this._diagnosticTimer) {
      this._diagnosticTimer = new Timer('diagnostics');
      this._diagnosticTimer.initialize(50);
    }
    runTests(this, this._settingsKeys);
  }

  dumpTimers() {
    this._timer.dumpSubscribers();
    this._hiTimer.dumpSubscribers();
    this._loTimer.dumpSubscribers();
    if (this._diagnosticTimer) {
      this._diagnosticTimer.dumpSubscribers();
    }
  }

  lookup_icon_from_names(names) {
    for (let i = 0; i < names.length; i++) {
      if (this.icon_theme.lookup_icon(names[i], 16, 1)) {
        return names[i];
      }
    }
    return null;
  }

  file_explorer() {
    let fe = 'nautilus --select';
    if (this._config && this._config['file-explorer']) {
      fe = this._config['file-explorer'];
    }
    return fe;
  }
}
